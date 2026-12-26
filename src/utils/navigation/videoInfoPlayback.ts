export interface NavigationRouteSnapshot {
  key: string;
  name: string;
}

export interface NavigationStateSnapshot {
  index: number;
  routes: readonly NavigationRouteSnapshot[];
}

/** Only the panel and its replies may cover the player without pausing it. */
export function isVideoInfoPanelOverRoute(
  state: NavigationStateSnapshot,
  videoRouteKey?: string,
): boolean {
  const panelIndex =
    state.routes[state.index]?.name === "VideoCommentReplies"
      ? state.index - 1
      : state.index;
  const panel = state.routes[panelIndex];
  const video = state.routes[panelIndex - 1];
  return (
    panel?.name === "VideoPlayerInfo" &&
    video?.name === "VideoScreen" &&
    (videoRouteKey === undefined || video.key === videoRouteKey)
  );
}

export function shouldPauseForNavigation(
  isFocused: boolean,
  isVideoInfoPanelOpen: boolean,
): boolean {
  return !isFocused && !isVideoInfoPanelOpen;
}

export function shouldPauseShortPlayer({
  isActive,
  manuallyPaused,
  isFocused,
  isVideoInfoPanelOpen,
}: {
  isActive: boolean;
  manuallyPaused: boolean;
  isFocused: boolean;
  isVideoInfoPanelOpen: boolean;
}): boolean {
  return (
    !isActive ||
    manuallyPaused ||
    shouldPauseForNavigation(isFocused, isVideoInfoPanelOpen)
  );
}
