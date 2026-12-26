/**
 * Where playback starts, together with where that position came from.
 *
 * The origin is fixed when the position is set: deciding it later from the
 * live position would turn a dropped near-end marker into a seek once the
 * first progress event arrives.
 */
export interface PlaybackStart {
  seconds?: number;
  /** Taken from the running player (source switch, refresh), not a saved marker. */
  fromPlayback: boolean;
}

export interface PlaybackProgressUpdate {
  position?: number;
  resumeTargetReached: boolean;
}

const RESUME_TARGET_TOLERANCE_SECONDS = 0.75;

/** Ignore the initial zero from a source that is still seeking to its start. */
export function updatePlaybackProgress(
  previousSeconds: number | undefined,
  currentSeconds: number,
  resumeTargetSeconds?: number,
): PlaybackProgressUpdate {
  if (!Number.isFinite(currentSeconds) || currentSeconds < 0) {
    return {position: previousSeconds, resumeTargetReached: false};
  }

  if (
    resumeTargetSeconds !== undefined &&
    resumeTargetSeconds > 0 &&
    currentSeconds + RESUME_TARGET_TOLERANCE_SECONDS < resumeTargetSeconds
  ) {
    return {position: previousSeconds, resumeTargetReached: false};
  }

  return {
    position: currentSeconds,
    resumeTargetReached:
      resumeTargetSeconds === undefined ||
      currentSeconds + RESUME_TARGET_TOLERANCE_SECONDS >= resumeTargetSeconds,
  };
}

/** A start at the running player's current position. */
export function playbackStartAt(seconds: number | undefined): PlaybackStart {
  return {seconds, fromPlayback: seconds !== undefined};
}

/** Keeps a source reload at the current position without carrying it to another video. */
export function playbackStartAfterReload({
  sameVideo,
  currentSeconds,
  previousStartSeconds,
  requestedStartSeconds,
}: {
  sameVideo: boolean;
  currentSeconds?: number;
  previousStartSeconds?: number;
  requestedStartSeconds?: number;
}): number | undefined {
  if (!sameVideo) {
    return requestedStartSeconds;
  }

  return currentSeconds ?? previousStartSeconds ?? requestedStartSeconds;
}

/** Near-end saved markers restart; a live source switch keeps its exact position. */
export function clampPlaybackResumePosition(
  seconds: number | undefined,
  durationSeconds: number | undefined,
  fromCurrentPlayback = false,
): number | undefined {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  if (!durationSeconds) return seconds;
  const limit = fromCurrentPlayback ? durationSeconds : durationSeconds - 5;
  return seconds < limit ? seconds : undefined;
}

/** Only numeric endpoint offsets take priority over a card's progress estimate. */
export function requestedPlaybackStart(
  endpointSeconds: unknown,
  cardSeconds?: number,
): number | undefined {
  const value =
    typeof endpointSeconds === "string" &&
    /^\d+(?:\.\d+)?$/.test(endpointSeconds)
      ? Number(endpointSeconds)
      : endpointSeconds;
  if (typeof value === "number" && Number.isFinite(value) && value >= 0)
    return value;
  return cardSeconds !== undefined &&
    Number.isFinite(cardSeconds) &&
    cardSeconds >= 0
    ? cardSeconds
    : undefined;
}

/** AVPlayer loads a master before react-native-video applies its precise seek. */
export function hlsResumeUri(uri: string | undefined, seconds?: number) {
  const prefix = "data:application/vnd.apple.mpegurl,";
  if (
    !seconds ||
    !Number.isFinite(seconds) ||
    seconds <= 0 ||
    !uri?.startsWith(prefix)
  )
    return uri;
  try {
    const master = decodeURIComponent(uri.slice(prefix.length));
    if (!master.startsWith("#EXTM3U") || master.includes("#EXT-X-START:"))
      return uri;
    const hint =
      "#EXT-X-START:TIME-OFFSET=" + seconds.toFixed(3) + ",PRECISE=YES";
    return (
      prefix +
      encodeURIComponent(master.replace(/^#EXTM3U/, "#EXTM3U\n" + hint))
    );
  } catch {
    return uri;
  }
}
