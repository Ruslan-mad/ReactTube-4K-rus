import {
  appendShortIds,
  shortIdFromEndpoint,
} from "../../components/shorts/tv/shortsQueueModel.ts";

interface ShortsPage {
  watch_next_feed?: {payload?: Record<string, unknown>}[];
  wn_has_continuation: boolean;
  getWatchNextContinuation(): Promise<ShortsPage>;
}

export interface ShortsQueueState {
  videoIds: string[];
  hasMore: boolean;
}

export interface ShortsQueueOptions {
  /** Checked before and after every request to prevent signed-out fallbacks. */
  isAuthorized?: () => boolean;
  /** Fresh Shorts parsed from the authenticated TV Home feed. */
  homeVideoIds?: readonly string[];
  /** Reads newly accepted Home pages without making another request. */
  getHomeVideoIds?: () => readonly string[];
  /** Refreshes the same authenticated Home feed after cached items run out. */
  loadPersonalHome?: (
    excludedIds: readonly string[],
  ) => Promise<readonly string[]>;
  /** Legacy phone flow may continue with its pre-existing guest sequence. */
  loadGuest?: () => Promise<ShortsPage>;
  /** Excludes Shorts opened earlier in the current account session. */
  isHomeVideoSeen?: (id: string) => boolean;
}

export interface ShortsSequenceSessionLike {
  session: {logged_in: boolean};
}

/** Preserve the classic phone session while tvOS explicitly requires TV auth. */
export function selectShortsSequenceSession<
  T extends ShortsSequenceSessionLike,
>(
  tvSession: T | undefined,
  guestSession: T | undefined,
): {client: T | undefined; personalized: boolean} {
  if (tvSession?.session.logged_in) {
    return {client: tvSession, personalized: true};
  }
  return {client: guestSession, personalized: false};
}

const MAX_EMPTY_PAGES = 3;

/** Owns one authenticated sequence and adds only unseen Shorts from Home. */
export class ShortsQueueLoader {
  private page?: ShortsPage;
  private loading = false;
  private disposed = false;
  private phase: "primary" | "home" | "guest" | "done" = "primary";
  private guestPage?: ShortsPage;
  private homeCursor = 0;
  private state: ShortsQueueState;
  private readonly load: () => Promise<ShortsPage>;
  private readonly loadPersonalHome?: (
    excludedIds: readonly string[],
  ) => Promise<readonly string[]>;
  private readonly getHomeVideoIds?: () => readonly string[];
  private readonly loadGuest?: () => Promise<ShortsPage>;
  private readonly isAuthorized: () => boolean;
  private homeVideoIds: string[];
  private readonly isHomeVideoSeen: (id: string) => boolean;
  private readonly publish: (state: ShortsQueueState) => void;
  private readonly onError: (error: unknown) => void;

  constructor(
    initialVideoId: string,
    load: () => Promise<ShortsPage>,
    publish: (state: ShortsQueueState) => void,
    onError: (error: unknown) => void,
    options: ShortsQueueOptions = {},
  ) {
    this.state = {videoIds: [initialVideoId], hasMore: true};
    this.load = load;
    this.publish = publish;
    this.onError = onError;
    this.homeVideoIds = [...(options.homeVideoIds ?? [])];
    this.getHomeVideoIds = options.getHomeVideoIds;
    this.loadPersonalHome = options.loadPersonalHome;
    this.loadGuest = options.loadGuest;
    this.isAuthorized = options.isAuthorized ?? (() => true);
    this.isHomeVideoSeen = options.isHomeVideoSeen ?? (() => false);
  }

  async fetchMore() {
    if (this.disposed || this.loading || !this.state.hasMore) return;
    if (!this.isAuthorized()) {
      this.finish();
      return;
    }
    this.refreshHomeIds();
    if (this.phase === "primary" && this.getHomeVideoIds) {
      const cachedHomeIds = this.takeHomeIds();
      if (cachedHomeIds.length > 0) {
        this.state = {
          videoIds: appendShortIds(this.state.videoIds, cachedHomeIds),
          hasMore: true,
        };
        this.publish(this.state);
        return;
      }
    }
    this.loading = true;
    try {
      if (this.phase === "primary") {
        let primaryAdded = false;
        try {
          primaryAdded = await this.loadPrimaryUntilNewItems();
        } catch {
          // A watch-next failure does not switch the source to guest data.
          this.page = undefined;
        }
        if (this.disposed) return;
        if (!this.isAuthorized()) {
          this.finish();
          return;
        }
        if (primaryAdded && this.page?.wn_has_continuation) {
          this.publishState(true);
          return;
        }
        this.phase = "home";
      }

      if (this.phase === "home") {
        if (!this.isAuthorized()) {
          this.finish();
          return;
        }
        let addedHomeIds = this.takeHomeIds();
        if (addedHomeIds.length === 0 && this.loadPersonalHome) {
          try {
            const ids = await this.loadPersonalHome(this.state.videoIds);
            if (this.disposed) return;
            if (!this.isAuthorized()) {
              this.finish();
              return;
            }
            this.homeVideoIds = [...ids];
            this.homeCursor = 0;
            addedHomeIds = this.takeHomeIds();
          } catch (error) {
            if (this.disposed) return;
            this.onError(error);
          }
        }
        if (this.disposed) return;
        this.phase = addedHomeIds.length > 0 ? "home" : "done";
        this.state = {
          videoIds: appendShortIds(this.state.videoIds, addedHomeIds),
          hasMore: this.phase !== "done" || Boolean(this.loadGuest),
        };
        if (addedHomeIds.length === 0 && this.loadGuest) {
          this.phase = "guest";
          const guestAdded = await this.loadGuestUntilNewItems();
          if (this.disposed) return;
          if (!guestAdded || !this.guestPage?.wn_has_continuation) {
            this.phase = "done";
          }
          this.state = {...this.state, hasMore: this.phase !== "done"};
        }
        this.publish(this.state);
      } else if (this.phase === "guest") {
        const guestAdded = await this.loadGuestUntilNewItems();
        if (this.disposed) return;
        if (!guestAdded || !this.guestPage?.wn_has_continuation) {
          this.phase = "done";
        }
        this.state = {...this.state, hasMore: this.phase !== "done"};
        this.publish(this.state);
      }
    } catch (error) {
      if (this.disposed) return;
      this.phase = "done";
      this.state = {...this.state, hasMore: false};
      this.publish(this.state);
      this.onError(error);
    } finally {
      this.loading = false;
    }
  }

  dispose() {
    this.disposed = true;
  }

  /** One explicit user retry; no automatic retry loop is started. */
  retry() {
    if (this.disposed || this.loading) return;
    this.page = undefined;
    this.guestPage = undefined;
    this.phase = "primary";
    this.state = {...this.state, hasMore: true};
    this.fetchMore();
  }

  private async loadPrimaryUntilNewItems(): Promise<boolean> {
    const previousLength = this.state.videoIds.length;
    let emptyPages = 0;

    do {
      if (!this.isAuthorized()) return false;
      const page = this.page
        ? await this.page.getWatchNextContinuation()
        : await this.load();
      if (this.disposed) return false;
      if (!this.isAuthorized()) return false;
      this.page = page;
      this.state = {
        videoIds: appendShortIds(
          this.state.videoIds,
          (page.watch_next_feed ?? []).map(shortIdFromEndpoint),
        ),
        hasMore: page.wn_has_continuation,
      };
      emptyPages += 1;
    } while (
      this.state.videoIds.length === previousLength &&
      this.page.wn_has_continuation &&
      emptyPages < MAX_EMPTY_PAGES
    );

    return this.state.videoIds.length > previousLength;
  }

  private takeHomeIds() {
    const currentIds = new Set(this.state.videoIds);
    const result: string[] = [];

    while (this.homeCursor < this.homeVideoIds.length) {
      const id = this.homeVideoIds[this.homeCursor++];
      if (!id || currentIds.has(id) || this.isHomeVideoSeen(id)) continue;
      currentIds.add(id);
      result.push(id);
    }

    return result;
  }

  private refreshHomeIds() {
    const incoming = this.getHomeVideoIds?.() ?? [];
    if (incoming.length === 0) return;
    const known = new Set(this.homeVideoIds);
    for (const id of incoming) {
      if (id && !known.has(id)) {
        known.add(id);
        this.homeVideoIds.push(id);
      }
    }
  }

  private async loadGuestUntilNewItems() {
    if (!this.loadGuest) return false;
    const previousLength = this.state.videoIds.length;
    let emptyPages = 0;
    do {
      const page = this.guestPage
        ? await this.guestPage.getWatchNextContinuation()
        : await this.loadGuest();
      if (this.disposed) return false;
      this.guestPage = page;
      this.state = {
        videoIds: appendShortIds(
          this.state.videoIds,
          (page.watch_next_feed ?? []).map(shortIdFromEndpoint),
        ),
        hasMore: page.wn_has_continuation,
      };
      emptyPages += 1;
    } while (
      this.state.videoIds.length === previousLength &&
      this.guestPage.wn_has_continuation &&
      emptyPages < MAX_EMPTY_PAGES
    );
    return this.state.videoIds.length > previousLength;
  }

  private finish() {
    this.phase = "done";
    this.state = {...this.state, hasMore: false};
    this.publish(this.state);
  }

  private publishState(hasMore: boolean) {
    this.state = {...this.state, hasMore};
    this.publish(this.state);
  }
}
