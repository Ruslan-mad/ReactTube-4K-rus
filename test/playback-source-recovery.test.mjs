import assert from "node:assert/strict";
import {Buffer} from "node:buffer";
import {readFileSync} from "node:fs";
import test from "node:test";
import ts from "typescript";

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
