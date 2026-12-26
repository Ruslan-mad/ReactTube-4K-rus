import assert from "node:assert/strict";
import test from "node:test";

import {
  isHdrVideoFormat,
  pinRemoteHlsMaster,
  ADAPTIVE_SDR_STARTUP_MARKER,
  pinHlsMasterToQuality,
  selectRemoteYoutubeHlsVp9,
  stripHdrVariantsFromHlsMaster,
} from "../src/utils/VideoQuality.ts";

test("explicit SDR metadata overrides high-bit-depth codec heuristics", () => {
  assert.equal(
    isHdrVideoFormat({
      mime_type:
        "video/webm; codecs=" +
        String.fromCharCode(34) +
        "vp09.02.51.10" +
        String.fromCharCode(34),
      color_info: {transfer_characteristics: 1},
    }),
    false,
  );
  assert.equal(
    isHdrVideoFormat({
      mime_type:
        "video/mp4; codecs=" +
        String.fromCharCode(34) +
        "av01.0.13M.10" +
        String.fromCharCode(34),
      color_info: {transfer_characteristics: "SDR"},
    }),
    false,
  );
  for (const transfer of ["BT709", "BT2020_10"]) {
    assert.equal(
      isHdrVideoFormat({
        mime_type:
          "video/webm; codecs=" +
          String.fromCharCode(34) +
          "vp09.02.51.10" +
          String.fromCharCode(34),
        color_info: {transfer_characteristics: transfer},
      }),
      false,
    );
  }
  for (const transfer of ["HLG", "PQ"]) {
    assert.equal(
      isHdrVideoFormat({
        mime_type:
          "video/webm; codecs=" +
          String.fromCharCode(34) +
          "vp09.00.51.08" +
          String.fromCharCode(34),
        color_info: {transfer_characteristics: transfer},
      }),
      true,
    );
  }
});

test("HLS stripping preserves explicitly SDR ten-bit renditions", () => {
  const master = [
    "#EXTM3U",
    "#EXT-X-STREAM-INF:CODECS=" +
      String.fromCharCode(34) +
      "vp09.02.51.10,mp4a.40.2" +
      String.fromCharCode(34) +
      ",RESOLUTION=3840x2160,VIDEO-RANGE=SDR",
    "vp9-10bit-sdr.m3u8",
    "#EXT-X-STREAM-INF:CODECS=" +
      String.fromCharCode(34) +
      "av01.0.13M.10.0.110.09.16.09.00,mp4a.40.2" +
      String.fromCharCode(34) +
      ",RESOLUTION=3840x2160,VIDEO-RANGE=SDR",
    "av1-10bit-sdr.m3u8",
    "#EXT-X-STREAM-INF:CODECS=" +
      String.fromCharCode(34) +
      "vp09.02.51.10,mp4a.40.2" +
      String.fromCharCode(34) +
      ",RESOLUTION=3840x2160,VIDEO-RANGE=PQ",
    "vp9-hdr.m3u8",
  ].join("\n");
  const filtered = stripHdrVariantsFromHlsMaster(master);

  assert.match(filtered, /vp9-10bit-sdr\.m3u8/);
  assert.match(filtered, /av1-10bit-sdr\.m3u8/);
  assert.doesNotMatch(filtered, /vp9-hdr\.m3u8/);
});

test("the 2160p60 HDR variant and the 2160p SDR fallback pin separately", () => {
  const master = [
    "#EXTM3U",
    "#EXT-X-STREAM-INF:CODECS=" +
      String.fromCharCode(34) +
      "vp09.00.51.08,mp4a.40.2" +
      String.fromCharCode(34) +
      ",RESOLUTION=3840x2160,VIDEO-RANGE=SDR",
    "sdr-2160.m3u8",
    "#EXT-X-STREAM-INF:CODECS=" +
      String.fromCharCode(34) +
      "vp09.02.51.10,mp4a.40.2" +
      String.fromCharCode(34) +
      ",RESOLUTION=3840x2160,FRAME-RATE=60.000,VIDEO-RANGE=PQ",
    "hdr-2160-60.m3u8",
  ].join("\n");
  const hdr = pinHlsMasterToQuality(master, 2160, {codec: "vp9-hdr"});
  const sdr = pinHlsMasterToQuality(master, 2160, {codec: "vp9-sdr"});

  assert.equal(hdr.tier, 2160);
  assert.match(hdr.master, /hdr-2160-60\.m3u8/);
  assert.match(hdr.master, /FRAME-RATE=60\.000/);
  assert.match(hdr.master, /VIDEO-RANGE=PQ/);
  assert.equal(sdr.tier, 2160);
  assert.match(sdr.master, /sdr-2160\.m3u8/);
  assert.doesNotMatch(sdr.master, /hdr-2160-60/);
});

test("HLS selection reports the available decoder-compatible tiers", async () => {
  const master = [
    "#EXTM3U",
    "#EXT-X-STREAM-INF:CODECS=" +
      String.fromCharCode(34) +
      "vp09.00.40.08,mp4a.40.2" +
      String.fromCharCode(34) +
      ",RESOLUTION=2560x1440,VIDEO-RANGE=SDR",
    "sdr-1440.m3u8",
    "#EXT-X-STREAM-INF:CODECS=" +
      String.fromCharCode(34) +
      "vp09.02.51.10,mp4a.40.2" +
      String.fromCharCode(34) +
      ",RESOLUTION=3840x2160,VIDEO-RANGE=SDR",
    "sdr-2160-10bit.m3u8",
    "#EXT-X-STREAM-INF:CODECS=" +
      String.fromCharCode(34) +
      "vp09.02.51.10,mp4a.40.2" +
      String.fromCharCode(34) +
      ",RESOLUTION=3840x2160,VIDEO-RANGE=PQ",
    "hdr-2160.m3u8",
  ].join("\n");
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new globalThis.Response(master, {status: 200});

  try {
    const result = await selectRemoteYoutubeHlsVp9(
      "https://example.test/master.m3u8",
      2160,
      undefined,
      {allowHdr: true},
    );
    assert.deepEqual(result.availableTiers, [2160, 1440]);
    assert.equal(result.hdr?.tier, 2160);
    assert.equal(result.vp9?.tier, 2160);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("an orphaned stream tag cannot borrow the next variant URI", () => {
  const truncated = [
    "#EXTM3U",
    "#EXT-X-STREAM-INF:CODECS=" +
      String.fromCharCode(34) +
      "vp09.02.51.10,mp4a.40.2" +
      String.fromCharCode(34) +
      ",RESOLUTION=3840x2160,VIDEO-RANGE=PQ",
    "#EXT-X-STREAM-INF:CODECS=" +
      String.fromCharCode(34) +
      "vp09.00.51.08,mp4a.40.2" +
      String.fromCharCode(34) +
      ",RESOLUTION=3840x2160,VIDEO-RANGE=SDR",
    "sdr-2160.m3u8",
  ].join("\n");
  const hdr = pinHlsMasterToQuality(truncated, 2160, {codec: "vp9-hdr"});
  const sdr = pinHlsMasterToQuality(truncated, 2160, {codec: "vp9-sdr"});

  assert.equal(hdr.tier, undefined);
  assert.equal(hdr.variants, 0);
  assert.equal(sdr.tier, 2160);
  assert.match(sdr.master, /sdr-2160\.m3u8/);
  assert.doesNotMatch(sdr.master, /VIDEO-RANGE=PQ/);
});

test("an aborted HLS body read does not wait past caller cancellation", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, {signal}) => ({
    ok: true,
    text: () =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")), {
          once: true,
        });
      }),
  });
  const controller = new globalThis.AbortController();
  const request = pinRemoteHlsMaster(
    "https://example.test/master.m3u8",
    undefined,
    controller.signal,
  );

  try {
    setTimeout(() => controller.abort(), 5);
    assert.equal(await request, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("adaptive SDR startup begins at 720p and keeps one compatible VP9 ladder", async () => {
  const quote = value =>
    String.fromCharCode(34) + value + String.fromCharCode(34);
  const variant = (codec, size, uri, audio, range = "SDR") => [
    `#EXT-X-STREAM-INF:CODECS=${quote(`${codec},mp4a.40.2`)},RESOLUTION=${size},VIDEO-RANGE=${range},AUDIO=${quote(audio)}`,
    uri,
  ];
  const master = [
    "#EXTM3U",
    `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=${quote("audio-a")},NAME=${quote("A")},URI=${quote("audio-a.m3u8")}`,
    `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=${quote("audio-b")},NAME=${quote("B")},URI=${quote("audio-b.m3u8")}`,
    ...variant("vp09.00.51.08", "3840x2160", "vp9-2160-a.m3u8", "audio-a"),
    ...variant("vp09.00.51.08", "1920x1080", "vp9-1080-a.m3u8", "audio-a"),
    ...variant("vp09.00.51.08", "1280x720", "vp9-720-a.m3u8", "audio-a"),
    ...variant("vp09.00.51.08", "2560x1440", "vp9-1440-b.m3u8", "audio-b"),
    ...variant("vp09.00.51.08", "1280x720", "vp9-720-b.m3u8", "audio-b"),
    ...variant(
      "vp09.02.51.10",
      "3840x2160",
      "vp9-hdr-2160.m3u8",
      "audio-a",
      "PQ",
    ),
  ].join("\n");
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new globalThis.Response(master, {status: 200});

  try {
    const result = await selectRemoteYoutubeHlsVp9(
      "https://example.test/master.m3u8",
      2160,
      undefined,
      {allowHdr: true, adaptiveSdrStartup: true},
    );
    const adaptive = decodeURIComponent(result.vp9.uri.split(",").at(-1));
    const uris = adaptive
      .split(/\r?\n/)
      .filter(line => line && !line.startsWith("#"));

    assert.deepEqual(uris, [
      "https://example.test/vp9-720-a.m3u8",
      "https://example.test/vp9-2160-a.m3u8",
      "https://example.test/vp9-1080-a.m3u8",
    ]);
    assert.match(adaptive, new RegExp(ADAPTIVE_SDR_STARTUP_MARKER));
    assert.doesNotMatch(adaptive, /audio-b|vp9-hdr-2160|VIDEO-RANGE=PQ/);
    assert.equal(result.vp9.tier, 2160);
    assert.equal(result.vp9.initialTier, 720);
    assert.match(
      decodeURIComponent(result.hdr.uri.split(",").at(-1)),
      /vp9-hdr-2160/,
    );

    const fixed = await selectRemoteYoutubeHlsVp9(
      "https://example.test/master.m3u8",
      2160,
      undefined,
      {allowHdr: true},
    );
    assert.doesNotMatch(
      decodeURIComponent(fixed.vp9.uri.split(",").at(-1)),
      new RegExp(ADAPTIVE_SDR_STARTUP_MARKER),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("adaptive startup prefers 1080p when the master has no 720p variant", async () => {
  const quote = value =>
    String.fromCharCode(34) + value + String.fromCharCode(34);
  const master = [
    "#EXTM3U",
    `#EXT-X-STREAM-INF:CODECS=${quote("vp09.00.51.08,mp4a.40.2")},RESOLUTION=3840x2160,VIDEO-RANGE=SDR`,
    "2160.m3u8",
    `#EXT-X-STREAM-INF:CODECS=${quote("vp09.00.51.08,mp4a.40.2")},RESOLUTION=2560x1440,VIDEO-RANGE=SDR`,
    "1440.m3u8",
    `#EXT-X-STREAM-INF:CODECS=${quote("vp09.00.51.08,mp4a.40.2")},RESOLUTION=1920x1080,VIDEO-RANGE=SDR`,
    "1080.m3u8",
    `#EXT-X-STREAM-INF:CODECS=${quote("vp09.00.51.08,mp4a.40.2")},RESOLUTION=640x360,VIDEO-RANGE=SDR`,
    "360.m3u8",
  ].join("\n");
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new globalThis.Response(master, {status: 200});

  try {
    const result = await selectRemoteYoutubeHlsVp9(
      "https://example.test/master.m3u8",
      2160,
      undefined,
      {adaptiveSdrStartup: true},
    );
    const adaptive = decodeURIComponent(result.vp9.uri.split(",").at(-1));
    assert.equal(result.vp9.initialTier, 1080);
    assert.match(adaptive, /1080\.m3u8/);
    assert.match(adaptive, /360\.m3u8/);
    assert.ok(adaptive.indexOf("1080.m3u8") < adaptive.indexOf("1440.m3u8"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("same-resolution audio tracks stay fixed without the startup marker", async () => {
  const quote = value =>
    String.fromCharCode(34) + value + String.fromCharCode(34);
  const master = [
    "#EXTM3U",
    `#EXT-X-STREAM-INF:CODECS=${quote("vp09.00.51.08,mp4a.40.2")},RESOLUTION=3840x2160,VIDEO-RANGE=SDR,AUDIO=${quote("a")}`,
    "2160-a.m3u8",
    `#EXT-X-STREAM-INF:CODECS=${quote("vp09.00.51.08,mp4a.40.2")},RESOLUTION=3840x2160,VIDEO-RANGE=SDR,AUDIO=${quote("b")}`,
    "2160-b.m3u8",
  ].join("\n");
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new globalThis.Response(master, {status: 200});

  try {
    const result = await selectRemoteYoutubeHlsVp9(
      "https://example.test/master.m3u8",
      2160,
      undefined,
      {adaptiveSdrStartup: true},
    );
    assert.equal(result.vp9.initialTier, undefined);
    assert.equal(result.vp9.variants, 2);
    assert.doesNotMatch(
      decodeURIComponent(result.vp9.uri.split(",").at(-1)),
      new RegExp(ADAPTIVE_SDR_STARTUP_MARKER),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("low quality VP9 does not replace AVC and AVC gets the adaptive startup", async () => {
  const quote = value =>
    String.fromCharCode(34) + value + String.fromCharCode(34);
  const master = [
    "#EXTM3U",
    `#EXT-X-STREAM-INF:CODECS=${quote("vp09.00.40.08,mp4a.40.2")},RESOLUTION=1280x720,VIDEO-RANGE=SDR`,
    "vp9-720.m3u8",
    `#EXT-X-STREAM-INF:CODECS=${quote("vp09.00.30.08,mp4a.40.2")},RESOLUTION=640x360,VIDEO-RANGE=SDR`,
    "vp9-360.m3u8",
    `#EXT-X-STREAM-INF:CODECS=${quote("avc1.640028,mp4a.40.2")},RESOLUTION=1920x1080,VIDEO-RANGE=SDR`,
    "avc-1080.m3u8",
    `#EXT-X-STREAM-INF:CODECS=${quote("avc1.64001f,mp4a.40.2")},RESOLUTION=1280x720,VIDEO-RANGE=SDR`,
    "avc-720.m3u8",
  ].join("\n");
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new globalThis.Response(master, {status: 200});

  try {
    const result = await selectRemoteYoutubeHlsVp9(
      "https://example.test/master.m3u8",
      2160,
      undefined,
      {adaptiveSdrStartup: true},
    );
    assert.equal(result.vp9, undefined);
    assert.equal(result.avc1080.initialTier, 720);
    const adaptive = decodeURIComponent(result.avc1080.uri.split(",").at(-1));
    assert.match(adaptive, /avc-1080\.m3u8/);
    assert.match(adaptive, /avc-720\.m3u8/);
    assert.doesNotMatch(adaptive, /vp9-720|vp9-360/);
    assert.match(adaptive, new RegExp(ADAPTIVE_SDR_STARTUP_MARKER));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
