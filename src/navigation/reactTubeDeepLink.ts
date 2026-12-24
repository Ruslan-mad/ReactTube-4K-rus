const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

/** Parse only the app's documented Top Shelf watch URL. */
export function videoIdFromReactTubeUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (
      url.protocol !== "reacttube:" ||
      url.hostname !== "watch" ||
      url.pathname !== ""
    ) {
      return undefined;
    }
    const ids = url.searchParams.getAll("v");
    if (ids.length !== 1 || !VIDEO_ID_PATTERN.test(ids[0])) return undefined;
    return ids[0];
  } catch {
    return undefined;
  }
}
