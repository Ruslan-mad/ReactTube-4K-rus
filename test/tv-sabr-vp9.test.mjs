import assert from "node:assert/strict";
import {Buffer} from "node:buffer";
import test from "node:test";

import {SabrSegmentSource} from "../node_modules/youtubei.js/dist/src/core/sabr/SabrSegmentSource.js";
import {PlaybackAttemptController} from "../src/utils/PlaybackAttempt.ts";
import {
  createResumeReader,
  sabrResume,
  sequenceAt,
} from "../src/utils/SabrResume.ts";
import {buildPlaybackLadder} from "../src/utils/PlaybackLadder.ts";
import {prepareSabrVp9Media, selectSabrVp9} from "../src/utils/TvSabrVp9.ts";
import {
  parseVp9WebmInit,
  remuxVp9Cluster,
  vp9Mp4Init,
} from "../src/utils/Vp9Webm.ts";

function element(id, ...payload) {
  const bytes = Buffer.concat(payload.map(part => Buffer.from(part)));
  assert.ok(bytes.length < 16383);
  return Buffer.concat([
    Buffer.from(id, "hex"),
    Buffer.from(
      bytes.length < 127
        ? [128 + bytes.length]
        : [64 + (bytes.length >>> 8), bytes.length & 255],
    ),
    bytes,
  ]);
}

function webmInit(cues = true) {
  const video = element("e0", element("b0", [15, 0]), element("ba", [8, 112]));
  const entry = element(
    "ae",
    element("d7", [1]),
    element("86", Buffer.from("V_VP9")),
    video,
  );
  return Buffer.concat([
    element("1a45dfa3"),
    Buffer.from("1853806701ffffffffffffff", "hex"),
    element("1549a966", element("2ad7b1", [15, 66, 64])),
    element("1654ae6b", entry),
    ...(cues
      ? [
          element(
            "1c53bb6b",
            ...(Array.isArray(cues) ? cues : [0, 80]).map(ms =>
              element(
                "bb",
                element("b3", [ms >>> 16, (ms >>> 8) & 255, ms & 255]),
              ),
            ),
          ),
        ]
      : []),
  ]);
}

function cluster(time = 0, flags = 128, lastFrameMs = 40) {
  return element(
    "1f43b675",
    element("e7", [time >>> 16, (time >>> 8) & 255, time & 255]),
    element("a3", [129, 0, 0, flags, 130, 73, 131, 66]),
    element("a3", [129, lastFrameMs >>> 8, lastFrameMs & 255, 0, 134, 2, 3]),
  );
}

const video = {
  width: 3840,
  height: 2160,
  has_video: true,
  mime_type: 'video/webm; codecs="vp9"',
  fps: 25,
  itag: 313,
  bitrate: 5200000,
};
const audio = {
  itag: 140,
  bitrate: 125000,
  mime_type: 'audio/mp4; codecs="mp4a.40.2"',
};
const track = {...video, videoRange: "SDR"};
const pick = (formats, tier = 2160, allowHdr = true) =>
  selectSabrVp9(formats, tier, allowHdr, {
    stage: "selection",
    result: "unavailable",
  });

test("VP9 selection preserves 2:1 4K and enforces the requested tier and transfer", () => {
  const wide = {...video, height: 1920};
  const hlg = {
    ...video,
    itag: 337,
    fps: 60,
    mime_type: 'video/webm; codecs="vp9.2"',
    color_info: {transfer_characteristics: "ARIB_STD_B67"},
  };
  const lower = {...video, width: 2560, height: 1440, itag: 271};
  assert.equal(pick([lower, wide]).format, wide);
  assert.equal(pick([lower, wide], 1440).format, lower);
  assert.equal(pick([hlg, wide], 2160, false).format, wide);
  assert.equal(
    pick([hlg, wide]).diagnostic.codec,
    "vp09.02.51.10.01.09.18.09.00",
  );
  assert.equal(pick([{...hlg, color_info: undefined}]), undefined);
  assert.equal(pick([{...video, drm_families: ["WIDEVINE"]}]), undefined);
  assert.equal(
    pick([{...video, mime_type: 'video/mp4; codecs="av01.0.12m.08"'}]),
    undefined,
  );
  assert.equal(pick([wide], 1080), undefined);
});

test("VP9 fragments preserve frames, absolute decode timestamps and exact sample durations", () => {
  const webm = parseVp9WebmInit(webmInit(), track);
  assert.deepEqual(webm.starts, [0, 80]);
  const result = remuxVp9Cluster(cluster(80), webm, 2, 25, 160);
  assert.equal(result.frameCount, 2);
  const bytes = Buffer.from(result.data);
  const tfdt = bytes.indexOf("tfdt");
  assert.equal(bytes.readBigUInt64BE(tfdt + 8), 80n);
  const trun = bytes.indexOf("trun");
  assert.equal(bytes.readUInt32BE(trun + 8), 2);
  assert.equal(bytes.readUInt32BE(trun + 12), bytes.indexOf("mdat") + 4);
  assert.equal(bytes.readUInt32BE(trun + 16), 40);
  assert.equal(bytes.readUInt32BE(trun + 28), 40);
  assert.deepEqual(
    [...bytes.subarray(bytes.indexOf("mdat") + 4)],
    [130, 73, 131, 66, 134, 2, 3],
  );
  const init = Buffer.from(vp9Mp4Init(track));
  assert.ok(
    init.includes("vp09") && init.includes("vpcC") && init.includes("mvex"),
  );
  assert.throws(() => remuxVp9Cluster(cluster(0, 0), webm, 1, 25));
  assert.throws(() => remuxVp9Cluster(cluster(0, 130), webm, 1, 25));
  assert.throws(() => remuxVp9Cluster(cluster().subarray(0, 12), webm, 1, 25));
  assert.throws(() => parseVp9WebmInit(webmInit(), {...track, width: 123}));
});

function fixture(cues = true) {
  const calls = [];
  const audioBytes = Buffer.from("unchanged audio");
  const source = {
    formats: [
      {
        itag: 313,
        is_video: true,
        key: "313:",
        duration_ms: 160,
        total_segments: 2,
      },
      {
        itag: 140,
        is_video: false,
        key: "140:",
        duration_ms: 160,
        total_segments: 1,
      },
    ],
    getInit: async key => (key === "313:" ? webmInit(cues) : audioBytes),
    getSegment: async (key, seq) => {
      calls.push([key, seq]);
      return key === "313:" ? cluster((seq - 1) * 80) : audioBytes;
    },
    seek: time => calls.push(["seek", time]),
  };
  const index = {"140:": {durations: [0.16]}};
  return {source, index, calls, audioBytes};
}

test("SABR remux preflights the first segment once, registers absolute HLS references and preserves AAC", async () => {
  for (const cues of [true, false]) {
    const {source, index, calls, audioBytes} = fixture(cues);
    const choice = pick([video]);
    const prepared = await prepareSabrVp9Media(choice, audio, source, index);
    assert.equal(choice.diagnostic.schedule, cues ? "cues" : "measured");
    assert.equal(choice.diagnostic.initContainer, "webm");
    const manifest = prepared.manifest("http://127.0.0.1:8080/sabr/test");
    assert.ok(
      manifest.masterUri.startsWith("data:application/vnd.apple.mpegurl,"),
    );
    assert.match(manifest.master, /RESOLUTION=3840x2160/);
    assert.match(manifest.master, /vp09\.00\.50\.08,mp4a\.40\.2/);
    for (const playlist of manifest.playlists)
      assert.ok(manifest.master.includes("/sabr/test/" + playlist.name));
    assert.match(manifest.playlists[0].content, /313%3A\/2\.m4s/);
    assert.match(manifest.playlists[0].content, /#EXTINF:0\.080000/);
    assert.ok(Buffer.from(await prepared.getInit("313:")).includes("vp09"));
    await prepared.getSegment("313:", 1);
    assert.deepEqual(calls, [["313:", 1]]);
    assert.equal(await prepared.getSegment("140:", 1), audioBytes);
    assert.equal(await prepared.getInit("140:"), audioBytes);
    await assert.rejects(prepared.getSegment("313:", 3));
    assert.doesNotMatch(
      JSON.stringify(choice.diagnostic),
      /http|127\.0|sabr\/test/,
    );
  }
});

test("SABR rejects mismatched audio duration, malformed init and incorrect first segment before publication", async () => {
  for (const field of ["audio", "init", "segment"]) {
    const {source, index} = fixture();
    if (field === "audio") index["140:"].durations = [4];
    if (field === "init") source.getInit = async () => new Uint8Array(2);
    if (field === "segment") source.getSegment = async () => cluster(0, 0);
    await assert.rejects(
      prepareSabrVp9Media(pick([video]), audio, source, index),
    );
  }
});

test("the resume position seeks into the SABR stream without replaying preceding video segments", async () => {
  const {source, index, calls} = fixture(false);
  source.formats[0].total_segments = 600;
  source.formats[0].duration_ms = 48000;
  index["140:"].durations = [48];
  const prepared = await prepareSabrVp9Media(
    pick([video]),
    audio,
    source,
    index,
  );
  const data = Buffer.from(await prepared.getSegment("313:", 501));
  assert.equal(data.readBigUInt64BE(data.indexOf("tfdt") + 8), 40000n);
  assert.deepEqual(calls, [
    ["313:", 1],
    ["seek", 38500],
    ["313:", 501],
  ]);
});

test("VP9 runtime failure advances to each preserved AVC reserve before progressive", () => {
  for (const sabr of [false, true]) {
    const ladder = buildPlaybackLadder(
      {
        vp9SdrHlsUrl: "4k",
        ...(sabr ? {sabrHlsUrl: "1080"} : {generatedHlsUrl: "1080"}),
        progressiveUrl: "progressive",
      },
      sabr ? "sabr" : "youtube-hls",
    );
    const attempts = new PlaybackAttemptController();
    assert.deepEqual(
      ladder.map(s => s.uri),
      ["4k", "1080", "progressive"],
    );
    assert.equal(attempts.fail("uhd", ladder.length).index, 1);
    assert.equal(attempts.fail("uhd", ladder.length).kind, "ignored");
    assert.equal(ladder[attempts.index].uri, "1080");
  }
});

test("SABR preflights the saved 10-minute position using separate VP9 Cues and AAC indexes", async () => {
  const {source, index, calls, audioBytes} = fixture();
  const starts = [0, 80, 599920, 600000, 600080];
  source.formats[0].duration_ms = 620000;
  source.formats[0].total_segments = starts.length;
  source.formats[1].duration_ms = 620000;
  source.formats[1].total_segments = 4;
  index["140:"].durations = [5, 594, 7, 14];
  source.getInit = async key =>
    key === "313:" ? webmInit(starts) : audioBytes;
  source.getSegment = async (key, sequence) => {
    calls.push([key, sequence]);
    return key === "313:" ? cluster(starts[sequence - 1]) : audioBytes;
  };
  const choice = pick([video]);
  const resume = sabrResume(600.035);
  choice.diagnostic.resume = resume;
  const prepared = await prepareSabrVp9Media(choice, audio, source, index);
  assert.equal(resume.initialMs, 599785);
  assert.equal(resume.videoSequence, 4);
  assert.equal(resume.videoStartMs, 600000);
  assert.equal(resume.audioSequence, 3);
  assert.equal(resume.audioStartMs, 599000);
  assert.ok(resume.preflightMs >= 0);
  assert.equal(choice.diagnostic.schedule, "cues");
  const [aac, picture] = await Promise.all([
    prepared.getSegment("140:", 3),
    prepared.getSegment("313:", 4),
  ]);
  assert.equal(aac, audioBytes);
  const bytes = Buffer.from(picture);
  assert.equal(bytes.readBigUInt64BE(bytes.indexOf("tfdt") + 8), 600000n);
  assert.deepEqual(calls, [
    ["313:", 4],
    ["140:", 3],
  ]);
  await Promise.all([
    prepared.getSegment("313:", 1),
    prepared.getSegment("140:", 1),
  ]);
  assert.deepEqual(calls.slice(2), [
    ["seek", 0],
    ["313:", 1],
    ["140:", 1],
  ]);
  await prepared.getSegment("313:", 4);
  assert.deepEqual(calls.slice(-2), [
    ["seek", 600001],
    ["313:", 4],
  ]);
});

test("shared SABR resume cursor waits for pending audio, deduplicates reads and seeks once per jump", async () => {
  const calls = [];
  let finish;
  const pending = new Promise(resolve => {
    finish = resolve;
  });
  const read = createResumeReader(
    {
      seek(ms) {
        calls.push(["seek", ms]);
      },
      async getSegment(key, seq) {
        calls.push([key, seq]);
        if (seq === 7) await pending;
        return Buffer.from(key);
      },
    },
    60000,
  );
  const requests = [
    read("audio", 7, 60000),
    read("audio", 7, 60000),
    read("video", 101, 501000),
    read("audio", 51, 500000),
  ];
  assert.deepEqual(calls, [["audio", 7]]);
  finish();
  const result = await Promise.all(requests);
  assert.equal(result[0], result[1]);
  assert.deepEqual(calls, [
    ["audio", 7],
    ["seek", 499500],
    ["video", 101],
    ["audio", 51],
  ]);
  assert.equal(sequenceAt([0, 4900, 11350], 4899), 1);
  assert.equal(sequenceAt([0, 4900, 11350], 4900), 2);
  assert.equal(sequenceAt([0, 4900, 11350], 11350), 3);
  for (const invalid of [undefined, 0, -1, NaN, Infinity])
    assert.equal(sabrResume(invalid), undefined);
});

// Exercise the actual youtubei.js iterator, eviction, and corrective seeks.
// Only the transport is synthetic. AAC and video don't share boundaries.
async function seekFixture({resumeSeconds = 0, avc = false, window = 3} = {}) {
  const videoKey = avc ? "137:" : "313:";
  const audioKey = "140:";
  const duration = 900000;
  const videoStarts = Array.from({length: 180}, (_, i) => i * 5000);
  const audioStarts = Array.from({length: 91}, (_, i) => i * 9900);
  const seeks = [],
    videoReads = [],
    audioReads = [];
  const resume = sabrResume(resumeSeconds);
  const stream = {
    position: resume?.initialMs ?? 0,
    formats: [
      {
        key: videoKey,
        itag: avc ? 137 : 313,
        is_video: true,
        total_segments: videoStarts.length,
        duration_ms: duration,
      },
      {
        key: audioKey,
        itag: 140,
        is_video: false,
        total_segments: audioStarts.length,
        duration_ms: duration,
      },
    ],
    seek(time) {
      this.position = time;
      seeks.push(time);
      for (const entry of this.formats) entry.furthest_end_ms = 0;
    },
    async *segments() {
      const firstVideo = sequenceAt(videoStarts, this.position);
      const firstAudio = sequenceAt(audioStarts, this.position);
      yield {
        format_key: videoKey,
        is_init: true,
        data: avc ? Buffer.from("init") : webmInit(videoStarts),
      };
      yield {format_key: audioKey, is_init: true, data: Buffer.from("aac")};
      let v = firstVideo,
        a = firstAudio;
      while (v <= videoStarts.length || a <= audioStarts.length) {
        const takeVideo =
          (videoStarts[v - 1] ?? Infinity) <= (audioStarts[a - 1] ?? Infinity);
        const n = takeVideo ? v++ : a++;
        const entry = this.formats[takeVideo ? 0 : 1];
        const starts = takeVideo ? videoStarts : audioStarts;
        entry.furthest_end_ms = starts[n] ?? duration;
        (takeVideo ? videoReads : audioReads).push(n);
        yield {
          format_key: entry.key,
          sequence_number: n,
          is_init: false,
          data:
            takeVideo && !avc
              ? cluster(starts[n - 1], 128, 4960)
              : Buffer.from([n]),
        };
      }
    },
  };
  const source = new SabrSegmentSource(stream, {window});
  assert.equal(typeof source.segmentStatus, "function");
  await source.open();
  const choice = pick([video]);
  choice.diagnostic.resume = resume;
  const vp9 = avc
    ? undefined
    : await prepareSabrVp9Media(choice, audio, source, {
        [audioKey]: {
          durations: audioStarts.map(
            (start, i) => ((audioStarts[i + 1] ?? duration) - start) / 1000,
          ),
        },
      });
  const reader = createResumeReader(source, resume?.initialMs ?? 0);
  const read = (key, starts, time) => {
    const seq = sequenceAt(starts, time);
    return vp9
      ? vp9.getSegment(key, seq)
      : reader(key, seq, starts[seq - 1], starts[seq] ?? duration);
  };
  const picture = ms => read(videoKey, videoStarts, ms);
  const sound = ms => read(audioKey, audioStarts, ms);
  const verify = async (ms, audioFirst = false) => {
    const [image, track] = audioFirst
      ? (await Promise.all([sound(ms), picture(ms)])).reverse()
      : await Promise.all([picture(ms), sound(ms)]);
    const expected = sequenceAt(videoStarts, ms);
    if (avc) assert.equal(image[0], expected);
    else {
      const bytes = Buffer.from(image);
      assert.equal(
        bytes.readBigUInt64BE(bytes.indexOf("tfdt") + 8),
        BigInt(videoStarts[expected - 1]),
      );
    }
    assert.equal(track[0], sequenceAt(audioStarts, ms));
  };
  return {
    source,
    stream,
    seeks,
    videoReads,
    audioReads,
    picture,
    sound,
    verify,
  };
}

test("fresh and resumed VP9 and AVC seek directly after changing direction, including audio-first jumps", async () => {
  for (const avc of [false, true])
    for (const resumeSeconds of [0, 5]) {
      const f = await seekFixture({avc, resumeSeconds, window: avc ? 12 : 3});
      await f.verify(resumeSeconds * 1000);
      assert.deepEqual(f.seeks, []);
      for (const [i, target] of [
        600000, 60000, 300000, 330000, 355000, 0,
      ].entries()) {
        const before = f.videoReads.length;
        await f.verify(target, i % 2 === 1);
        assert.deepEqual(f.videoReads.slice(before), [target / 5000 + 1]);
        assert.equal(f.seeks.length, i + 1);
      }
      await f.source.close();
    }
});

test("SABR seeks inside both tracks when audio starts later, and reuses a short reverse jump", async () => {
  const f = await seekFixture();
  await f.verify(0);
  await f.verify(604000, true);
  assert.deepEqual(f.seeks, [603901]);
  await f.verify(606000);
  await f.verify(611000);
  const count = f.videoReads.length;
  await f.verify(604000);
  assert.equal(f.videoReads.length, count);
  assert.equal(f.seeks.length, 1);
  await f.verify(616000);
  assert.equal(f.videoReads.length, count + 1);
  await f.verify(604000);
  assert.equal(f.seeks.length, 2);
  assert.equal(f.videoReads.at(-1), 121);
  await f.source.close();
});

test("rapid distant seeks share pending remux, prioritize the latest pair and never reset a busy iterator", async () => {
  const f = await seekFixture();
  await f.verify(0);
  const get = f.source.getSegment.bind(f.source);
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  f.source.getSegment = async (key, seq) => {
    if (key === "313:" && seq === 2) await gate;
    return get(key, seq);
  };
  const first = f.picture(5000);
  const repeated = f.picture(5000);
  const older = f.verify(600000);
  const latest = f.verify(300000, true);
  assert.deepEqual(f.seeks, []);
  release();
  const [a, b] = await Promise.all([first, repeated, older, latest]);
  assert.equal(a, b);
  assert.deepEqual(f.seeks, [300001, 600001]);
  assert.deepEqual(f.videoReads, [1, 2, 61, 121]);
  await f.source.close();
});

test("the Apple TV +600, -540, +240 route reaches 416.741 directly in the same VP9 session", async () => {
  const f = await seekFixture();
  for (const ms of [
    0, 18924, 28892, 42181, 72176, 90446, 690440, 702667, 162661, 176741,
  ]) {
    await f.verify(ms);
  }
  const last = f.videoReads.length;
  const previousSeeks = f.seeks.length;
  await f.verify(416741, true);
  assert.deepEqual(f.videoReads.slice(last), [84]);
  assert.equal(f.seeks.length, previousSeeks + 1);
  assert.ok(f.seeks.at(-1) >= 415800 && f.seeks.at(-1) < 420000);
  await f.source.close();
});
