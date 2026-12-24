import type {VideoData} from "@/extraction/Types";
import {shortsStartSelector} from "@/screens/tv/shortsFeedModel";
import {ShortsHomeCache} from "@/utils/shortsHomeCacheModel";

const cache = new ShortsHomeCache<VideoData>();

/** Keep only compact, in-memory Shorts candidates from the current Home feed. */
export function setShortsHomeCache(
  items: readonly VideoData[],
  expectedGeneration?: number,
) {
  return cache.set(
    items.map(item => ({...item})),
    expectedGeneration,
  );
}

export function getShortsHomeCache() {
  return cache.get();
}

export function getShortsHomeCacheGeneration() {
  return cache.getGeneration();
}

export function clearShortsHomeCache() {
  cache.clear();
  shortsStartSelector.reset();
}
