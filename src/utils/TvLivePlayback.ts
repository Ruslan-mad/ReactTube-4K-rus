import {withPlaybackDeadline} from "./PlaybackDeadline.ts";
import type {StreamingSource} from "./PlaybackSource";
import type {TvLiveProbe} from "./TvLiveProbe";
import type {YT, YTTV} from "./Youtube";

type Info = YT.VideoInfo | YTTV.VideoInfo;

export type TvLiveSource = {uri: string; client: string} & (
  | {live: "tv"; info: YTTV.VideoInfo}
  | {live: "player"; player: StreamingSource}
);

export class TvLiveUnavailableError extends Error {}

export type TvLiveCandidate =
  | {source: "tv"; info: YTTV.VideoInfo}
  | {source: "player"; info: YT.VideoInfo};

export interface TvLiveDiagnostic {
  probes?: TvLiveProbe[];
  localHls?: boolean;
  source: TvLiveSource["live"];
  playable: boolean;
  hasHls: boolean;
  hasDash: boolean;
  selected: boolean;
}

/** Recordings can still have is_live_content. Only an ongoing broadcast is live. */
export function activeTvBroadcast(info: Info) {
  const basic = info.basic_info;
  return !!basic?.is_live && !basic.is_post_live_dvr && !basic.is_upcoming;
}

function liveUri(info: Info, id?: string) {
  const uri = info.streaming_data?.hls_manifest_url;
  if (
    !id ||
    info.basic_info?.id !== id ||
    !activeTvBroadcast(info) ||
    info.playability_status?.status !== "OK" ||
    !uri
  )
    return undefined;
  try {
    const url = new URL(uri);
    if (
      url.protocol === "https:" &&
      url.hostname &&
      !url.username &&
      !url.password
    )
      return uri;
  } catch {
    // An invalid manifest must not fall through to a VOD-only path.
  }
  return undefined;
}

export type LiveAcceptance = (info: YT.VideoInfo) => boolean | undefined;

/**
 * Race the existing TV request against /player. A VOD response still starts
 * immediately. Empty/denied player results can use a late, independently
 * playable TV live response, within the caller's existing preparation deadline.
 */
export async function resolveTvLivePlayback(
  id: string | undefined,
  signal: AbortSignal,
  metadata: Promise<YTTV.VideoInfo | undefined> | undefined,
  resolvePlayer: (
    signal: AbortSignal,
    acceptLive: LiveAcceptance,
  ) => Promise<StreamingSource | undefined>,
  report?: (diagnostic: TvLiveDiagnostic) => void,
  onMissingHls?: (
    diagnostic: TvLiveDiagnostic,
    candidates: TvLiveCandidate[],
  ) => Promise<
    | {candidate: TvLiveCandidate; masterUri: string; stop: () => Promise<void>}
    | undefined
  >,
): Promise<TvLiveSource | StreamingSource | undefined> {
  if (signal.aborted) return undefined;
  const controller = new AbortController();
  const aborted = new Promise<undefined>(resolve => {
    controller.signal.addEventListener("abort", () => resolve(undefined), {
      once: true,
    });
  });
  const cancel = () => controller.abort();
  signal.addEventListener("abort", cancel, {once: true});
  let diagnostic: TvLiveDiagnostic | undefined;
  const candidates = new Map<TvLiveCandidate["source"], TvLiveCandidate>();
  const inspect = (candidate: TvLiveCandidate) => {
    const {info, source} = candidate;
    if (!activeTvBroadcast(info) || !id || info.basic_info.id !== id) return;
    const uri = liveUri(info, id);
    if (
      !uri &&
      info.playability_status?.status === "OK" &&
      info.streaming_data &&
      !info.streaming_data.hls_manifest_url
    ) {
      candidates.set(source, candidate);
    }
    if (
      !uri &&
      diagnostic?.playable &&
      info.playability_status?.status !== "OK"
    )
      return;
    diagnostic = {
      source,
      playable: info.playability_status?.status === "OK",
      hasHls: !!info.streaming_data?.hls_manifest_url,
      hasDash: !!info.streaming_data?.dash_manifest_url,
      selected: !!uri,
    };
    return uri;
  };
  const acceptLive: LiveAcceptance = info => {
    if (controller.signal.aborted || info.basic_info?.is_upcoming) return false;
    if (!activeTvBroadcast(info)) return undefined;
    return !!inspect({info, source: "player"});
  };
  const tv = Promise.resolve(metadata).then(
    (info): TvLiveSource | undefined => {
      if (!info || signal.aborted) return;
      const uri = inspect({info, source: "tv"});
      if (uri) return {live: "tv", client: "TV", info, uri};
    },
    () => undefined,
  );
  // If /player is exhausted, a stuck /next must not consume the entire
  // preparation budget. The TV request has already been running in parallel.
  const waitForTv = () =>
    withPlaybackDeadline(Promise.race([tv, aborted]), 6000, () => {}).catch(
      () => undefined,
    );
  const primary = async (): Promise<
    TvLiveSource | StreamingSource | undefined
  > => {
    let source: StreamingSource | undefined;
    try {
      source = await resolvePlayer(controller.signal, acceptLive);
    } catch (error) {
      if (controller.signal.aborted) return;
      const fallback = await waitForTv();
      if (fallback || diagnostic?.playable) return fallback;
      throw error;
    }
    if (controller.signal.aborted) return;
    if (!source) return waitForTv();
    if (!activeTvBroadcast(source.info)) return source;
    const uri = liveUri(source.info, id);
    return uri
      ? {live: "player", client: source.client, player: source, uri}
      : waitForTv();
  };
  try {
    const player = primary();
    const winner = await Promise.race([
      player,
      tv.then(source => source ?? player),
      aborted,
    ]);
    if (signal.aborted) return;
    if (winner) {
      if (!("live" in winner)) {
        diagnostic = undefined;
        return winner;
      }
      if (winner.live === "tv") cancel();
      inspect(
        winner.live === "tv"
          ? {source: "tv", info: winner.info}
          : {source: "player", info: winner.player.info},
      );
    } else if (diagnostic?.playable) {
      const local =
        candidates.size && onMissingHls
          ? await onMissingHls(diagnostic, Array.from(candidates.values()))
          : undefined;
      if (signal.aborted) return;
      if (local) {
        const {candidate, masterUri: uri} = local;
        if (!Array.from(candidates.values()).includes(candidate)) {
          await local.stop();
          throw new TvLiveUnavailableError("Invalid live source");
        }
        // The periodic diagnostics callback retains the same record.
        Object.assign(diagnostic, {
          selected: true,
          source: candidate.source,
          localHls: true,
        });
        if (candidate.source === "tv")
          return {live: "tv", info: candidate.info, client: "TV", uri};
        return {
          live: "player",
          uri,
          client: "live",
          player: {
            info: candidate.info,
            client: "live",
            satisfied: "fallback",
            hasHlsManifest: false,
            canGenerateHls: false,
            canUseSabr: false,
          },
        };
      }
      throw new TvLiveUnavailableError("No compatible live HLS");
    }
    return winner;
  } finally {
    signal.removeEventListener("abort", cancel);
    if (!signal.aborted && diagnostic) {
      report?.(diagnostic);
    }
  }
}
