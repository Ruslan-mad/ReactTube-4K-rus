import assert from "node:assert/strict";
import test from "node:test";

import {de} from "../src/localization/de.ts";
import {en} from "../src/localization/en.ts";
import {
  absolutizeHlsMaster,
  availableQualityTiers,
  fitsVideoQuality,
  fixedVideoHeight,
  fixedVideoHeightForOverride,
  isHdrVideoFormat,
  parseVideoQuality,
  pickQualityTier,
  pinRemoteHlsMaster,
  pinHlsMasterToQuality,
  selectedVideoQualityOption,
  selectRemoteYoutubeHlsVp9,
  shouldExcludeHdrHlsForTvSurface,
  shouldExcludeVideoFormatForShorts,
  stripHdrVariantsFromHlsMaster,
  streamQualityTier,
  videoQualityLabel,
  videoQualityOptions,
  videoQualityOptionsFor,
} from "../src/utils/VideoQuality.ts";
import {pickVlcFormats} from "../src/utils/VlcPlayback.ts";

const MASTER = [
  "#EXTM3U",
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Deutsch",URI="audio-de.m3u8"',
  '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="English",URI="subs-en.m3u8"',
  '#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,AUDIO="a"',
  "video-1080.m3u8",
  '#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1280x720,AUDIO="a"',
  "video-720.m3u8",
  '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=640x360,AUDIO="a"',
  "video-360.m3u8",
  '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=200000,RESOLUTION=640x360,URI="iframes.m3u8"',
].join("\n");

test("stored quality falls back to automatic", () => {
  assert.equal(parseVideoQuality({}), "auto");
  assert.equal(parseVideoQuality({videoQuality: "auto"}), "auto");
  assert.equal(parseVideoQuality({videoQuality: 1080}), 1080);
  // A tier that is no longer offered must not pin anything.
  assert.equal(parseVideoQuality({videoQuality: 999}), "auto");
  assert.equal(fixedVideoHeight({}), undefined);
  assert.equal(fixedVideoHeight({videoQuality: 720}), 720);
});

test("the per-video choice overrides app quality without changing app settings", () => {
  const settings = {videoQuality: 720};
  assert.equal(fixedVideoHeightForOverride(settings, null), 720);
  assert.equal(fixedVideoHeightForOverride(settings, 1080), 1080);
  assert.equal(fixedVideoHeightForOverride(settings, "auto"), undefined);
  assert.equal(fixedVideoHeightForOverride(settings, undefined), 720);
  assert.deepEqual(settings, {videoQuality: 720});
});

test("uses YouTube's quality tier instead of the raw height", () => {
  assert.equal(streamQualityTier(1920, 1080), 1080);
  // Portrait shorts and letterboxed films keep their YouTube label.
  assert.equal(streamQualityTier(1080, 1920), 1080);
  assert.equal(streamQualityTier(3840, 1608), 2160);
  assert.equal(streamQualityTier(undefined, 720), 720);
  assert.equal(streamQualityTier(undefined, undefined), 0);
});

test("picks the wanted tier, else the next lower, else the lowest", () => {
  assert.equal(pickQualityTier([360, 720, 1080], 1080), 1080);
  assert.equal(pickQualityTier([360, 720, 1080], 1440), 1080);
  assert.equal(pickQualityTier([360, 720, 1080], 480), 360);
  assert.equal(pickQualityTier([720, 1080], 480), 720);
  assert.equal(pickQualityTier([], 1080), undefined);
});

test("reduces an HLS master to one tier and keeps renditions", () => {
  const pinned = pinHlsMasterToQuality(MASTER, 1080);
  assert.equal(pinned.tier, 1080);
  assert.equal(pinned.variants, 1);
  assert.match(pinned.master, /video-1080\.m3u8/);
  assert.doesNotMatch(pinned.master, /video-720\.m3u8/);
  assert.doesNotMatch(pinned.master, /video-360\.m3u8/);
  assert.match(pinned.master, /audio-de\.m3u8/);
  assert.match(pinned.master, /subs-en\.m3u8/);
  assert.match(pinned.master, /iframes\.m3u8/);
});

test("pins to the next lower tier when the video lacks the wanted one", () => {
  const pinned = pinHlsMasterToQuality(MASTER, 480);
  assert.equal(pinned.tier, 360);
  assert.match(pinned.master, /video-360\.m3u8/);
  assert.doesNotMatch(pinned.master, /video-720\.m3u8/);
});

test("leaves a master without resolutions unchanged", () => {
  const master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\na.m3u8";
  const pinned = pinHlsMasterToQuality(master, 1080);
  // Every variant has tier 0, which is not a pickable tier.
  assert.equal(pinned.tier, undefined);
  assert.equal(pinned.master, master);
});

test("VP9 HLS selection requires an explicit SDR CODECS entry and removes other codecs", async () => {
  const master = [
    "#EXTM3U",
    '#EXT-X-STREAM-INF:CODECS="avc1.640028,mp4a.40.2",RESOLUTION=1920x1080',
    "avc-1080.m3u8",
    '#EXT-X-STREAM-INF:CODECS="av01.0.13M.08",RESOLUTION=3840x2160',
    "av1-2160.m3u8",
    '#EXT-X-STREAM-INF:CODECS="vp09.02.50.10",RESOLUTION=3840x2160',
    "vp9-hdr-2160.m3u8",
    '#EXT-X-STREAM-INF:CODECS="vp09.00.50.08",RESOLUTION=3840x2160',
    "vp9-sdr-2160.m3u8",
    '#EXT-X-STREAM-INF:CODECS="vp09.00.40.08",RESOLUTION=2560x1440',
    "vp9-sdr-1440.m3u8",
  ].join("\n");
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new globalThis.Response(master, {status: 200});
  try {
    const result = await selectRemoteYoutubeHlsVp9(
      "https://example.test/master.m3u8",
      2160,
    );
    assert.equal(result.status, "selected");
    assert.equal(result.vp9?.tier, 2160);
    assert.match(
      result.vp9?.master ?? result.vp9?.uri ?? "",
      /(?:vp9-sdr-2160|example\.test)/,
    );
    const vp9Text = decodeURIComponent(result.vp9.uri.split(",").at(-1));
    assert.match(vp9Text, /vp9-sdr-2160\.m3u8/);
    assert.doesNotMatch(vp9Text, /avc-1080|av1-2160|vp9-hdr-2160|vp9-sdr-1440/);
    assert.equal(result.avc1080?.tier, 1080);
    const avcText = decodeURIComponent(result.avc1080.uri.split(",").at(-1));
    assert.match(avcText, /avc-1080\.m3u8/);
    assert.doesNotMatch(avcText, /vp09|av01/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("fixed 1440 does not choose 2160 and unlabelled or direct playlists are not inferred as VP9", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new globalThis.Response(
        [
          "#EXTM3U",
          '#EXT-X-STREAM-INF:CODECS="vp09.00.50.08",RESOLUTION=3840x2160',
          "vp9-2160.m3u8",
        ].join("\n"),
        {status: 200},
      );
    const tooHigh = await selectRemoteYoutubeHlsVp9(
      "https://example.test/master.m3u8",
      1440,
    );
    assert.equal(tooHigh.status, "vp9_not_found");
    assert.equal(tooHigh.vp9, undefined);

    globalThis.fetch = async () =>
      new globalThis.Response(
        [
          "#EXTM3U",
          "#EXT-X-STREAM-INF:RESOLUTION=3840x2160",
          "unlabelled-2160.m3u8",
        ].join("\n"),
        {status: 200},
      );
    const unlabelled = await selectRemoteYoutubeHlsVp9(
      "https://example.test/master.m3u8",
      2160,
    );
    assert.equal(unlabelled.status, "vp9_not_found");

    globalThis.fetch = async () =>
      new globalThis.Response("#EXTM3U\n#EXTINF:4,\nsegment.m4s", {
        status: 200,
      });
    const direct = await selectRemoteYoutubeHlsVp9(
      "https://example.test/direct.m3u8",
      2160,
    );
    assert.equal(direct.status, "vp9_not_found");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HDR selection needs ten-bit VP9 profile 2 and a compatible range tag", async () => {
  const master = [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="234",NAME="English",URI="audio.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=20000000,RESOLUTION=3840x2160,CODECS="vp09.00.51.08,mp4a.40.2",VIDEO-RANGE=SDR',
    "sdr-2160.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=21000000,RESOLUTION=3840x2160,FRAME-RATE=60.000,CODECS="vp09.02.51.10.01.09.16.09.00,mp4a.40.2",VIDEO-RANGE=PQ,AUDIO="234"',
    "hdr-pq-2160.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=19000000,RESOLUTION=3840x2160,CODECS="vp09.02.51.12.01.09.16.09.00,mp4a.40.2",VIDEO-RANGE=PQ',
    "hdr-wrong-depth-2160.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=15000000,RESOLUTION=2560x1440,CODECS="vp09.02.51.10.01.09.18.09.00,mp4a.40.2",VIDEO-RANGE=HLG',
    "hdr-hlg-1440.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",VIDEO-RANGE=SDR',
    "avc-1080.m3u8",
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
    assert.equal(result.status, "selected");
    assert.equal(result.hdr?.tier, 2160);
    assert.equal(result.hdr?.videoRange, "PQ");
    assert.deepEqual(result.hdr?.codecs, [
      "vp09.02.51.10.01.09.16.09.00",
      "mp4a.40.2",
    ]);
    assert.equal(result.hdrRetry?.tier, 2160);
    assert.equal(result.hdrRetry?.videoRange, "PQ");
    assert.equal(result.hdrRetry?.codecs, undefined);
    const hdrText = decodeURIComponent(result.hdr.uri.split(",").at(-1));
    const retryText = decodeURIComponent(result.hdrRetry.uri.split(",").at(-1));
    const originalTag = hdrText
      .split(/\r?\n/)
      .find(line => line.startsWith("#EXT-X-STREAM-INF:"));
    const retryTag = retryText
      .split(/\r?\n/)
      .find(line => line.startsWith("#EXT-X-STREAM-INF:"));
    assert.equal(retryTag, originalTag.replace(/,CODECS="[^"]+"/, ""));
    assert.match(retryText, /AUDIO="234"/);
    assert.match(retryText, /VIDEO-RANGE=PQ/);
    assert.match(retryText, /RESOLUTION=3840x2160/);
    assert.doesNotMatch(retryText, /CODECS=/);
    assert.deepEqual(
      retryText.split(/\r?\n/).filter(line => line.startsWith("#EXT-X-MEDIA:")),
      hdrText.split(/\r?\n/).filter(line => line.startsWith("#EXT-X-MEDIA:")),
    );
    assert.deepEqual(
      retryText
        .split(/\r?\n/)
        .filter(line => line.trim() && !line.startsWith("#")),
      hdrText
        .split(/\r?\n/)
        .filter(line => line.trim() && !line.startsWith("#")),
    );
    assert.equal(result.vp9?.tier, 2160);
    assert.equal(result.vp9?.videoRange, "SDR");
    assert.equal(result.avc1080?.tier, 1080);
    assert.match(hdrText, /hdr-pq-2160/);
    assert.doesNotMatch(hdrText, /hdr-wrong-depth|sdr-2160|hdr-hlg-1440/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HDR below the best SDR tier does not reduce the 4K SDR choice", async () => {
  const cases = [
    {
      hdrHeight: 1080,
      hdrSize: "1920x1080",
      hdrLine:
        '#EXT-X-STREAM-INF:CODECS="vp09.02.51.10.01.09.16.09.00,mp4a.40.2",RESOLUTION=1920x1080,VIDEO-RANGE=PQ',
    },
    {
      hdrHeight: 1440,
      hdrSize: "2560x1440",
      hdrLine:
        '#EXT-X-STREAM-INF:CODECS="vp09.02.51.10.01.09.18.09.00,mp4a.40.2",RESOLUTION=2560x1440,VIDEO-RANGE=HLG',
    },
  ];
  const originalFetch = globalThis.fetch;
  try {
    for (const candidate of cases) {
      const master = [
        "#EXTM3U",
        '#EXT-X-STREAM-INF:CODECS="vp09.00.51.08,mp4a.40.2",RESOLUTION=3840x2160,VIDEO-RANGE=SDR',
        "sdr-2160.m3u8",
        candidate.hdrLine,
        `hdr-${candidate.hdrHeight}.m3u8`,
      ].join("\n");
      globalThis.fetch = async () =>
        new globalThis.Response(master, {status: 200});
      const result = await selectRemoteYoutubeHlsVp9(
        "https://example.test/master.m3u8",
        2160,
        undefined,
        {allowHdr: true},
      );
      assert.equal(result.vp9?.tier, 2160);
      assert.equal(result.hdr, undefined);
      assert.equal(result.hdr?.height, undefined);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("the 1440 tier can select matched HDR and SDR fallbacks", async () => {
  const master = [
    "#EXTM3U",
    '#EXT-X-STREAM-INF:CODECS="vp09.00.40.08,mp4a.40.2",RESOLUTION=2560x1440,VIDEO-RANGE=SDR',
    "sdr-1440.m3u8",
    '#EXT-X-STREAM-INF:CODECS="vp09.02.51.10.01.09.18.09.00,mp4a.40.2",RESOLUTION=2560x1440,VIDEO-RANGE=HLG',
    "hdr-1440.m3u8",
  ].join("\n");
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new globalThis.Response(master, {status: 200});
  try {
    const result = await selectRemoteYoutubeHlsVp9(
      "https://example.test/master.m3u8",
      1440,
      undefined,
      {allowHdr: true},
    );
    assert.equal(result.hdr?.tier, 1440);
    assert.equal(result.hdr?.videoRange, "HLG");
    assert.equal(result.hdrRetry, undefined);
    assert.equal(result.vp9?.tier, 1440);
    assert.equal(result.vp9?.videoRange, "SDR");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Shorts HLS filtering removes HDR while preserving SDR and AVC variants", async () => {
  const master = [
    "#EXTM3U",
    '#EXT-X-STREAM-INF:CODECS="vp09.00.51.08,mp4a.40.2",RESOLUTION=3840x2160,VIDEO-RANGE=SDR',
    "sdr-2160.m3u8",
    '#EXT-X-STREAM-INF:CODECS="vp09.02.51.10.01.09.16.09.00,mp4a.40.2",RESOLUTION=3840x2160,VIDEO-RANGE=PQ',
    "hdr-pq-2160.m3u8",
    '#EXT-X-STREAM-INF:CODECS="av01.0.13M.10.0.110.09.16.09.00,mp4a.40.2",RESOLUTION=3840x2160,VIDEO-RANGE=HLG',
    "hdr-av1-2160.m3u8",
    '#EXT-X-STREAM-INF:CODECS="avc1.640028,mp4a.40.2",RESOLUTION=1920x1080,VIDEO-RANGE=SDR',
    "avc-1080.m3u8",
  ].join("\n");
  const filtered = stripHdrVariantsFromHlsMaster(master);
  assert.match(filtered, /sdr-2160\.m3u8/);
  assert.match(filtered, /avc-1080\.m3u8/);
  assert.doesNotMatch(filtered, /hdr-pq-2160|hdr-av1-2160/);
  assert.equal(
    isHdrVideoFormat({mime_type: 'video/webm; codecs="vp9.2"'}),
    true,
  );
  assert.equal(
    isHdrVideoFormat({
      mime_type: 'video/webm; codecs="vp9"',
      color_info: {transfer_characteristics: "SMPTEST2084"},
    }),
    true,
  );
  assert.equal(
    shouldExcludeHdrHlsForTvSurface({isTv: true, allowHdrVp9: false}),
    true,
  );
  assert.equal(
    shouldExcludeHdrHlsForTvSurface({isTv: true, allowHdrVp9: true}),
    false,
  );
  assert.equal(
    shouldExcludeHdrHlsForTvSurface({isTv: false, allowHdrVp9: false}),
    false,
  );
});

test("Shorts cap portrait video at its YouTube tier and leave audio renditions", () => {
  const master = [
    "#EXTM3U",
    '#EXT-X-STREAM-INF:CODECS="avc1.640028,mp4a.40.2",RESOLUTION=1080x1920,VIDEO-RANGE=SDR',
    "portrait-1080.m3u8",
    '#EXT-X-STREAM-INF:CODECS="avc1.640033,mp4a.40.2",RESOLUTION=1440x2560,VIDEO-RANGE=SDR',
    "portrait-1440.m3u8",
  ].join("\n");
  const pinned = pinHlsMasterToQuality(master, 1080, {
    excludeHdrVariants: true,
    maxQualityTier: 1080,
  });
  assert.equal(pinned.tier, 1080);
  assert.equal(pinned.variants, 1);
  assert.match(pinned.master, /portrait-1080\.m3u8/);
  assert.doesNotMatch(pinned.master, /portrait-1440\.m3u8/);
  assert.equal(
    shouldExcludeVideoFormatForShorts(
      {
        has_video: true,
        width: 1080,
        height: 1920,
        mime_type: 'video/mp4; codecs="avc1.640028"',
      },
      1080,
    ),
    false,
  );
  assert.equal(
    shouldExcludeVideoFormatForShorts({has_video: false}, 1080),
    false,
  );
  assert.equal(
    shouldExcludeVideoFormatForShorts(
      {has_video: true, width: 3840, height: 2160},
      1080,
    ),
    true,
  );
});

test("a Shorts HLS master with only variants above 1080 cannot pass unfiltered", () => {
  const master = [
    "#EXTM3U",
    '#EXT-X-STREAM-INF:CODECS="avc1.640033,mp4a.40.2",RESOLUTION=2560x1440,VIDEO-RANGE=SDR',
    "sdr-1440.m3u8",
  ].join("\n");
  const pinned = pinHlsMasterToQuality(master, 1080, {
    excludeHdrVariants: true,
    maxQualityTier: 1080,
  });
  assert.equal(pinned.variants, 0);
});

test("HDR filtering fails closed when the master has no safe renditions", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new globalThis.Response(
      [
        "#EXTM3U",
        '#EXT-X-STREAM-INF:CODECS="vp09.02.51.10.01.09.16.09.00,mp4a.40.2",RESOLUTION=3840x2160,VIDEO-RANGE=PQ',
        "hdr-2160.m3u8",
      ].join("\n"),
      {status: 200},
    );
  try {
    const result = await pinRemoteHlsMaster(
      "https://example.test/master.m3u8",
      undefined,
      undefined,
      {excludeHdrVariants: true},
    );
    assert.equal(result, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("makes relative URIs absolute for a data: master", () => {
  const master = [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=AUDIO,URI="audio.m3u8"',
    "#EXT-X-STREAM-INF:RESOLUTION=1920x1080",
    "sub/video.m3u8",
    "#EXT-X-STREAM-INF:RESOLUTION=1280x720",
    "https://cdn.example/other.m3u8",
  ].join("\n");
  const result = absolutizeHlsMaster(
    master,
    "https://manifest.example/api/master.m3u8?x=1",
  );
  assert.match(result, /URI="https:\/\/manifest\.example\/api\/audio\.m3u8"/);
  assert.match(result, /^https:\/\/manifest\.example\/api\/sub\/video\.m3u8$/m);
  assert.match(result, /^https:\/\/cdn\.example\/other\.m3u8$/m);
});

test("caps single-format sources at the pinned tier", () => {
  assert.equal(fitsVideoQuality({width: 1920, height: 1080}, undefined), true);
  assert.equal(fitsVideoQuality({width: 1920, height: 1080}, 1080), true);
  assert.equal(fitsVideoQuality({width: 3840, height: 2160}, 1080), false);
  assert.equal(fitsVideoQuality({width: 1080, height: 1920}, 1080), true);

  const formats = [
    {
      itag: 1,
      mime_type: 'video/mp4; codecs="avc1.640028"',
      has_video: true,
      has_audio: false,
      width: 1920,
      height: 1080,
      url: "https://v/1080",
    },
    {
      itag: 2,
      mime_type: 'video/mp4; codecs="avc1.4d401f"',
      has_video: true,
      has_audio: false,
      width: 1280,
      height: 720,
      url: "https://v/720",
    },
  ];
  assert.equal(pickVlcFormats(formats)?.video.itag, 1);
  assert.equal(pickVlcFormats(formats, {fixedQuality: 720})?.video.itag, 2);
});

test("every quality option has a label in both locales", () => {
  for (const quality of videoQualityOptions) {
    const {key} = videoQualityLabel(quality);
    assert.ok(en[key], key);
    assert.ok(de[key], key);
  }
  assert.deepEqual(videoQualityLabel("auto", {short: true}), {
    key: "settings.videoQuality.autoShort",
  });
  assert.ok(en["settings.videoQuality.autoShort"]);
  assert.ok(de["settings.videoQuality.autoShort"]);
  assert.deepEqual(videoQualityLabel(2160), {
    key: "settings.videoQuality.uhd",
    values: {height: 2160},
  });
  assert.ok(en["settings.videoQuality.hint"]);
  assert.ok(de["settings.videoQuality.hint"]);
});

test("collects the tiers a video offers from its formats", () => {
  const tiers = availableQualityTiers([
    {has_video: true, width: 1920, height: 1080},
    {has_video: true, width: 1920, height: 1080},
    {has_video: true, width: 1280, height: 720},
    {has_video: true, width: 256, height: 144},
    {has_video: false, width: 0, height: 0},
    {has_video: true},
  ]);
  assert.deepEqual(tiers, [1080, 720, 144]);
});

test("the player menu offers only the tiers the video has", () => {
  assert.deepEqual(videoQualityOptionsFor([1080, 720, 144]), [
    "auto",
    1080,
    720,
  ]);
  // Unknown tiers, or none that is a menu option: the full list stays.
  assert.deepEqual(videoQualityOptionsFor(undefined), videoQualityOptions);
  assert.deepEqual(videoQualityOptionsFor([]), videoQualityOptions);
  assert.deepEqual(videoQualityOptionsFor([4320, 144]), videoQualityOptions);
});

test("marks the tier that plays when the saved one is missing", () => {
  const options = videoQualityOptionsFor([1080, 720, 360]);
  assert.equal(selectedVideoQualityOption(2160, options), 1080);
  assert.equal(selectedVideoQualityOption(480, options), 360);
  assert.equal(selectedVideoQualityOption(720, options), 720);
  assert.equal(selectedVideoQualityOption("auto", options), "auto");
  assert.equal(selectedVideoQualityOption(2160, videoQualityOptions), 2160);
});
