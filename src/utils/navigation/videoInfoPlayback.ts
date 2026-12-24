export interface NavigationRouteSnapshot {
  key: string;
  name: string;
}

export interface NavigationStateSnapshot {
  index: number;
  routes: readonly NavigationRouteSnapshot[];
}

/** True while the video information panel is the modal directly above video. */
export function isVideoInfoPanelOverRoute(
  state: NavigationStateSnapshot,
  videoRouteKey?: string,
): boolean {
  const panel = state.routes[state.index];
  const video = state.routes[state.index - 1];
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
