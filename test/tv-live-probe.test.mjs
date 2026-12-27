import assert from "node:assert/strict";
import {Buffer} from "node:buffer";
import test from "node:test";
import "youtubei.js";

import TvInfo from "../node_modules/youtubei.js/dist/src/parser/yttv/VideoInfo.js";
import {
  resolveTvLivePlayback,
  TvLiveUnavailableError,
} from "../src/utils/TvLivePlayback.ts";
import {probeLiveSegments} from "../src/utils/TvLiveProbe.ts";

const {
  AbortController,
  Response,
  ReadableStream,
  structuredClone,
  setImmediate,
} = globalThis;
const id = "testLive001";
const host = "https://example.googlevideo.com";
const address = n => host + "/videoplayback?itag=" + n + "&signature=private";
const video = {
  itag: 134,
  mimeType: 'video/mp4; codecs="avc1.4d401e"',
  qualityLabel: "360p",
  width: 640,
  height: 360,
  bitrate: 340000,
  url: address(134),
  targetDurationSec: 2,
  maxDvrDurationSec: 120,
};
const audio = {
  itag: 140,
  mimeType: 'audio/mp4; codecs="mp4a.40.2"',
  audioQuality: "AUDIO_QUALITY_MEDIUM",
  bitrate: 128000,
  url: address(140),
  targetDurationSec: 2,
};
function info({status = "OK", details, formats = [video, audio], extra} = {}) {
  const player = {
    videoDetails: {
      videoId: id,
      title: "Live",
      isLive: true,
      isLiveContent: true,
      thumbnail: {thumbnails: []},
      ...details,
    },
    playabilityStatus: {status},
    streamingData: {
      expiresInSeconds: "21600",
      adaptiveFormats: formats,
      ...extra,
    },
  };
  return new TvInfo([{data: player}], {session: {}}, "");
}
function box(name, ...payload) {
  const data = Buffer.concat(payload);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length + 8);
  header.write(name, 4);
  return Buffer.concat([header, data]);
}
const mdhd = Buffer.alloc(24);
mdhd.writeUInt32BE(90000, 12);
const init = Buffer.concat([
  box("ftyp"),
  box("moov", box("trak", box("mdia", box("mdhd", mdhd)))),
]);
const media = Buffer.concat([
  box("styp"),
  box("moof", box("traf", box("tfdt"), box("trun"))),
  box("mdat", Buffer.from("sensitive")),
]);
const signal = () => new AbortController().signal;
const candidate = options => ({source: "tv", info: info(options)});
const capture = events => probes => events.push(structuredClone(probes));
test("active live with no MPD probes one clear direct AVC/AAC pair and strips identifiers", async t => {
  const events = [];
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push([url, options.credentials, options.method]);
    return new Response(url.endsWith("sq=0") ? init : media, {
      status: 206,
      headers: {"X-Head-Seqnum": "503"},
    });
  });
  const input = info();
  let probe;
  await assert.rejects(
    resolveTvLivePlayback(
      id,
      signal(),
      Promise.resolve(input),
      async () => undefined,
      undefined,
      async (_status, candidates) => {
        probe = probeLiveSegments(candidates, id, signal(), capture(events));
      },
    ),
    TvLiveUnavailableError,
  );
  await probe;
  assert.equal(calls.length, 6);
  assert.deepEqual(
    calls.slice(0, 2).map(item => item[2]),
    ["HEAD", "HEAD"],
  );
  assert.ok(
    calls.every(
      ([url, credentials, method]) =>
        credentials === "omit" &&
        (method === "HEAD" || /sq=(0|501)$/.test(url)),
    ),
  );
  assert.equal(events[0][0].result, "pending");
  const [result] = events.at(-1);
  assert.equal(result.result, "complete");
  assert.equal(result.hasDash, false);
  assert.equal(result.video.itag, 134);
  assert.equal(result.audio.itag, 140);
  for (const track of [result.audio, result.video]) {
    assert.equal(track.init.kind, "init");
    assert.equal(track.init.timescale, 90000);
    assert.deepEqual(track.init.boxes, ["ftyp", "moov"]);
    assert.equal(track.headSeq, 503);
    assert.equal(track.mediaSeq, 501);
    assert.equal(track.media.kind, "media");
    assert.equal(track.media.hasTfdt, true);
    assert.equal(track.media.hasTrun, true);
    assert.equal(track.media.status, 206);
  }
  assert.doesNotMatch(
    JSON.stringify(events),
    /sensitive|signature|private|googlevideo|testLive/,
  );
});

test("probes skip denied, unrelated, inactive, already playable and protected streams", async t => {
  const events = [];
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("unexpected request");
  });
  const inputs = [
    {status: "LOGIN_REQUIRED"},
    {details: {isLive: false}},
    {details: {isUpcoming: true}},
    {details: {isPostLiveDvr: true}},
    {details: {videoId: "another"}},
    {extra: {hlsManifestUrl: host + "/live.m3u8"}},
  ];
  await probeLiveSegments(inputs.map(candidate), id, signal(), capture(events));
  assert.equal(events.length, 0);
  await probeLiveSegments(
    [
      candidate({
        formats: [
          {...video, drmFamilies: ["protected"]},
          {...audio, url: "https://other.invalid/private"},
        ],
      }),
    ],
    id,
    signal(),
    capture(events),
  );
  assert.equal(events.at(-1)[0].protectedCount, 1);
  assert.equal(fetch.mock.callCount(), 0);
});

test("MPD classification does not fetch links from XML or repeat a denied segment", async t => {
  const events = [];
  const fetch = t.mock.method(globalThis, "fetch", async url =>
    url.endsWith("mpd")
      ? new Response(
          '<MPD type="dynamic"><BaseURL>https://untrusted.invalid</BaseURL><SegmentTemplate><SegmentTimeline/></SegmentTemplate><Representation codecs="mp4a.40.2"/><Representation codecs="avc1.4d401e"/></MPD>',
        )
      : new Response("private", {status: 403}),
  );
  const request = candidate({extra: {dashManifestUrl: host + "/manifest.mpd"}});
  await probeLiveSegments([request, request], id, signal(), capture(events));
  const [result] = events.at(-1);
  assert.equal(fetch.mock.callCount(), 3);
  assert.equal(result.mpd.type, "dynamic");
  assert.equal(result.mpd.timeline, true);
  assert.equal(result.mpd.template, true);
  assert.equal(result.mpd.avc, true);
  assert.equal(result.mpd.aac, true);
  assert.equal(result.video.headStatus, 403);
  assert.equal(result.audio.headStatus, 403);
  assert.equal(result.video.media, undefined);
});

test("the diagnostic deadline bounds stalled reads and does not leak failure messages", async t => {
  t.mock.timers.enable({apis: ["setTimeout"]});
  t.mock.method(
    globalThis,
    "fetch",
    (_url, {signal}) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(new Error("private"))),
      ),
  );
  const events = [];
  const probe = probeLiveSegments([candidate()], id, signal(), capture(events));
  t.mock.timers.tick(11000);
  await probe;
  assert.equal(events.at(-1)[0].result, "timeout");
  assert.doesNotMatch(JSON.stringify(events), /private/);
});

test("the system player gets a local live source for the best allowed AVC pair and no VOD requests", async t => {
  const events = [];
  const calls = [];
  const controller = new AbortController();
  const formats = [
    video,
    audio,
    {...video, itag: 299, height: 1080, width: 1920, url: address(299)},
    {...video, itag: 313, height: 2160, width: 3840, url: address(313)},
  ];
  const direct = info({formats});
  const localUri = "http://127.0.0.1:1234/live/master.m3u8";
  let stopped = 0;
  let received;
  t.mock.method(globalThis, "fetch", async (url, request) => {
    calls.push([request.method, url]);
    const v = url.includes("itag=299");
    assert.ok(v || url.includes("itag=140"));
    if (request.method === "HEAD")
      return new Response(null, {
        headers: {"X-Head-Seqnum": v ? "504" : "503"},
      });
    if (!url.endsWith("sq=501")) throw new Error("Not a live-edge request");
    return new Response(Buffer.concat([init, media]), {status: 200});
  });
  const result = await resolveTvLivePlayback(
    id,
    controller.signal,
    Promise.resolve(direct),
    async () => undefined,
    output => events.push(structuredClone(output)),
    async (status, candidates) => {
      return probeLiveSegments(
        candidates,
        id,
        controller.signal,
        p => {
          status.probes = p;
        },
        {},
        {
          maxHeight: 1080,
          startHls: async options => {
            received = options;
            assert.equal(options.video.height, 1080);
            assert.equal(options.audio.codec, "mp4a.40.2");
            assert.equal(options.video.headSeq, 504);
            assert.equal(options.audio.headSeq, 503);
            assert.ok((await options.video.getSegment(501)).length > 0);
            assert.ok((await options.audio.getSegment(501)).length > 0);
            options.onStage("ready");
            return {
              masterUri: localUri,
              stop: async () => {
                stopped++;
              },
            };
          },
        },
      );
    },
  );
  assert.equal(result.uri, localUri);
  assert.equal(result.live, "tv");
  assert.equal(calls.length, 4);
  const event = events.at(-1);
  assert.equal(event.localHls, true);
  assert.equal(event.selected, true);
  assert.equal(event.hasHls, false);
  assert.equal(event.probes[0].video.media.kind, "combined");
  assert.equal(event.probes[0].hlsStage, "ready");
  assert.equal(event.probes[0].video.media.streamed, true);
  assert.doesNotMatch(JSON.stringify(event), /127\.0|googlevideo|private/);
  controller.abort();
  assert.equal(received.signal.aborted, true);
  assert.equal(stopped, 1);
});

test("HEAD uses the library sequence template only if the plain URL has no head", async t => {
  const calls = [];
  const events = [];
  t.mock.method(globalThis, "fetch", async (url, request) => {
    calls.push(url);
    if (request.method === "HEAD") {
      return new Response(null, {
        status: 200,
        headers: url.endsWith("rn=0&sq=0") ? {"X-Head-Seqnum": "800"} : {},
      });
    }
    return new Response(url.endsWith("sq=0") ? init : media);
  });
  await probeLiveSegments([candidate()], id, signal(), capture(events));
  assert.equal(calls.length, 8);
  assert.equal(calls.filter(url => url.endsWith("rn=0&sq=0")).length, 2);
  assert.equal(events.at(-1)[0].audio.mediaSeq, 798);
  assert.equal(events.at(-1)[0].video.zeroStatus, 200);
});

test("media timeout preserves completed headers and bytes without leaking data", async t => {
  t.mock.timers.enable({apis: ["setTimeout"]});
  const events = [];
  t.mock.method(globalThis, "fetch", async (_url, request) => {
    if (request.method === "HEAD")
      return new Response(null, {headers: {"X-Head-Seqnum": "405"}});
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([0, 0, 1]));
          request.signal.addEventListener("abort", () => controller.close());
        },
      }),
    );
  });
  const pendingProbe = probeLiveSegments(
    [candidate()],
    id,
    signal(),
    capture(events),
  );
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(4000);
  await pendingProbe;
  const track = events.at(-1)[0].video;
  assert.equal(track.headStatus, 200);
  assert.equal(track.mediaSeq, 403);
  assert.equal(track.media.status, 200);
  assert.equal(track.media.bytes, 3);
  assert.equal(track.media.timeout, true);
});

test("TV SABR diagnostics use a single standard request only when direct media is missing", async () => {
  const events = [];
  const entry = candidate({
    formats: [
      {...video, url: undefined},
      {...audio, url: undefined},
    ],
    extra: {serverAbrStreamingUrl: host + "/sabr"},
  });
  const tv = {
    ...entry.info,
    basic_info: entry.info.basic_info,
    streaming_data: entry.info.streaming_data,
    playability_status: entry.info.playability_status,
    player_config: {
      media_common_config: {
        media_ustreamer_request_config: {
          video_playback_ustreamer_config: "configuration",
        },
      },
    },
  };
  let calls = 0;
  class Stream {
    protection_status = "ok";
    constructor(options) {
      assert.equal(options.client_name, "TV");
      assert.equal(options.video_id, id);
    }
    async requestNext() {
      calls++;
      return {
        streamed: true,
        formats: [{}, {}],
        segments: [{is_init: true}, {is_init: false, sequence_number: 505}],
      };
    }
  }
  await probeLiveSegments(
    [{source: "tv", info: tv}],
    id,
    signal(),
    capture(events),
    {},
    {sabr: Stream, tvVersion: "test"},
  );
  const result = events.at(-1)[0].sabr;
  assert.equal(calls, 1);
  assert.equal(result.firstSeq, 505);
  assert.equal(result.initCount, 1);
  assert.equal(result.mediaCount, 1);
  assert.equal(result.protection, "ok");
  assert.doesNotMatch(
    JSON.stringify(events),
    /configuration|googlevideo|testLive/,
  );
});

test("cached DVR HEAD cannot freeze the window, and rewind requests cannot move it backwards", async t => {
  let now = 0;
  let live;
  const reports = [];
  const calls = [];
  const controller = new AbortController();
  const first = 4066739;
  t.mock.method(globalThis, "fetch", async (raw, options) => {
    const params = new URL(raw).searchParams;
    const seq = params.has("sq") ? Number(params.get("sq")) : undefined;
    if (options.method === "HEAD") {
      calls.push({
        seq,
        rn: params.get("rn"),
        cache: options.headers["Cache-Control"],
      });
      if (seq === undefined) return new Response(null, {status: 500});
      // This response never changes even if the request number changes.
      return new Response(null, {headers: {"X-Head-Seqnum": String(first)}});
    }
    const edge = seq === first + 4 ? first + 10 : first;
    return new Response(Buffer.concat([init, media]), {
      headers: {"X-Head-Seqnum": String(edge)},
    });
  });
  const result = await resolveTvLivePlayback(
    id,
    controller.signal,
    Promise.resolve(
      info({formats: [video, {...audio, maxDvrDurationSec: 90}]}),
    ),
    async () => undefined,
    event => reports.push(structuredClone(event)),
    async (status, candidates) => {
      return probeLiveSegments(
        candidates,
        id,
        controller.signal,
        probes => {
          status.probes = probes;
          reports.push(structuredClone(status));
        },
        {},
        {
          now: () => now,
          startHls: async options => {
            live = options;
            return {
              masterUri: "http://127.0.0.1:8080/live/master.m3u8",
              stop: async () => {},
            };
          },
        },
      );
    },
  );
  assert.ok(result.uri);
  assert.equal(live.video.maxDvrDurationSec, 120);
  assert.equal(live.audio.maxDvrDurationSec, 90);
  assert.equal(calls.length, 4);
  for (const ms of [100, 1200, 2200, 4300, 7900, 9800, 12100]) {
    now = ms;
    await Promise.all(
      [live.video, live.audio].map(async track => {
        assert.equal(await track.getHead(), first + Math.floor(ms / 2000));
      }),
    );
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 6);
  assert.ok(
    calls
      .slice(-2)
      .every(
        call => call.seq === 0 && call.rn === "1" && call.cache === "no-cache",
      ),
  );
  // A later successful media response can jump the local estimate forward.
  await Promise.all([
    live.video.getSegment(first + 4),
    live.audio.getSegment(first + 4),
  ]);
  assert.equal(await live.video.getHead(), first + 10);
  now = 16000;
  await live.video.getSegment(first - 30);
  assert.equal(await live.video.getHead(), first + 11);
  live.onRequest({kind: "playlist", track: "video", success: true});
  live.onRequest({
    kind: "segment",
    track: "video",
    sequence: first - 30,
    success: true,
  });
  live.onRequest({kind: "init", track: "video", success: false});
  now = 42100;
  assert.equal(await live.video.getHead(), first + 25);
  const event = reports.at(-1);
  assert.equal(event.localHls, true);
  assert.equal(event.selected, true);
  assert.equal(event.probes[0].video.segmentErrors, 0);
  assert.equal(event.probes[0].video.playlistRequests, 1);
  assert.equal(event.probes[0].video.lastPlayerSeq, first - 30);
  assert.equal(event.probes[0].video.playerErrors, 1);
  assert.equal(event.probes[0].video.segmentCount, 3);
  assert.equal(event.probes[0].video.observedHeadSeq, first + 10);
  assert.equal(event.probes[0].video.currentHeadSeq, first + 25);
  const count = reports.length;
  controller.abort();
  await assert.rejects(live.audio.getHead());
  assert.equal(reports.length, count);
});

test("plain HEAD 200 keeps its endpoint, concurrent live reads share one request", async t => {
  let now = 0;
  let live;
  const controller = new AbortController();
  const heads = [],
    mediaCalls = [],
    events = [];
  t.mock.method(globalThis, "fetch", async (raw, options) => {
    const seq = new URL(raw).searchParams.get("sq");
    if (options.method === "HEAD") {
      heads.push(seq);
      if (now > 10000) return new Response(null, {status: 503});
      return new Response(null, {headers: {"X-Head-Seqnum": "300"}});
    }
    mediaCalls.push(seq);
    return new Response(Buffer.concat([init, media]));
  });
  await probeLiveSegments(
    [
      candidate({
        formats: [
          {...video, targetDurationSec: 5},
          {...audio, targetDurationSec: 5},
        ],
      }),
    ],
    id,
    controller.signal,
    capture(events),
    {},
    {
      now: () => now,
      startHls: async options => {
        live = options;
        return {
          masterUri: "http://127.0.0.1:8080/live/master.m3u8",
          stop: async () => {},
        };
      },
    },
  );
  await Promise.all([live.audio.getSegment(299), live.audio.getSegment(299)]);
  assert.deepEqual(mediaCalls, ["298", "298", "299"]);
  for (const elapsedMs of [6000, 15000, 19500, 31000, 45000]) {
    now = elapsedMs;
    for (const track of [live.video, live.audio])
      assert.equal(await track.getHead(), 300 + Math.floor(now / 5000));
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.ok(heads.every(seq => seq === null));
  assert.equal(heads.length, 6);
  assert.equal(events.at(-1)[0].audio.lastHeadStatus, 503);
  assert.ok(events.at(-1)[0].audio.headErrors > 0);
  controller.abort();
});

const avcHd = {
  ...video,
  itag: 137,
  height: 1080,
  width: 1920,
  qualityLabel: "1080p",
  fps: 30,
  url: address(137),
};
const vp9Uhd = {
  ...avcHd,
  itag: 313,
  height: 2160,
  width: 3840,
  qualityLabel: "2160p",
  fps: 30,
  mimeType: 'video/mp4; codecs="vp09.00.50.08"',
  bitrate: 20000000,
  targetDurationSec: 5,
  url: address(313),
};
const vp9Init = Buffer.concat([box("ftyp"), box("moov", box("vp09"))]);
const vp9Fragment = Buffer.concat([vp9Init, media]);

async function runLiveQuality(t, config = {}) {
  const events = [];
  const calls = [];
  const opened = [];
  const formats = [avcHd, audio, ...(config.formats ?? [vp9Uhd])];
  const controller = new AbortController();
  t.mock.method(globalThis, "fetch", async (url, request) => {
    const params = new globalThis.URL(url).searchParams;
    const itag = Number(params.get("itag"));
    const seq = Number(params.get("sq"));
    calls.push(itag);
    if (request.method === "HEAD")
      return new Response(null, {headers: {"X-Head-Seqnum": "503"}});
    if (itag === 140 || itag === 137)
      return new Response(Buffer.concat([init, media]));
    if (config.read) return config.read(seq, controller);
    return new Response(vp9Fragment);
  });
  const result = await probeLiveSegments(
    [
      candidate({formats: formats.map(f => ({...f, url: undefined}))}),
      {source: "player", info: info({formats})},
    ],
    id,
    controller.signal,
    capture(events),
    {},
    {
      canDecodeVp9: () => true,
      startHls: async options => {
        opened.push(options.video);
        if (config.rejectHls && options.video.codec.startsWith("vp09")) return;
        return {masterUri: "local", stop: async () => {}};
      },
      ...config.options,
    },
  );
  const [tv, probe] = events.at(-1);
  assert.doesNotMatch(
    JSON.stringify(events),
    /sensitive|signature|private|googlevideo|testLive/,
  );
  t.after(() => result?.stop());
  return {result, opened, calls, tv, probe};
}

test("automatic live selects a direct 2160p VP9 stream in preference to AVC and records both format lists", async t => {
  const {result, opened, calls, tv, probe} = await runLiveQuality(t);
  assert.equal(result.vp9, true);
  assert.equal(result.candidate.source, "player");
  assert.deepEqual(calls, [313, 140, 313, 140]);
  assert.equal(opened[0].codec, "vp09.00.50.08");
  assert.equal(opened[0].videoRange, "SDR");
  assert.equal(opened[0].width, 3840);
  assert.deepEqual(Buffer.from(await opened[0].getSegment(501)), vp9Fragment);
  assert.equal(tv.maxHeight, 2160);
  assert.equal(tv.maxDirectHeight, 0);
  assert.equal(tv.vp9Result, "no_direct");
  assert.deepEqual(probe.heights, [1080, 2160]);
  assert.equal(probe.maxDirectHeight, 2160);
  assert.equal(probe.videoFormats[1].codec, "vp9");
  assert.equal(probe.videoFormats[1].container, "mp4");
  assert.equal(probe.vp9Result, "ready");
  assert.equal(probe.video.itag, 313);
  assert.equal(probe.video.transport, "fmp4");
});

test("a manual live tier chooses 1440p over 2160p, even with separate initialization", async t => {
  const smaller = {
    ...vp9Uhd,
    itag: 271,
    height: 1440,
    width: 2560,
    url: address(271),
    qualityLabel: "1440p",
  };
  const {probe, opened, calls} = await runLiveQuality(t, {
    formats: [smaller, vp9Uhd],
    options: {maxHeight: 1440},
    read: seq => new Response(seq === 0 ? vp9Init : media),
  });
  assert.equal(probe.video.itag, 271);
  assert.equal(opened[0].height, 1440);
  assert.deepEqual(Buffer.from(await opened[0].getInit()), vp9Init);
  assert.equal(calls.includes(313), false);
  assert.equal(calls.filter(n => n === 271).length, 3);
});

for (const [reason, options] of [
  ["quality", {maxHeight: 1080}],
  ["decoder", {canDecodeVp9: () => false}],
  ["player_error", {forceAvc: true}],
]) {
  test("live skips VP9 requests and uses AVC on " + reason, async t => {
    const {probe, calls, result} = await runLiveQuality(t, {options});
    assert.equal(result.vp9, false);
    assert.deepEqual(calls, [137, 140, 137, 140]);
    assert.equal(probe.vp9Result, reason);
    assert.equal(probe.video.itag, 137);
  });
}

for (const [reason, config] of [
  ["unavailable fragment", {read: () => new Response(null, {status: 403})}],
  [
    "invalid sample entry",
    {read: () => new Response(Buffer.concat([init, media]))},
  ],
  ["rejected manifest", {rejectHls: true}],
]) {
  test("live keeps a working AVC fallback after VP9 " + reason, async t => {
    const {probe, result} = await runLiveQuality(t, config);
    assert.equal(result.vp9, false);
    assert.equal(probe.vp9Result, "failed");
    assert.equal(probe.vp9Attempt.itag, 313);
    assert.equal(probe.video.itag, 137);
    assert.equal(probe.audio.itag, 140);
    if (reason === "unavailable fragment")
      assert.equal(probe.vp9Attempt.media.status, 403);
  });
}

for (const timing of ["synchronous", "asynchronous"]) {
  test(
    timing +
      " live UHD cancellation leaves no unhandled request or stale AVC stream",
    async t => {
      const {result, calls, opened} = await runLiveQuality(t, {
        read: async (_seq, controller) => {
          if (timing === "asynchronous") await Promise.resolve();
          controller.abort();
          return new Response(vp9Fragment);
        },
      });
      // Let the test runner observe a rejected orphan request before teardown.
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(result, undefined);
      assert.equal(calls.includes(137), false);
      assert.equal(opened.length, 0);
    },
  );
}

test("five second UHD fragments can exceed 12 MiB at a high advertised bitrate", async t => {
  const {probe} = await runLiveQuality(t, {
    read: () =>
      new Response(
        Buffer.concat([vp9Fragment, Buffer.alloc(13 * 1024 * 1024)]),
      ),
  });
  assert.equal(probe.vp9Result, "ready");
  assert.ok(probe.video.media.bytes > 12 * 1024 * 1024);
});

function liveWebm(seq, withHeader) {
  function element(hex, ...content) {
    const bytes = Buffer.concat(content.map(part => Buffer.from(part)));
    return Buffer.concat([
      Buffer.from(hex, "hex"),
      Buffer.from([128 + bytes.length]),
      bytes,
    ]);
  }
  const time = Buffer.alloc(8);
  time.writeBigUInt64BE(BigInt(seq) * 5000n + 4294967296n);
  const cluster = element(
    "1f43b675",
    element("e7", time),
    element("a3", [129, 0, 0, 128, 130, 73, 131, 66]),
  );
  const header = Buffer.concat([
    element("1a45dfa3"),
    Buffer.from("1853806701ffffffffffffff", "hex"),
    element("1549a966", element("2ad7b1", [15, 66, 64])),
    element(
      "1654ae6b",
      element(
        "ae",
        element("d7", [1]),
        element("86", Buffer.from("V_VP9")),
        element("e0", element("b0", [15, 0]), element("ba", [8, 112])),
      ),
    ),
  ]);
  if (!seq) return header;
  return withHeader ? Buffer.concat([header, cluster]) : cluster;
}

for (const combined of [true, false]) {
  test(
    "VP9 live WebM preserves a long-running DVR clock for " +
      (combined ? "combined" : "split") +
      " fragments",
    async t => {
      const {probe, opened, result} = await runLiveQuality(t, {
        formats: [{...vp9Uhd, mimeType: 'video/webm; codecs="vp9"'}],
        read: seq => new Response(liveWebm(seq, combined)),
      });
      assert.equal(result.vp9, true);
      assert.equal(probe.video.transport, "remux");
      assert.equal(probe.video.container, "webm");
      assert.ok(Buffer.from(await opened[0].getInit()).includes("vp09"));
      for (const seq of [501, 483, 502]) {
        const fragment = Buffer.from(await opened[0].getSegment(seq));
        const tfdt = fragment.indexOf("tfdt");
        assert.ok(tfdt > 0);
        assert.equal(
          fragment.readBigUInt64BE(tfdt + 8),
          4294967296n + BigInt(seq) * 5000n,
        );
      }
    },
  );
}
