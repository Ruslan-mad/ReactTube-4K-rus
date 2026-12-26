import assert from "node:assert/strict";
import {Buffer} from "node:buffer";
import test from "node:test";

import "youtubei.js";
import {toHLS} from "../node_modules/youtubei.js/dist/src/utils/HlsManifest.js";
import {
  collectGeneratedHlsIndexes,
  createIndexRequestGate,
  isAvcAacCandidate,
} from "../src/utils/GeneratedHlsFallback.ts";
import {matchingTvHls, summarizeTvInfo} from "../src/utils/PlaybackMetadata.ts";
import {tvShortsHlsFormats} from "../src/utils/TvShortsPlayback.ts";

function format(itag, height, overrides = {}) {
  const url = `https://media.example/${itag}?expire=1999999999&token=secret`;
  return {
    itag,
    url,
    decipher: async () => url,
    mime_type: height
      ? 'video/mp4; codecs="avc1.640028"'
      : 'audio/mp4; codecs="mp4a.40.2"',
    has_video: !!height,
    has_audio: !height,
    height,
    width: height && Math.round((height * 16) / 9),
    bitrate: itag * 100,
    init_range: {start: 0, end: 9},
    index_range: {start: 10, end: 53},
    approx_duration_ms: 5000,
    ...overrides,
  };
}

function indexBytes(size = 100) {
  const box = Buffer.alloc(44);
  box.writeUInt32BE(box.length, 0);
  box.write("sidx", 4);
  box.writeUInt32BE(1000, 16);
  box.writeUInt16BE(1, 30);
  box.writeUInt32BE(size, 32);
  box.writeUInt32BE(5000, 36);
  return box;
}

function prepare(formats, responses, recovery = true, gate, shorts = false) {
  const allowed = shorts ? tvShortsHlsFormats(formats) : undefined;
  const calls = [];
  const {record, summary} = collectGeneratedHlsIndexes();
  const actions = {
    session: {
      http: {
        fetch_function: async (url, init) => {
          const id = Number(new URL(url).pathname.slice(1));
          calls.push({id, range: init.headers.Range});
          const reply = responses[id] ?? 206;
          if (reply instanceof Error) throw reply;
          return new Response(
            typeof reply === "number" ? indexBytes() : reply,
            {
              status: typeof reply === "number" ? reply : 206,
            },
          );
        },
      },
    },
  };
  const result = toHLS(
    {adaptive_formats: formats},
    false,
    undefined,
    format => (allowed ? !allowed.has(format) : !isAvcAacCandidate(format)),
    undefined,
    undefined,
    actions,
    undefined,
    {
      mode: "byterange",
      ...(recovery
        ? {
            recover_avc_aac: {
              on_index: record,
              claim_index: gate?.claim,
              first_pair: shorts,
            },
          }
        : {}),
    },
  );
  return {calls, summary, result};
}

test("a failed rendition does not discard ready indexes or leave dangling references", async () => {
  const {calls, summary, result} = prepare(
    [
      format(137, 1080),
      format(136, 720),
      format(135, 480),
      format(140, undefined, {language: "ru"}),
      format(139, undefined, {language: "ru"}),
      format(401, 2160, {mime_type: 'video/mp4; codecs="av01.0.12m.08"'}),
      format(251, undefined, {mime_type: 'audio/webm; codecs="opus"'}),
      format(134, 360, {index_range: undefined}),
      format(133, 240, {drm_families: ["WIDEVINE"]}),
    ],
    {137: 403, 140: 403, 135: indexBytes(0)},
  );
  const manifest = await result;
  assert.deepEqual(calls.map(c => c.id).sort(), [135, 136, 137, 139, 140]);
  assert.ok(calls.every(c => c.range === "bytes=10-53"));
  assert.deepEqual(
    manifest.playlists.map(p => p.name),
    ["video-136.m3u8", "audio-139.m3u8"],
  );
  assert.match(manifest.master, /RESOLUTION=1280x720/);
  assert.match(manifest.master, /LANGUAGE="ru".*DEFAULT=YES/);
  assert.doesNotMatch(manifest.master, /137|140|135/);
  for (const playlist of manifest.playlists) {
    assert.ok(manifest.master.includes(playlist.name));
    assert.match(playlist.content, /#EXT-X-BYTERANGE:100@54/);
  }
  assert.equal(summary.hasUsableAvcAacPair, true);
  assert.deepEqual(
    [summary.attemptedCount, summary.successfulCount, summary.failedCount],
    [5, 2, 3],
  );
  assert.deepEqual(
    summary.audio.find(a => a.itag === 140),
    {
      itag: 140,
      locale: "ru",
      result: "failed",
      httpStatus: 403,
      expired: false,
      redirected: false,
    },
  );
  assert.doesNotMatch(
    JSON.stringify(summary),
    /media\.example|secret|expire=|https:/,
  );
});

test("lower bitrate audio is requested only if needed and failed languages are removed", async () => {
  const audio = (id, language, is_original) =>
    format(id, undefined, {
      language,
      is_original,
      audio_track: {id: language, display_name: language},
    });
  const {result, calls} = prepare(
    [
      format(137, 1080),
      audio(140, "ru", true),
      audio(139, "ru", true),
      audio(141, "en", false),
    ],
    {140: 403, 139: 403},
  );
  const {master} = await result;
  assert.match(master, /LANGUAGE="en".*DEFAULT=YES/);
  assert.doesNotMatch(master, /LANGUAGE="ru"/);
  assert.equal(calls.length, 4);
  const primary = prepare(
    [format(137, 1080), audio(140, "ru", true), audio(139, "ru", true)],
    {},
  );
  await primary.result;
  assert.deepEqual(
    primary.calls.map(c => c.id),
    [137, 140],
  );
});

test("neither missing audio nor missing video may produce a master", async () => {
  for (const responses of [
    {137: 403},
    {140: 403},
    {137: 403, 140: 403},
    {140: new Error("https://secret.example")},
  ]) {
    const {result, summary, calls} = prepare(
      [format(137, 1080), format(140)],
      responses,
    );
    await assert.rejects(result);
    assert.equal(summary.hasUsableAvcAacPair, false);
    assert.equal(calls.length, 2);
    assert.doesNotMatch(JSON.stringify(summary), /secret|https:/);
  }
});

test("strict default HLS generation still rejects the first broken index", async () => {
  const {result, summary} = prepare(
    [format(137, 1080), format(136, 720), format(140)],
    {137: 403},
    false,
  );
  await assert.rejects(result, /HTTP 403/);
  assert.equal(summary.attemptedCount, 0);
});

test("TV HLS reuse requires an OK response for this video and excludes metadata from diagnostics", () => {
  const info = {
    basic_info: {id: "same"},
    playability_status: {status: "OK"},
    streaming_data: {
      hls_manifest_url: "https://media.example/secret",
      adaptive_formats: [{}],
      formats: [{}, {}],
    },
  };
  assert.equal(
    matchingTvHls(info, "same"),
    info.streaming_data.hls_manifest_url,
  );
  assert.equal(matchingTvHls(info, "other"), undefined);
  assert.deepEqual(summarizeTvInfo(info), {
    received: true,
    playable: true,
    hasHls: true,
    adaptiveCount: 1,
    progressiveCount: 2,
  });
  info.playability_status.status = "LOGIN_REQUIRED";
  assert.equal(matchingTvHls(info, "same"), undefined);
  assert.equal(matchingTvHls(undefined, "same"), undefined);
  const {record, summary} = collectGeneratedHlsIndexes();
  record({
    itag: 140,
    locale: "https://secret.example",
    result: "failed",
    error: "secret",
    httpStatus: 999,
  });
  assert.deepEqual(summary.audio, [
    {itag: 140, locale: "und", result: "failed"},
  ]);
});

test("the reserve response never requests an index already attempted under another nonce", async () => {
  const gate = createIndexRequestGate();
  const first = prepare(
    [format(137, 1080), format(140)],
    {137: 403, 140: 403},
    true,
    gate,
  );
  await assert.rejects(first.result);
  const same = prepare([format(137, 1080), format(140)], {}, true, gate);
  await assert.rejects(same.result);
  assert.equal(same.calls.length, 0);
  assert.equal(gate.duplicateCount, 2);
  assert.equal(
    gate.claim(
      "https://media.example/137?expire=1999999999&token=secret&cpn=different",
    ),
    false,
  );
  assert.equal(
    gate.claim("https://media.example/137?expire=1999999999&token=other"),
    true,
  );
});

function prepareShort(responses) {
  const original = {
    language: "ru",
    audio_track: {id: "ru.0", display_name: "Russian", audio_is_default: true},
    is_original: true,
  };
  return prepare(
    [
      format(137, 1920, {width: 1080}),
      format(136, 1280, {width: 720}),
      format(135, 854, {width: 480}),
      format(313, 3840, {width: 2160}),
      format(299, 1920, {
        width: 1080,
        color_info: {transfer_characteristics: "HLG"},
      }),
      format(140, undefined, original),
      format(139, undefined, original),
      format(141, undefined, {...original, is_drc: true}),
      format(142, undefined, {
        language: "en",
        audio_track: {id: "en.1", display_name: "English"},
      }),
    ],
    responses,
    true,
    createIndexRequestGate(),
    true,
  );
}

test("Apple TV Shorts read one portrait 1080p SDR AVC index and the default AAC only", async () => {
  const {result, calls} = prepareShort({});
  const manifest = await result;
  assert.deepEqual(
    calls.map(c => c.id),
    [137, 140],
  );
  assert.match(manifest.master, /RESOLUTION=1080x1920/);
  assert.match(manifest.master, /LANGUAGE="ru".*DEFAULT=YES/);
  assert.equal(manifest.playlists.length, 2);
});

test("Shorts retry only the failed track without changing language or repeating a working index", async () => {
  for (const [responses, expected] of [
    [{137: 403}, [137, 140, 136]],
    [{140: 403}, [137, 140, 139]],
    [{137: indexBytes(0), 140: 403}, [137, 140, 136, 139]],
  ]) {
    const {result, calls} = prepareShort(responses);
    const manifest = await result;
    assert.deepEqual(calls.map(c => c.id).sort(), expected.sort());
    assert.match(manifest.master, /LANGUAGE="ru"/);
    assert.equal(manifest.playlists.length, 2);
    for (const entry of manifest.playlists)
      assert.ok(manifest.master.includes(entry.name));
  }
  const broken = prepareShort({140: 403, 139: 403});
  await assert.rejects(broken.result);
  assert.deepEqual(
    broken.calls.map(c => c.id),
    [137, 140, 139],
  );
});
