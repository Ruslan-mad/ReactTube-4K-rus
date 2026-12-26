import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";

import {
  appendShortIds,
  getShortsWindow,
  interpretShortsRemoteEvent,
  shouldHandleShortsIntent,
  shortIdFromEndpoint,
  shouldPrefetchShorts,
  stepShortIndex,
} from "../src/components/shorts/tv/shortsQueueModel.ts";

test("reads the video id of a reel endpoint", () => {
  assert.equal(shortIdFromEndpoint({payload: {videoId: "abc"}}), "abc");
  assert.equal(shortIdFromEndpoint("xyz"), "xyz");
  assert.equal(shortIdFromEndpoint({payload: {}}), undefined);
  assert.equal(shortIdFromEndpoint({payload: {videoId: ""}}), undefined);
  assert.equal(shortIdFromEndpoint(undefined), undefined);
});

test("appends new shorts in order and skips duplicates", () => {
  assert.deepEqual(appendShortIds(["a"], ["a", "b", undefined, "c", "b"]), [
    "a",
    "b",
    "c",
  ]);
});

test("returns a fresh queue even when nothing new arrives", () => {
  const existing = ["a", "b"];
  const result = appendShortIds(existing, ["b"]);
  assert.deepEqual(result, ["a", "b"]);
  assert.notEqual(result, existing);
});

test("steps through the queue and stops at both ends", () => {
  assert.equal(stepShortIndex(0, "next", 3), 1);
  assert.equal(stepShortIndex(2, "next", 3), 2);
  assert.equal(stepShortIndex(1, "previous", 3), 0);
  assert.equal(stepShortIndex(0, "previous", 3), 0);
  assert.equal(stepShortIndex(0, "next", 0), 0);
});

test("prefetches when the end of the queue comes close", () => {
  assert.equal(shouldPrefetchShorts(0, 1), true);
  assert.equal(shouldPrefetchShorts(0, 10), false);
  assert.equal(shouldPrefetchShorts(7, 10), true);
  assert.equal(shouldPrefetchShorts(6, 10), false);
});

test("maps tvOS presses to shorts intents", () => {
  assert.equal(interpretShortsRemoteEvent({eventType: "down"}, "ios"), "next");
  assert.equal(
    interpretShortsRemoteEvent({eventType: "up"}, "ios"),
    "previous",
  );
  assert.equal(
    interpretShortsRemoteEvent({eventType: "playPause"}, "ios"),
    "togglePlay",
  );
  assert.equal(
    interpretShortsRemoteEvent({eventType: "left"}, "ios"),
    undefined,
  );
  assert.equal(
    interpretShortsRemoteEvent({eventType: "swipeDown"}, "ios"),
    undefined,
  );
});

test("counts an Android TV key only once, on release", () => {
  assert.equal(
    interpretShortsRemoteEvent(
      {eventType: "down", eventKeyAction: 0},
      "android",
    ),
    undefined,
  );
  assert.equal(
    interpretShortsRemoteEvent(
      {eventType: "down", eventKeyAction: 1},
      "android",
    ),
    "next",
  );
});

test("counts a tvOS Play/Pause event once when native phases are present", () => {
  assert.equal(
    interpretShortsRemoteEvent(
      {eventType: "playPause", eventKeyAction: 0},
      "ios",
    ),
    undefined,
  );
  assert.equal(
    interpretShortsRemoteEvent(
      {eventType: "playPause", eventKeyAction: 1},
      "ios",
    ),
    "togglePlay",
  );
  assert.equal(
    interpretShortsRemoteEvent({eventType: "playPause"}, "ios"),
    "togglePlay",
  );
});

test("keeps Play/Pause available over comments while the panel owns D-pad", () => {
  assert.equal(shouldHandleShortsIntent("togglePlay", false, true), true);
  assert.equal(shouldHandleShortsIntent("next", false, true), false);
  assert.equal(shouldHandleShortsIntent("togglePlay", false, false), false);
  assert.equal(shouldHandleShortsIntent("previous", true, false), true);
});

test("the center control pauses/resumes and exposes the paused state", () => {
  const screen = readFileSync("src/screens/tv/ShortsScreen.tsx", "utf8");
  const item = readFileSync("src/components/shorts/tv/TVShortItem.tsx", "utf8");

  assert.match(screen, /setPaused\(previous => !previous\)/);
  assert.match(item, /onPress=\{onTogglePause\}/);
  assert.match(item, /accessibilityState=\{\{selected: paused\}\}/);
  assert.match(item, /active && paused/);
  assert.match(item, /name=\{"play-arrow"\}/);
});

test("TV Shorts use full bleed video and keep actions and page hints at the sides", () => {
  const item = readFileSync("src/components/shorts/tv/TVShortItem.tsx", "utf8");

  assert.match(item, /const cardHeight = height;/);
  assert.match(item, /Math\.round\(cardHeight \* SHORT_ASPECT_RATIO\)/);
  assert.match(item, /actions: \{\s*flexDirection: "row"/);
  assert.match(
    item,
    /icon=\{"keyboard-arrow-up"\}\s+placement=\{"top"\}\s+visible=\{hasPrevious\}/,
  );
  assert.match(
    item,
    /icon=\{"keyboard-arrow-down"\}\s+placement=\{"bottom"\}\s+visible=\{hasNext\}/,
  );
  assert.match(
    item,
    /placement === "top" \? styles\.hintTop : styles\.hintBottom/,
  );
  assert.match(item, /hintTop: \{\s*top: 18/);
  assert.match(item, /hintBottom: \{\s*bottom: 18/);
  assert.doesNotMatch(item, /borderRadius: theme\.radii\.panel/);
});

test("TV Shorts stay on the fail-closed SDR HLS path without HDR opt-in", () => {
  const item = readFileSync("src/components/shorts/tv/TVShortItem.tsx", "utf8");
  const hook = readFileSync("src/hooks/useVideoDetails.ts", "utf8");
  const automatic = readFileSync("src/utils/AutomaticVideoSource.ts", "utf8");

  assert.match(
    item,
    /useVideoDetails\(videoId,\s*"TV",\s*undefined,\s*undefined,\s*\{tvShorts:\s*true\}\)/,
  );
  assert.doesNotMatch(item, /allowHdrVp9\s*:/);
  assert.match(
    hook,
    /const playbackMode: PlaybackMode = tvShorts\s*\?\s*"generated"/,
  );
  assert.match(hook, /maxQualityTier: tvShorts \? 1080/);
  assert.match(
    hook,
    /preferSignedIn: tvShorts && !!tvYoutube\?\.session\.logged_in/,
  );
  assert.match(hook, /shouldExcludeHdrHlsForTvSurface/);
  assert.match(hook, /excludeHdrVariants/);
  assert.match(automatic, /requireYoutubeHlsReplacement && !replaced/);
});

test("preloaded next Shorts player stays paused and does not report watch progress", () => {
  const item = readFileSync("src/components/shorts/tv/TVShortItem.tsx", "utf8");
  assert.match(
    item,
    /PRELOAD_NEXT_PLAYER = Platform\.OS === "ios" && Platform\.isTV/,
  );
  assert.match(item, /isActive: active/);
  assert.match(
    item,
    /if \(!active\) return;\s*reportProgress\(data\.currentTime\)/,
  );
  assert.match(item, /trackWatchProgress\(data\.currentTime\)/);
});

test("keeps the neighbours of the active short mounted", () => {
  assert.deepEqual(getShortsWindow(["a", "b", "c", "d"], 1), [
    {videoId: "a", role: "previous"},
    {videoId: "b", role: "active"},
    {videoId: "c", role: "next"},
  ]);
});

test("leaves out neighbours beyond the ends of the queue", () => {
  assert.deepEqual(getShortsWindow(["a", "b"], 0), [
    {videoId: "a", role: "active"},
    {videoId: "b", role: "next"},
  ]);
  assert.deepEqual(getShortsWindow(["a"], 0), [{videoId: "a", role: "active"}]);
});

test("tvOS mounts the next player only after real progress, while Down is immediately available", () => {
  const queue = ["a", "b", "c"];
  assert.deepEqual(getShortsWindow(queue, 0, false), [
    {videoId: "a", role: "active"},
  ]);
  const next = stepShortIndex(0, "next", queue.length);
  assert.deepEqual(getShortsWindow(queue, next, false), [
    {videoId: "a", role: "previous"},
    {videoId: "b", role: "active"},
  ]);
  const primed = getShortsWindow(queue, 0, true);
  assert.equal(
    primed[1].videoId,
    getShortsWindow(queue, next, true)[1].videoId,
  );
  const item = readFileSync("src/components/shorts/tv/TVShortItem.tsx", "utf8");
  const screen = readFileSync("src/screens/tv/ShortsScreen.tsx", "utf8");
  assert.match(
    item,
    /data\.currentTime > 0 && !paused\) onFirstPlayback\?\.\(\)/,
  );
  assert.match(item, /active && unavailableReason\) onFirstPlayback\?\.\(\)/);
  assert.match(screen, /key=\{id\}/);
  assert.match(screen, /getShortsWindow\(videoIds, index, preloadNext\)/);
  assert.match(screen, /Platform\.OS === "ios" && Platform\.isTV/);
});
