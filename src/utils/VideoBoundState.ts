export interface VideoBoundState<T> {
  videoID: string;
  value: T;
}

/** Returns cached or loaded data only while it belongs to the active video. */
export function valueForVideo<T>(
  state: VideoBoundState<T> | undefined,
  videoID: string,
): T | undefined {
  return state?.videoID === videoID ? state.value : undefined;
}
