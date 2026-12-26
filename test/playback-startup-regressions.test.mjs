import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";

import {PlaybackAttemptController} from "../src/utils/PlaybackAttempt.ts";
import {withPlaybackDeadline} from "../src/utils/PlaybackDeadline.ts";
import {mergeLatePlaybackMetadata} from "../src/utils/PlaybackMetadata.ts";
import {createTimedAbortController} from "../src/utils/TimedAbortController.ts";
import {
  createTvHighQualityHlsPlan,
  shouldPrepareGeneratedAvcFallback,
  shouldShowTvUhdFallback,
  shouldUseAdaptiveTvSdrStartup,
} from "../src/utils/TvHighQualityPlayback.ts";
import {valueForVideo} from "../src/utils/VideoBoundState.ts";

test("source resolution times out and aborts its pending operation", async () => {
  let aborted = false;
  const pending = new Promise(() => {});
  await assert.rejects(
    withPlaybackDeadline(pending, 5, () => {
      aborted = true;
    }),
    /timed out/,
  );
  assert.equal(aborted, true);
});

test("high-quality tvOS resolves playback from /player only", () => {
  const hook = readFileSync("src/hooks/useVideoDetails.ts", "utf8");
  const source = readFileSync("src/utils/PlaybackSource.ts", "utf8");
  assert.match(hook, /playerOnly: tvHighQuality/);
  assert.match(hook, /retryHlsOnly: tvHighQuality/);
  assert.match(source, /playerOnly: options\?\.playerOnly/);
  assert.match(
    source,
    /clients: \["VISIONOS", "IOS", "TV_SIMPLY", "ANDROID_VR"\]/,
  );
  assert.match(source, /acceptFallback: null/);
});

test("late resolution after timeout cannot replace the timeout result", async () => {
  let resolveSource;
  const pending = new Promise(resolve => {
    resolveSource = resolve;
  });
  const result = withPlaybackDeadline(pending, 5, () => {}).catch(
    error => error.message,
  );
  assert.equal(await result, "Playback source resolution timed out");
  resolveSource({uri: "late-source"});
  await Promise.resolve();
  assert.equal(await result, "Playback source resolution timed out");
});

test("a timed out preparation cannot publish its late source", async () => {
  const controller = {
    signal: {aborted: false},
    abort() {
      this.signal.aborted = true;
    },
  };
  let published = false;
  const preparation = new Promise(resolve => {
    setTimeout(() => {
      if (!controller.signal.aborted) published = true;
      resolve();
    }, 15);
  });
  await withPlaybackDeadline(
    preparation,
    5,
    () => controller.abort(),
    "Video playback preparation timed out",
  ).catch(() => undefined);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(published, false);
});

test("late metadata preserves the prepared source and current playback data", () => {
  const prepared = {
    title: "Initial title",
    description: "Initial description",
    hls_manifest_url: "prepared-safe-hls",
    vp9_hdr_hls_url: "prepared-hdr-hls",
    generated_hls_url: "prepared-generated-hls",
    startPosition: 120,
  };
  const merged = mergeLatePlaybackMetadata(prepared, {
    title: "Updated title",
    description: "Updated description",
    hls_manifest_url: "raw-unprepared-hls",
    startPosition: 0,
  });
  assert.equal(merged.title, "Updated title");
  assert.equal(merged.description, "Updated description");
  assert.equal(merged.hls_manifest_url, "prepared-safe-hls");
  assert.equal(merged.vp9_hdr_hls_url, "prepared-hdr-hls");
  assert.equal(merged.generated_hls_url, "prepared-generated-hls");
  assert.equal(merged.startPosition, 120);
});

test("a failed attempt advances once and retry restarts the ladder", () => {
  const playback = new PlaybackAttemptController();
  assert.deepEqual(playback.fail("attempt-0", 2), {
    kind: "advanced",
    index: 1,
  });
  assert.deepEqual(playback.fail("attempt-0", 2), {kind: "ignored"});
  assert.deepEqual(playback.fail("attempt-1", 2), {kind: "exhausted"});
  assert.deepEqual(playback.fail("attempt-1", 2), {kind: "ignored"});

  playback.reset();
  assert.equal(playback.index, 0);
  assert.equal(playback.exhausted, false);
  assert.deepEqual(playback.fail("retry-attempt-0", 2), {
    kind: "advanced",
    index: 1,
  });
});

test("TV high quality plan preserves VP9 tiers and prepares one AVC fallback", () => {
  const plan = createTvHighQualityHlsPlan({
    status: "selected",
    availableTiers: [1440, 2160],
    hdr: {
      uri: "hdr-hls",
      codecs: ["vp09.02"],
      videoRange: "PQ",
      tier: 2160,
      width: 3840,
      height: 2160,
      variants: 1,
    },
    vp9: {
      uri: "sdr-hls",
      codecs: ["vp09.00"],
      videoRange: "SDR",
      tier: 1440,
      width: 2560,
      height: 1440,
      variants: 1,
    },
    avc1080: {
      uri: "avc-hls",
      codecs: ["avc1.640028"],
      tier: 1080,
      width: 1920,
      height: 1080,
      variants: 1,
    },
  });
  assert.equal(plan.hdrUri, "hdr-hls");
  assert.equal(plan.vp9Uri, "sdr-hls");
  assert.equal(plan.avcUri, "avc-hls");
  assert.deepEqual(plan.availableTiers, [1440, 2160]);
  assert.equal(plan.diagnostics.code, "vp9_variant_selected");
  assert.equal(shouldPrepareGeneratedAvcFallback(plan), false);
});

test("only a failed manual 4K request for an advertised 4K source shows a notice", () => {
  const avc = {quality_tiers: [2160, 1080], sabr_hls_url: "avc"};
  assert.equal(shouldShowTvUhdFallback(false, avc), false);
  assert.equal(shouldShowTvUhdFallback(true, avc), true);
  assert.equal(
    shouldShowTvUhdFallback(true, {
      quality_tiers: [2160],
      generated_hls_url: "avc",
    }),
    true,
  );
  for (const quality_tiers of [undefined, [240], [1080], [1440, 1080]]) {
    assert.equal(shouldShowTvUhdFallback(true, {...avc, quality_tiers}), false);
  }
  for (const source of [{vp9_hls_url: "sdr"}, {vp9_hdr_hls_url: "hdr"}]) {
    assert.equal(shouldShowTvUhdFallback(true, {...avc, ...source}), false);
  }
  assert.equal(shouldShowTvUhdFallback(true, {quality_tiers: [2160]}), false);
});

test("adaptive SDR startup is limited to the native TV default or Auto ceiling", () => {
  assert.equal(
    shouldUseAdaptiveTvSdrStartup({
      systemPlayer: true,
      qualityOverride: null,
      configuredQuality: 2160,
      savedQuality: 2160,
    }),
    true,
  );
  assert.equal(
    shouldUseAdaptiveTvSdrStartup({
      systemPlayer: true,
      qualityOverride: "auto",
      configuredQuality: undefined,
      savedQuality: 1440,
    }),
    true,
  );
  assert.equal(
    shouldUseAdaptiveTvSdrStartup({
      systemPlayer: true,
      qualityOverride: 2160,
      configuredQuality: 2160,
      savedQuality: 2160,
    }),
    false,
  );
  assert.equal(
    shouldUseAdaptiveTvSdrStartup({
      systemPlayer: true,
      qualityOverride: "auto",
      savedQuality: 1080,
    }),
    false,
  );
});

test("native playback status accepts only bounded nonnegative integer prepMs", () => {
  const source = readFileSync(
    "modules/media-server/ios/MediaServerModule.swift",
    "utf8",
  );
  assert.match(source, /"hdr", "prepMs"/);
  assert.match(source, /CFGetTypeID\(prepNumber\) != CFBooleanGetTypeID\(\)/);
  assert.match(source, /Int\(exactly: prepNumber\.doubleValue\)/);
  assert.match(source, /prepMs >= 0/);
});

test("timed requests abort on deadline and release the timer on cleanup", async () => {
  const timed = createTimedAbortController(5);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(timed.signal.aborted, true);
  timed.dispose();

  const cancelled = createTimedAbortController(20);
  cancelled.dispose();
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(cancelled.signal.aborted, false);
});

test("video-bound results never expose the previous video's segments", () => {
  const loaded = {videoID: "first", value: [7, 9]};
  assert.deepEqual(valueForVideo(loaded, "first"), [7, 9]);
  assert.equal(valueForVideo(loaded, "second"), undefined);
});
