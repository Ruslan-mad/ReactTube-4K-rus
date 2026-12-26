import assert from "node:assert/strict";
import test from "node:test";

import {createIndexRequestGate} from "../src/utils/GeneratedHlsFallback.ts";
import {prepareTvPlaybackFallback} from "../src/utils/TvPlaybackFallback.ts";

function fixture() {
  const sessionPlayer = {};
  const calls = [];
  const progressiveFormat = {
    mime_type: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"',
    decipher: async player => {
      assert.equal(player, sessionPlayer);
      calls.push("progressive");
      return "https://media.example/private";
    },
  };
  const shared = {
    index_range: {start: 10, end: 15},
    init_range: {start: 0, end: 9},
    bitrate: 10,
    url: "https://media.example/private",
  };
  const info = {
    basic_info: {id: "video"},
    actions: {session: {player: sessionPlayer}},
    playability_status: {status: "OK"},
    streaming_data: {
      formats: [progressiveFormat],
      adaptive_formats: [
        {
          ...shared,
          itag: 137,
          mime_type: 'video/mp4; codecs="avc1.640028"',
          has_video: true,
        },
        {
          ...shared,
          itag: 140,
          mime_type: 'audio/mp4; codecs="mp4a.40.2"',
          has_audio: true,
        },
      ],
      server_abr_streaming_url: "https://media.example/private",
    },
    player_config: {
      media_common_config: {
        media_ustreamer_request_config: {
          video_playback_ustreamer_config: "private",
        },
      },
    },
  };
  const controller = new AbortController();
  const options = {
    info,
    videoId: "video",
    progressiveFormat,
    signal: controller.signal,
    gate: createIndexRequestGate(),
    generate: async (_info, _signal, record, onFailure) => {
      calls.push("generate");
      record({itag: 137, height: 1080, result: "failed", httpStatus: 403});
      onFailure(new Error("HTTP 403 https://media.example/private"));
    },
    sabr: async () => {
      calls.push("sabr");
      return {
        masterUri: "http://127.0.0.1:5678/master.m3u8",
        stop: async () => {
          calls.push("stop");
        },
      };
    },
  };
  return {options, calls, controller};
}

test("TV response requires the same video, OK status and an active operation", async () => {
  for (const key of ["mismatch", "unplayable", "aborted", "missing"]) {
    const {options, calls, controller} = fixture();
    if (key === "mismatch") options.videoId = "other";
    if (key === "unplayable")
      options.info.playability_status.status = "LOGIN_REQUIRED";
    if (key === "aborted") controller.abort();
    if (key === "missing") options.info = undefined;
    const reserve = await prepareTvPlaybackFallback(options);
    assert.equal(reserve.diagnostic.result, "unavailable");
    assert.deepEqual(calls, []);
  }
});

test("secondary generated HLS prevents unnecessary SABR startup", async () => {
  const {options, calls} = fixture();
  options.generate = async () => "data:master";
  const reserve = await prepareTvPlaybackFallback(options);
  assert.equal(reserve.generated, "data:master");
  assert.equal(reserve.diagnostic.result, "generated");
  assert.deepEqual(calls, ["progressive"]);
});

test("TV SABR uses the received configuration after failed indexes and preserves its own muxed fallback", async () => {
  const {options, calls} = fixture();
  const reserve = await prepareTvPlaybackFallback(options);
  assert.deepEqual(calls, ["progressive", "generate", "sabr"]);
  assert.equal(reserve.diagnostic.result, "sabr");
  assert.equal(reserve.diagnostic.generatedHlsFailure.httpStatus, 403);
  assert.equal(reserve.diagnostic.generatedHlsIndexes.failedCount, 1);
  assert.equal(reserve.sabr.masterUri, "http://127.0.0.1:5678/master.m3u8");
  assert.equal(reserve.progressive, "https://media.example/private");
  assert.doesNotMatch(
    JSON.stringify(reserve.diagnostic),
    /https:|private|127\.0/,
  );
});

test("SABR-only input skips index requests and cleans up a late result on timeout", async () => {
  const {options, calls} = fixture();
  options.info.streaming_data.adaptive_formats.forEach(f => delete f.url);
  options.sabrTimeoutMs = 5;
  let finish;
  options.sabr = () =>
    new Promise(resolve => {
      finish = resolve;
    });
  const reserve = await prepareTvPlaybackFallback(options);
  assert.equal(reserve.diagnostic.sabrResult, "timeout");
  assert.equal(reserve.diagnostic.result, "progressive");
  assert.deepEqual(calls, ["progressive"]);
  finish({stop: async () => calls.push("stop")});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["progressive", "stop"]);
});

test("an absent SABR configuration makes no SABR request", async () => {
  const {options, calls} = fixture();
  options.info.player_config = undefined;
  const reserve = await prepareTvPlaybackFallback(options);
  assert.equal(reserve.diagnostic.hasSabr, false);
  assert.equal(reserve.diagnostic.result, "progressive");
  assert.deepEqual(calls, ["progressive", "generate"]);
});
