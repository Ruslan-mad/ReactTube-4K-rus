import assert from "node:assert/strict";
import {Buffer} from "node:buffer";
import {readFileSync} from "node:fs";
import test from "node:test";
import ts from "typescript";
import "youtubei.js";

import {resolvePlayableInfo} from "../node_modules/youtubei.js/dist/src/core/clients/PlaybackResolver.js";
import VideoInfo from "../node_modules/youtubei.js/dist/src/parser/youtube/VideoInfo.js";
import TvInfo from "../node_modules/youtubei.js/dist/src/parser/yttv/VideoInfo.js";
import {createAutomaticVideoPreparer} from "../src/utils/AutomaticVideoSource.ts";
import {buildPlaybackLadder} from "../src/utils/PlaybackLadder.ts";
import {
  resolveTvLivePlayback,
  TvLiveUnavailableError,
} from "../src/utils/TvLivePlayback.ts";

const sourcePath = "src/utils/PlaybackSource.ts";
const sourceText = readFileSync(sourcePath, "utf8");
const sourceAst = ts.createSourceFile(
  sourcePath,
  sourceText,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TS,
);
const executableSource = sourceAst.statements
  .filter(statement => !ts.isImportDeclaration(statement))
  .map(statement => sourceText.slice(statement.pos, statement.end))
  .join("\n");
let moduleSequence = 0;

async function loadResolver(resolvePlaybackInfo) {
  const slot = `__playbackSourceResolver_${++moduleSequence}`;
  globalThis[slot] = resolvePlaybackInfo;
  const stubs = `
    const PlaybackAccessError = class extends Error {};
    const Logger = {extend: () => ({debug() {}, info() {}, warn() {}})};
    const PLAYBACK_CLIENTS_DEFAULT = ["TV_SIMPLY", "IOS", "VISIONOS"];
    const PLAYBACK_CLIENTS_FULL_BYTE_RANGE = ["VISIONOS"];
    const PLAYBACK_CLIENTS_PREFER_HLS = ["VISIONOS", "IOS", "TV_SIMPLY", "ANDROID_VR", "TV_DOWNGRADED", "MWEB"];
    const PLAYBACK_CLIENTS_SIGNED_IN = ["TV_DOWNGRADED"];
    const resolvePlaybackInfo = globalThis[${JSON.stringify(slot)}];
    const sabrPlaybackClients = () => ["VISIONOS", "IOS"];
    const parsePlayerResolution = () => ({key: "auto"});
    const writeVp9HlsStatus = () => {};
    const Innertube = {};
    const YT = {};
    const YTNodes = {};
    const poTokenForClient = () => undefined;
    const poTokenMinter = {isSupported: false};
    const isMembersOnlyFailure = () => false;
    const needsSignedInPlayback = attempts => attempts?.some(a => a.status === "LOGIN_REQUIRED") ?? false;
    const sanitizePlaybackAttemptCodes = attempts => (attempts ?? []).map(a => a.status ?? (a.error ? "ERROR" : "other"));
    const sanitizePlaybackAttemptFailures = attempts => (attempts ?? []).map(a => ({code: a.status ?? (a.error ? "ERROR" : "other"), category: /HTTP\\s*4\\d\\d/i.test(a.error ?? "") ? "http" : /network|timeout|socket/i.test(a.error ?? "") ? "network" : "other"}));
    const shouldTrySignedInPlayback = (attempts, allowGeneric) => needsSignedInPlayback(attempts) || (allowGeneric && !!attempts?.length);
    const hasPlaybackTracking = () => true;
  `;
  const javascript = ts.transpile(
    `${stubs}\n${executableSource}\nexport {resolveStreamingSource};`,
    {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022},
  );
  try {
    const url = `data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`;
    return await import(url);
  } finally {
    delete globalThis[slot];
  }
}

function streamingInfo({hls, indexed = false} = {}) {
  const adaptive_formats = indexed
    ? [
        {
          has_video: true,
          mime_type: "video/mp4",
          index_range: {start: 1, end: 2},
          init_range: {start: 3, end: 4},
          url: "https://media.example/video",
        },
        {
          has_video: false,
          mime_type: "audio/mp4",
          index_range: {start: 1, end: 2},
          init_range: {start: 3, end: 4},
          url: "https://media.example/audio",
        },
      ]
    : [
        {
          has_video: true,
          mime_type: "video/mp4",
          height: 2160,
          url: "https://media.example/video",
        },
      ];
  return {
    basic_info: {id: "video-id"},
    playability_status: {status: "OK"},
    streaming_data: {
      ...(hls ? {hls_manifest_url: "https://media.example/master.m3u8"} : {}),
      adaptive_formats,
    },
  };
}

const resolved = (info, client = "IOS", satisfied = "primary") => ({
  info,
  client,
  satisfied,
  attempts: 1,
});

test("an HLS response returns after one resolver call", async () => {
  let calls = 0;
  const {resolveStreamingSource} = await loadResolver(async () => {
    calls += 1;
    return resolved(streamingInfo({hls: true}), "VISIONOS");
  });
  const source = await resolveStreamingSource({}, "video-id", {
    mode: "youtube-hls",
    retryHlsOnly: true,
    playerOnly: true,
  });
  assert.equal(calls, 1);
  assert.equal(source.hasHlsManifest, true);
  assert.equal(source.client, "VISIONOS");
});

test("a format-only TV fallback retries HLS, then uses indexed signed-in source", async () => {
  const calls = [];
  const {resolveStreamingSource} = await loadResolver(
    async (_youtube, _target, options) => {
      calls.push(options.profile);
      if (options.profile === "signed-in")
        return resolved(streamingInfo({indexed: true}), "TV_DOWNGRADED");
      if (calls.length === 1)
        return resolved(streamingInfo(), "TV_DOWNGRADED", "fallback");
      options.onFailure?.([
        {error: "HTTP 403 from https://private.example/token"},
      ]);
      return undefined;
    },
  );
  const source = await resolveStreamingSource({}, "video-id", {
    mode: "youtube-hls",
    retryHlsOnly: true,
    playerOnly: true,
    useSignedInOnSourceFailure: true,
    signedInYoutube: {session: {logged_in: true}},
    onSignedInFallbackStart: () => true,
  });
  assert.deepEqual(calls, ["youtube-hls", "youtube-hls", "signed-in"]);
  assert.equal(source.authenticated, true);
  assert.equal(source.canGenerateHls, true);
  assert.equal(source.recoveryAttemptFailures[0].category, "http");
});

test("a failed recovery preserves the original progressive source outside TV retry", async () => {
  let calls = 0;
  const {resolveStreamingSource} = await loadResolver(
    async (_youtube, _target, options) => {
      calls += 1;
      return resolved(streamingInfo(), "IOS", "fallback");
    },
  );
  const source = await resolveStreamingSource({}, "video-id", {
    mode: "youtube-hls",
    retryHlsOnly: false,
  });
  assert.equal(calls, 1);
  assert.equal(source.hasHlsManifest, false);
  assert.equal(source.client, "IOS");
});

test("an access denial is not retried and an aborted unresolved request stops", async () => {
  let calls = 0;
  const {resolveStreamingSource} = await loadResolver(
    async (_youtube, _target, options) => {
      calls += 1;
      options.onFailure?.([
        {status: "LOGIN_REQUIRED", reason: "Sign in required"},
      ]);
      return undefined;
    },
  );
  const denied = await resolveStreamingSource({}, "video-id", {
    mode: "youtube-hls",
    retryHlsOnly: true,
  });
  assert.equal(denied, undefined);
  assert.equal(calls, 1);

  const controller = new globalThis.AbortController();
  const {resolveStreamingSource: resolveAborted} = await loadResolver(
    async (_youtube, _target, options) => {
      options.onFailure?.([{error: "socket hang up"}]);
      controller.abort();
      return undefined;
    },
  );
  const aborted = await resolveAborted({}, "video-id", {
    mode: "youtube-hls",
    retryHlsOnly: true,
    signal: controller.signal,
  });
  assert.equal(aborted, undefined);
});

const liveId = "synthetic01";
const liveUrl = "https://media.example/live.m3u8";

function broadcast(Info, {details, status = "OK", url = liveUrl, dash} = {}) {
  const data = {
    videoDetails: {
      videoId: liveId,
      title: "Test broadcast",
      thumbnail: {thumbnails: []},
      isLiveContent: true,
      isLive: true,
      lengthSeconds: "0",
      ...details,
    },
    playabilityStatus: {status},
    streamingData: {
      expiresInSeconds: "21600",
      hlsManifestUrl: url,
      dashManifestUrl: dash,
    },
  };
  return new Info([{data}], {session: {}}, "");
}

// Exercise the installed client chain and the actual /player and TV parsers.
// Only network transport, persistent settings and platform diagnostics are stubbed.
async function playerChain(guest, account) {
  const {resolveStreamingSource} = await loadResolver(
    async (_youtube, _target, options) => {
      try {
        return await resolvePlayableInfo(
          async () => (options.skipAuth === false ? account : guest),
          {
            clients: options.clients,
            clients_fallback: options.clientsFallback,
            accept: options.accept,
            accept_fallback: options.acceptFallback,
          },
        );
      } catch (error) {
        if (!error.attempts) throw error;
        options.onFailure(error.attempts);
      }
    },
  );
  return (mode, extra = {}) =>
    (signal, acceptLive) =>
      resolveStreamingSource({}, liveId, {
        mode,
        signal,
        acceptLive,
        playerOnly: true,
        retryHlsOnly: mode === "youtube-hls",
        useSignedInOnSourceFailure: true,
        signedInYoutube: {session: {logged_in: !!account}},
        ...extra,
      });
}

const guestDenied = {playability_status: {status: "LOGIN_REQUIRED"}};
const pending = () => new Promise(() => {});
const freshSignal = () => new AbortController().signal;

test("signed-in TV live HLS starts without VOD indexes in every system-player mode", async () => {
  const account = broadcast(VideoInfo);
  assert.equal(account.streaming_data.formats.length, 0);
  assert.equal(account.streaming_data.adaptive_formats.length, 0);
  await assert.rejects(account.toHLS(), /live videos is not supported/);
  const resolve = await playerChain(guestDenied, account);
  // No opt-in outside tvOS system playback.
  assert.equal(await resolve("youtube-hls")(freshSignal()), undefined);
  for (const mode of ["youtube-hls", "sabr", "generated", "progressive"]) {
    const reports = [];
    const result = await resolveTvLivePlayback(
      liveId,
      freshSignal(),
      pending(),
      resolve(mode),
      event => reports.push(event),
    );
    assert.equal(result.live, "player");
    assert.equal(result.player.authenticated, true);
    assert.equal(result.player.canGenerateHls, false);
    assert.equal(result.uri, liveUrl);
    const steps = buildPlaybackLadder({youtubeHlsUrl: result.uri}, mode);
    assert.deepEqual(
      steps.map(step => step.uri),
      [liveUrl],
    );
    assert.deepEqual(reports, [
      {
        source: "player",
        hasHls: true,
        hasDash: false,
        playable: true,
        selected: true,
      },
    ]);
  }
});

test("matching TV live response wins without waiting for a stuck guest chain", async () => {
  let guestSignal;
  const response = await resolveTvLivePlayback(
    liveId,
    freshSignal(),
    Promise.resolve(broadcast(TvInfo)),
    signal => {
      guestSignal = signal;
      return pending();
    },
  );
  assert.equal(response.live, "tv");
  assert.equal(response.uri, liveUrl);
  assert.equal(guestSignal.aborted, true);
});

test("a late TV live HLS recovers both an empty result and a denied guest", async () => {
  const resolve = await playerChain(guestDenied);
  for (const throwOnAccessDenied of [false, true]) {
    const deferred = Promise.withResolvers();
    const result = resolveTvLivePlayback(
      liveId,
      freshSignal(),
      deferred.promise,
      resolve("youtube-hls", {throwOnAccessDenied}),
    );
    await new Promise(done => setImmediate(done));
    deferred.resolve(broadcast(TvInfo));
    assert.equal((await result).uri, liveUrl);
  }
});

test("live source must be active, permitted, HTTPS and for the requested ID", async () => {
  for (const candidate of [
    {status: "LOGIN_REQUIRED"},
    {status: "UNPLAYABLE"},
    {details: {isUpcoming: true}},
    {details: {videoId: "different-id"}},
    {details: {videoId: ""}},
    {url: "http://media.example/live.m3u8"},
    {url: "https://"},
    {url: "https://a:b@media.example/live.m3u8"},
  ]) {
    const resolve = await playerChain(
      broadcast(VideoInfo, candidate),
      broadcast(VideoInfo, candidate),
    );
    const operation = resolveTvLivePlayback(
      liveId,
      freshSignal(),
      Promise.resolve(broadcast(TvInfo, candidate)),
      resolve("youtube-hls"),
    );
    const result = await operation.catch(error => {
      assert.ok(error instanceof TvLiveUnavailableError);
    });
    assert.equal(result, undefined);
  }
  const accessError = new Error("Access denied");
  await assert.rejects(
    resolveTvLivePlayback(
      liveId,
      freshSignal(),
      Promise.resolve(broadcast(TvInfo, {status: "UNPLAYABLE"})),
      async () => {
        throw accessError;
      },
    ),
    error => error === accessError,
  );
});

test("DASH-only live reports safe flags and fails instead of attempting VOD", async () => {
  const flags = [];
  const dash = {url: null, dash: "https://media.example/manifest.mpd"};
  const resolve = await playerChain(guestDenied, broadcast(VideoInfo, dash));
  await assert.rejects(
    resolveTvLivePlayback(
      liveId,
      freshSignal(),
      Promise.resolve(broadcast(TvInfo, dash)),
      resolve("youtube-hls"),
      event => flags.push(event),
    ),
    TvLiveUnavailableError,
  );
  assert.deepEqual(flags, [
    {
      source: "player",
      hasHls: false,
      hasDash: true,
      playable: true,
      selected: false,
    },
  ]);
});

test("completed broadcasts and post-live DVR retain normal VOD handling", async () => {
  for (const details of [
    {isLive: false},
    {isLive: false, isPostLiveDvr: true},
  ]) {
    const player = broadcast(VideoInfo, {details});
    const resolve = await playerChain(player);
    const result = await resolveTvLivePlayback(
      liveId,
      freshSignal(),
      pending(),
      resolve("youtube-hls"),
      () => assert.fail(),
    );
    assert.equal(result.info, player);
    assert.equal("live" in result, false);
    assert.equal(
      await resolveTvLivePlayback(
        liveId,
        freshSignal(),
        Promise.resolve(broadcast(TvInfo, {details})),
        async () => undefined,
      ),
      undefined,
    );
  }
});

test("automatic playback hands the original live URI to AVPlayer without VOD filtering, remux or retries", async () => {
  const resolve = await playerChain(broadcast(VideoInfo));
  let calls = 0;
  const prepare = createAutomaticVideoPreparer({
    resolve(mode, signal) {
      calls++;
      return resolveTvLivePlayback(
        liveId,
        signal,
        Promise.reject(new Error("No TV metadata")),
        resolve(mode),
      );
    },
    youtubeHls: assert.fail,
    requireYoutubeHlsReplacement: true,
    generate: assert.fail,
    sabr: assert.fail,
    progressive: assert.fail,
  });
  const result = await prepare("hls", freshSignal());
  assert.equal(result.kind, "youtube-hls");
  assert.equal(result.uri, liveUrl);
  for (const type of ["hlsLocal", "hlsLocalAv1", "sabr", "http"])
    assert.equal(await prepare(type, freshSignal()), undefined);
  assert.equal(calls, 1);
});

test("a cancelled preparation cannot publish a late live manifest", async () => {
  const controller = new AbortController();
  const deferred = Promise.withResolvers();
  const operation = resolveTvLivePlayback(
    liveId,
    controller.signal,
    deferred.promise,
    async () => undefined,
    () => assert.fail(),
  );
  controller.abort();
  deferred.resolve(broadcast(TvInfo));
  assert.equal(await operation, undefined);
});

test("a hung TV request cannot stall a DASH-only broadcast after /player finished", async t => {
  t.mock.timers.enable({apis: ["setTimeout"]});
  const dash = broadcast(VideoInfo, {
    url: null,
    dash: "https://media.example/manifest.mpd",
  });
  for (const accessDenied of [false, true]) {
    const result = resolveTvLivePlayback(
      liveId,
      freshSignal(),
      pending(),
      async (_signal, accept) => {
        assert.equal(accept(dash), false);
        if (accessDenied) throw new Error("Guest login required");
        return undefined;
      },
    );
    await new Promise(done => setImmediate(done));
    t.mock.timers.tick(6000);
    await assert.rejects(result, TvLiveUnavailableError);
  }
});

test("cancel while both /player and TV are pending releases the preparation immediately", async () => {
  const controller = new AbortController();
  const deferred = Promise.withResolvers();
  let child;
  const operation = resolveTvLivePlayback(
    liveId,
    controller.signal,
    deferred.promise,
    signal => {
      child = signal;
      return pending();
    },
    () => assert.fail(),
  );
  controller.abort();
  assert.equal(await operation, undefined);
  assert.equal(child.aborted, true);
  deferred.resolve(broadcast(TvInfo));
  await new Promise(done => setImmediate(done));
});
