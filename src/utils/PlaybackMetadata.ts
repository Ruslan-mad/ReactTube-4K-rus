/** Merges asynchronous details without changing the source assigned to a player. */
export function mergeLatePlaybackMetadata<T extends object>(
  prepared: T,
  details: Partial<T>,
): T {
  const keys = [
    "title",
    "short_views",
    "view_count",
    "author",
    "publishDate",
    "description",
    "commentsEntryPointHeader",
    "durationSeconds",
    "playlist",
    "watchNextSections",
    "watchNextFeed",
    "channel_id",
    "thumbnailImage",
    "originalData",
  ] as const;
  const next = {...prepared};
  for (const key of keys) {
    const value = (details as Record<string, unknown>)[key];
    if (value !== undefined) Object.assign(next, {[key]: value});
  }
  return next;
}

type TvPlaybackInfo = {
  basic_info: {id?: string};
  playability_status?: {status?: string};
  streaming_data?: {
    hls_manifest_url?: string;
    adaptive_formats?: readonly unknown[];
    formats?: readonly unknown[];
  };
};

export function summarizeTvInfo(info?: TvPlaybackInfo) {
  return {
    received: !!info,
    playable: info?.playability_status?.status === "OK",
    hasHls: !!info?.streaming_data?.hls_manifest_url,
    adaptiveCount: info?.streaming_data?.adaptive_formats?.length ?? 0,
    progressiveCount: info?.streaming_data?.formats?.length ?? 0,
  };
}

/** Reuse only a matching, playable response from the existing TV request. */
export function matchingTvHls(info: TvPlaybackInfo | undefined, id?: string) {
  const url = info?.streaming_data?.hls_manifest_url;
  if (
    !id ||
    id !== info?.basic_info.id ||
    info.playability_status?.status !== "OK" ||
    !url ||
    !/^https:\/\//i.test(url)
  )
    return undefined;
  return url;
}
