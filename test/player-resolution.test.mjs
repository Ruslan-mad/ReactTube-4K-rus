import assert from "node:assert/strict";
import test from "node:test";

import {de} from "../src/localization/de.ts";
import {en} from "../src/localization/en.ts";
import {
  clampPlaybackResumePosition,
  hlsResumeUri,
  requestedPlaybackStart,
  playbackStartAfterReload,
  playbackStartAt,
  updatePlaybackProgress,
} from "../src/utils/PlaybackPosition.ts";
import {
  getPlayerResolutionLabel,
  parsePlayerResolution,
  playerResolutions,
} from "../src/utils/PlayerResolution.ts";

test("keeps existing resolution preferences and the default YouTube HLS mode", () => {
  assert.equal(parsePlayerResolution({}).key, "hls");
  assert.equal(parsePlayerResolution({hlsEnabled: false}).key, "http");
  assert.equal(parsePlayerResolution({localHlsEnabled: true}).key, "hlsLocal");
  assert.equal(
    parsePlayerResolution({localHlsEnabled: true, av1Enabled: true}).key,
    "hlsLocalAv1",
  );
  assert.equal(
    parsePlayerResolution({
      sabrEnabled: true,
      localHlsEnabled: true,
      av1Enabled: true,
    }).key,
    "sabr",
  );
});

test("switching modes clears incompatible flags without changing other preferences", () => {
  let settings = {uiLanguage: "de", autoplayEnabled: false};
  for (const key of [
    "sabr",
    "auto",
    "hls",
    "hlsLocalAv1",
    "http",
    "hlsLocal",
  ]) {
    settings = {...settings, ...playerResolutions[key].settings};
    assert.equal(parsePlayerResolution(settings).key, key);
    assert.equal(settings.uiLanguage, "de");
    assert.equal(settings.autoplayEnabled, false);
    assert.equal(settings.sabrEnabled, key === "sabr");
    assert.equal(settings.av1Enabled, key === "sabr" || key === "hlsLocalAv1");
  }
});

test("the explicit resolution takes precedence over old flags and unknown values fall back safely", () => {
  assert.equal(
    parsePlayerResolution({
      playerResolutionType: "auto",
      sabrEnabled: true,
      av1Enabled: true,
    }).key,
    "auto",
  );
  assert.equal(
    parsePlayerResolution({playerResolutionType: "hls", localHlsEnabled: true})
      .key,
    "hls",
  );
  assert.equal(
    parsePlayerResolution({
      playerResolutionType: "unknown",
      localHlsEnabled: true,
    }).key,
    "hlsLocal",
  );
  assert.equal(
    parsePlayerResolution({playerResolutionType: "constructor"}).key,
    "hls",
  );
});

test("every shared resolution option has English and German labels", () => {
  for (const option of Object.values(playerResolutions)) {
    const labelKey = getPlayerResolutionLabel(option.settings);
    assert.equal(labelKey, option.labelKey);
    assert.ok(en[labelKey]);
    assert.ok(de[labelKey]);
  }
});

test("changing resolution resumes at the playback position instead of the original marker", () => {
  assert.equal(
    playbackStartAfterReload({
      sameVideo: true,
      currentSeconds: 125,
      previousStartSeconds: 30,
      requestedStartSeconds: 30,
    }),
    125,
  );
});

test("changing resolution before progress arrives preserves the start marker", () => {
  assert.equal(
    playbackStartAfterReload({
      sameVideo: true,
      previousStartSeconds: 30,
    }),
    30,
  );
});

test("reloading after seeking to the beginning does not restore an older marker", () => {
  assert.equal(
    playbackStartAfterReload({
      sameVideo: true,
      currentSeconds: 0,
      previousStartSeconds: 30,
    }),
    0,
  );
});

test("a new video uses its own start marker and does not inherit playback progress", () => {
  const previous = {
    sameVideo: false,
    currentSeconds: 125,
    previousStartSeconds: 30,
  };
  assert.equal(playbackStartAfterReload(previous), undefined);
  assert.equal(
    playbackStartAfterReload({...previous, requestedStartSeconds: 10}),
    10,
  );
});

test("a fallback near the end preserves playback while an old saved marker restarts", () => {
  assert.equal(clampPlaybackResumePosition(98, 100, true), 98);
  assert.equal(clampPlaybackResumePosition(98, 100), undefined);
});

test("a start keeps the origin it was set with", () => {
  assert.deepEqual(playbackStartAt(98), {seconds: 98, fromPlayback: true});
  assert.deepEqual(playbackStartAt(undefined), {
    seconds: undefined,
    fromPlayback: false,
  });
});

test("a position at or beyond the duration cannot strand the next source", () => {
  assert.equal(clampPlaybackResumePosition(100, 100, true), undefined);
  assert.equal(clampPlaybackResumePosition(101, 100, true), undefined);
  assert.equal(clampPlaybackResumePosition(30, undefined), 30);
});

test("an early zero progress cannot replace a tvOS resume target before its seek", () => {
  const resumeTargetSeconds = 5_071.42;
  const firstProgress = updatePlaybackProgress(
    undefined,
    0,
    resumeTargetSeconds,
  );
  assert.deepEqual(firstProgress, {
    position: undefined,
    resumeTargetReached: false,
  });
  assert.equal(
    playbackStartAfterReload({
      sameVideo: true,
      currentSeconds: firstProgress.position,
      previousStartSeconds: resumeTargetSeconds,
    }),
    resumeTargetSeconds,
  );
  assert.deepEqual(
    updatePlaybackProgress(
      undefined,
      resumeTargetSeconds + 0.2,
      resumeTargetSeconds,
    ),
    {
      position: resumeTargetSeconds + 0.2,
      resumeTargetReached: true,
    },
  );
});

test("tvOS system resume uses one source start and hides the spinner after load", async () => {
  const {readFileSync} = await import("node:fs");
  const component = readFileSync("src/components/VideoComponent.tsx", "utf8");
  const screen = readFileSync("src/screens/VideoScreen.tsx", "utf8");
  const hook = readFileSync("src/hooks/useVideoDetails.ts", "utf8");

  assert.match(component, /startPosition: startPositionSeconds \* 1000/);
  assert.match(component, /!startPositionAtSource/);
  assert.match(component, /sourceKey,/);
  assert.match(component, /\{loading \? \(/);
  assert.match(screen, /startPositionAtSource=\{tvSystemPlayerResume\}/);
  assert.match(
    screen,
    /if \(reportProgress\(data\.currentTime\)\)\s*\{\s*trackWatchProgress/,
  );
  assert.match(hook, /resumeTargetRef\.current/);
});

test("TV resume accepts finite saved seconds and leaves an explicit restart at zero alone", () => {
  assert.equal(requestedPlaybackStart("601.75", 610), 601.75);
  assert.equal(requestedPlaybackStart(0, 610), 0);
  for (const invalid of [-1, NaN, Infinity, {}, "bad", "", undefined, null])
    assert.equal(requestedPlaybackStart(invalid, 610.5), 610.5);
  assert.equal(requestedPlaybackStart(undefined, Infinity), undefined);
  assert.equal(clampPlaybackResumePosition(Infinity, undefined), undefined);
});

test("a local HLS master hints the current resume time without shifting its timeline", () => {
  const prefix = "data:application/vnd.apple.mpegurl,";
  const master =
    "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-STREAM-INF:BANDWIDTH=5000\nvideo.m3u8";
  const uri = prefix + encodeURIComponent(master);
  const resumed = hlsResumeUri(uri, 615.125);
  assert.equal(
    decodeURIComponent(resumed.slice(prefix.length)),
    master.replace(
      "#EXTM3U",
      "#EXTM3U\n#EXT-X-START:TIME-OFFSET=615.125,PRECISE=YES",
    ),
  );
  assert.equal(hlsResumeUri(resumed, 615.125), resumed);
  assert.match(
    decodeURIComponent(hlsResumeUri(uri, 700.5)),
    /TIME-OFFSET=700.500/,
  );
  for (const invalid of [0, -1, NaN, Infinity, undefined])
    assert.equal(hlsResumeUri(uri, invalid), uri);
  for (const untouched of [
    "https://example.test/video.mp4",
    "https://example.test/master.m3u8",
    prefix + "%",
    undefined,
  ])
    assert.equal(hlsResumeUri(untouched, 10), untouched);
});
