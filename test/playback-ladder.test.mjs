import assert from "node:assert/strict";
import test from "node:test";

import {
  buildPlaybackLadder,
  describeSourceKind,
  isVp9PlaybackSource,
  sameLadder,
} from "../src/utils/PlaybackLadder.ts";

const ALL_SOURCES = {
  sabrHlsUrl: "data:application/vnd.apple.mpegurl,sabr",
  generatedHlsUrl: "data:application/vnd.apple.mpegurl,generated",
  youtubeHlsUrl: "https://manifest.googlevideo.test/master.m3u8",
  progressiveUrl: "https://media.googlevideo.test/videoplayback",
};

const kinds = ladder => ladder.map(step => step.kind);

test("puts the chosen mode first and keeps the rest as a safety net", () => {
  assert.deepEqual(kinds(buildPlaybackLadder(ALL_SOURCES, "sabr")), [
    "sabr-hls",
    "generated-hls",
    "youtube-hls",
    "progressive",
  ]);

  assert.deepEqual(kinds(buildPlaybackLadder(ALL_SOURCES, "generated")), [
    "generated-hls",
    "youtube-hls",
    "progressive",
  ]);
});

test("SABR mode without a segment server drops through to the generated manifest", () => {
  // This is the phase 6.6 fallback: no local server means no SABR URL was built,
  // so the ladder starts one step lower without anything having to fail first.
  const {sabrHlsUrl: _unused, ...withoutSabr} = ALL_SOURCES;

  assert.deepEqual(kinds(buildPlaybackLadder(withoutSabr, "sabr")), [
    "generated-hls",
    "youtube-hls",
    "progressive",
  ]);
});

test("SABR mode falls all the way to YouTube's manifest when nothing else is there", () => {
  assert.deepEqual(
    kinds(
      buildPlaybackLadder({youtubeHlsUrl: ALL_SOURCES.youtubeHlsUrl}, "sabr"),
    ),
    ["youtube-hls"],
  );
});

test("names the SABR step", () => {
  assert.equal(describeSourceKind("sabr-hls"), "SABR");
});

test("collapses steps that point at the same URL", () => {
  const shared = "https://manifest.googlevideo.test/master.m3u8";

  const ladder = buildPlaybackLadder(
    {sabrHlsUrl: shared, youtubeHlsUrl: shared},
    "sabr",
  );

  assert.deepEqual(kinds(ladder), ["sabr-hls"]);
});

test("recognises an unchanged ladder", () => {
  const a = buildPlaybackLadder(ALL_SOURCES, "sabr");
  const b = buildPlaybackLadder(ALL_SOURCES, "sabr");

  assert.ok(sameLadder(a, b));
  assert.ok(!sameLadder(a, buildPlaybackLadder(ALL_SOURCES, "generated")));
});

test("the VLC player puts its direct streams first and skips what it cannot open", () => {
  const ladder = buildPlaybackLadder(
    {
      ...ALL_SOURCES,
      vlc: {
        videoUrl: "https://media.googlevideo.test/vp9",
        audioUrl: "https://media.googlevideo.test/audio",
      },
    },
    "sabr",
    "vlc",
  );

  assert.deepEqual(kinds(ladder), ["vlc", "youtube-hls", "progressive"]);
  assert.equal(ladder[0].audioUri, "https://media.googlevideo.test/audio");
  assert.equal(ladder[0].label, "VLC");
  assert.equal(ladder[1].audioUri, undefined);
});

test("the VLC player falls back to YouTube's manifest without direct streams", () => {
  assert.deepEqual(
    kinds(buildPlaybackLadder(ALL_SOURCES, "generated", "vlc")),
    ["youtube-hls", "progressive"],
  );
});

test("HDR and SDR VP9 have separate native ladder steps before AVC", () => {
  const sources = {
    ...ALL_SOURCES,
    vp9HdrHlsUrl: "data:application/vnd.apple.mpegurl,hdr",
    vp9SdrHlsUrl: "data:application/vnd.apple.mpegurl,sdr",
  };
  assert.deepEqual(kinds(buildPlaybackLadder(sources, "youtube-hls")), [
    "youtube-vp9-hdr-hls",
    "youtube-vp9-sdr-hls",
    "youtube-hls",
    "generated-hls",
    "progressive",
  ]);
  assert.deepEqual(kinds(buildPlaybackLadder(sources, "youtube-hls", "vlc")), [
    "youtube-hls",
    "progressive",
  ]);
  assert.equal(isVp9PlaybackSource("youtube-vp9-hdr-hls"), true);
  assert.equal(isVp9PlaybackSource("youtube-vp9-sdr-hls"), true);
  assert.equal(isVp9PlaybackSource("youtube-hls"), false);

  // A Shorts source that only supplies SDR never gains an HDR step.
  assert.deepEqual(
    kinds(
      buildPlaybackLadder(
        {
          vp9SdrHlsUrl: sources.vp9SdrHlsUrl,
          youtubeHlsUrl: sources.youtubeHlsUrl,
        },
        "youtube-hls",
      ),
    ),
    ["youtube-vp9-sdr-hls", "youtube-hls"],
  );
  // The shared mode arrays must not be mutated by prepending the VP9 step.
  assert.deepEqual(kinds(buildPlaybackLadder(ALL_SOURCES, "youtube-hls")), [
    "youtube-hls",
    "generated-hls",
    "progressive",
  ]);
});

test("a PQ no-CODECS retry keeps the same kind before the SDR fallback", () => {
  const first = "data:application/vnd.apple.mpegurl,extended-pq";
  const retry = "data:application/vnd.apple.mpegurl,short-pq";
  const ladder = buildPlaybackLadder(
    {
      ...ALL_SOURCES,
      vp9HdrHlsUrl: first,
      vp9HdrRetryHlsUrl: retry,
      vp9SdrHlsUrl: "data:application/vnd.apple.mpegurl,sdr",
    },
    "youtube-hls",
  );

  assert.deepEqual(kinds(ladder).slice(0, 3), [
    "youtube-vp9-hdr-hls",
    "youtube-vp9-hdr-hls",
    "youtube-vp9-sdr-hls",
  ]);
  assert.deepEqual(
    ladder.slice(0, 2).map(step => step.uri),
    [first, retry],
  );
  assert.ok(
    !sameLadder(
      ladder,
      buildPlaybackLadder(
        {
          ...ALL_SOURCES,
          vp9HdrHlsUrl: first,
          vp9HdrRetryHlsUrl: "data:application/vnd.apple.mpegurl,other",
          vp9SdrHlsUrl: "data:application/vnd.apple.mpegurl,sdr",
        },
        "youtube-hls",
      ),
    ),
  );
});

test("the native TV reserve prefers its SABR master, then its own progressive URL", () => {
  const sources = {
    sabrHlsUrl: "http://127.0.0.1:6789/master.m3u8",
    tvProgressiveUrl: "https://media.example/tv",
    progressiveUrl: "https://media.example/primary",
  };
  assert.deepEqual(
    buildPlaybackLadder(sources, "sabr").map(step => step.uri),
    [sources.sabrHlsUrl, sources.tvProgressiveUrl, sources.progressiveUrl],
  );
  assert.deepEqual(
    buildPlaybackLadder(
      {...sources, progressiveUrl: sources.tvProgressiveUrl},
      "youtube-hls",
    ).map(step => step.uri),
    [sources.tvProgressiveUrl],
  );
  assert.equal(
    buildPlaybackLadder(
      {tvProgressiveUrl: sources.tvProgressiveUrl},
      "youtube-hls",
    )[0].uri,
    sources.tvProgressiveUrl,
  );
});
