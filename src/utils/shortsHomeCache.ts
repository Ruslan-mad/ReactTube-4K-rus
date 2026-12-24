import type {VideoData} from "@/extraction/Types";
import {shortsStartSelector} from "@/screens/tv/shortsFeedModel";

let cachedShorts: VideoData[] = [];
let cacheGeneration = 0;

/** Keep only compact, in-memory Shorts candidates from the current Home feed. */
export function setShortsHomeCache(items: readonly VideoData[]) {
  cachedShorts = items.map(item => ({...item}));
}

export function getShortsHomeCache() {
  return [...cachedShorts];
}

export function getShortsHomeCacheGeneration() {
  return cacheGeneration;
}

export function clearShortsHomeCache() {
  cacheGeneration += 1;
  cachedShorts = [];
  shortsStartSelector.reset();
}
