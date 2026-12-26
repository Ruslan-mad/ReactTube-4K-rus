export type RailFocusKey =
  | "search"
  | "home"
  | "subscriptions"
  | "shorts"
  | "history"
  | "myYoutube"
  | "login"
  | "settings";

export const SHORTS_FOCUS_DELAY_MS = 500;

/** Search stays first visually, but Home owns tvOS's initial focus pass. */
export function canFocusRailItem(key: RailFocusKey, initialHomeFocus: boolean) {
  return !initialHomeFocus || key === "home";
}

export interface RailFocusController {
  focus: (
    key: RailFocusKey,
    options?: {authenticated?: boolean; suppressShortsAutoFocus?: boolean},
  ) => void;
  blur: (key: RailFocusKey) => void;
  activate: (key: RailFocusKey) => void;
  cancel: () => void;
}

/** Select ordinary destinations on focus and give Shorts one cancellable pause. */
export function createRailFocusController(
  select: (key: RailFocusKey, automatic: boolean) => void,
  options: {
    delayMs?: number;
    schedule?: typeof setTimeout;
    cancelScheduled?: typeof clearTimeout;
  } = {},
): RailFocusController {
  const delayMs = options.delayMs ?? SHORTS_FOCUS_DELAY_MS;
  const schedule = options.schedule ?? setTimeout;
  const cancelScheduled = options.cancelScheduled ?? clearTimeout;
  let focusedKey: RailFocusKey | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const cancel = () => {
    if (timer !== undefined) {
      cancelScheduled(timer);
      timer = undefined;
    }
  };

  return {
    focus(key, {authenticated = false, suppressShortsAutoFocus = false} = {}) {
      cancel();
      focusedKey = key;

      if (key === "login") return;
      if (key !== "shorts") {
        select(key, true);
        return;
      }
      if (!authenticated || suppressShortsAutoFocus) return;

      timer = schedule(() => {
        timer = undefined;
        if (focusedKey === "shorts") select("shorts", true);
      }, delayMs);
    },
    blur(key) {
      if (focusedKey !== key) return;
      focusedKey = undefined;
      cancel();
    },
    activate(key) {
      cancel();
      focusedKey = key;
      select(key, false);
    },
    cancel,
  };
}
