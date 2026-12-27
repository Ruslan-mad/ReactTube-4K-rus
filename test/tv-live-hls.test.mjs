import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import test from "node:test";

const {AbortController, URL, TextDecoder} = globalThis;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "../../modules/media-server") {
      return {
        url: "data:text/javascript,export%20default%20undefined",
        shortCircuit: true,
      };
    }
    if (specifier === "./MediaServerLease") {
      return nextResolve("./MediaServerLease.ts", context);
    }
    return nextResolve(specifier, context);
  },
});

const {createTvLiveHls} = await import("../src/utils/TvLiveHls.ts");

function box(type, payload = new Uint8Array()) {
  const result = new Uint8Array(8 + payload.length);
  const view = new DataView(result.buffer);
  view.setUint32(0, result.length);
  result.set(
    [...type].map(char => char.charCodeAt(0)),
    4,
  );
  result.set(payload, 8);
  return result;
}

function join(...parts) {
  const result = new Uint8Array(
    parts.reduce((sum, part) => sum + part.length, 0),
  );
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

const init = join(box("ftyp", new Uint8Array([0, 0, 0, 0])), box("moov"));
const media = join(box("moof"), box("mdat", new Uint8Array([7, 8, 9])));

function makeServer({startGate} = {}) {
  const server = {
    starts: 0,
    stops: 0,
    texts: new Map(),
    prefixes: [],
    listeners: new Set(),
    replies: new Map(),
    waiters: new Map(),
    async startServer() {
      this.starts++;
      if (startGate) await startGate;
      return {port: 43210};
    },
    async stopServer() {
      this.stops++;
    },
    addListener(_event, listener) {
      this.listeners.add(listener);
      return {remove: () => this.listeners.delete(listener)};
    },
    registerText(path, body) {
      this.texts.set(path, body);
    },
    registerStreamPrefix(path) {
      this.prefixes.push(path);
    },
    unregisterPrefix(path) {
      this.prefixes = this.prefixes.filter(item => item !== path);
    },
    respondToSegment(id, bytes, type) {
      const reply = {bytes, type};
      this.replies.set(id, reply);
      this.waiters.get(id)?.(reply);
    },
    failSegment(id, status, message) {
      const reply = {status, message};
      this.replies.set(id, reply);
      this.waiters.get(id)?.(reply);
    },
    request(path, id) {
      for (const listener of this.listeners) listener({requestId: id, path});
    },
    requestAndWait(path, id) {
      const result = new Promise(resolve => this.waiters.set(id, resolve));
      this.request(path, id);
      return result;
    },
  };
  return server;
}

function makeTrack(
  name,
  {
    head = 20,
    combined = false,
    targetDurationSec = 2,
    maxDvrDurationSec,
    firstAvailableSeq,
    codec,
    videoRange,
  } = {},
) {
  const calls = [];
  let latestHead = head;
  return {
    calls,
    setHead(sequence) {
      latestHead = sequence;
    },
    track: {
      codec: codec ?? (name === "video" ? "avc1.4d401f" : "mp4a.40.2"),
      bitrate: name === "video" ? 2000000 : 128000,
      width: name === "video" ? 1280 : undefined,
      height: name === "video" ? 720 : undefined,
      targetDurationSec,
      maxDvrDurationSec,
      firstAvailableSeq,
      videoRange,
      headSeq: head,
      async getHead() {
        return latestHead;
      },
      async getInit() {
        calls.push("init");
        return init;
      },
      async getSegment(sequence) {
        calls.push(sequence);
        assert.ok(sequence >= 1);
        return combined ? join(init, media) : media;
      },
    },
  };
}

function options(
  signal,
  video,
  audio,
  onStage = () => {},
  onRequest = () => {},
) {
  return {signal, video: video.track, audio: audio.track, onStage, onRequest};
}

function playlistPath(masterUri, name) {
  return new URL(masterUri).pathname.replace(
    "master.m3u8",
    `stream/${name}.m3u8`,
  );
}

test("builds a sliding local HLS window and splits embedded fMP4 init", async () => {
  const server = makeServer();
  const controller = new AbortController();
  const video = makeTrack("video", {combined: true});
  const audio = makeTrack("audio");
  const stages = [];
  const requests = [];
  const stream = await createTvLiveHls(
    options(
      controller.signal,
      video,
      audio,
      stage => stages.push(stage),
      request => requests.push(request),
    ),
    server,
  );
  assert.ok(stream);
  assert.equal(
    stream.masterUri,
    "http://127.0.0.1:43210" + new URL(stream.masterUri).pathname,
  );
  const masterPath = new URL(stream.masterUri).pathname;
  const master = server.texts.get(masterPath);
  assert.match(master, /#EXT-X-STREAM-INF/);
  const audioUri = /URI="([^"]+)"/.exec(master)?.[1];
  const videoUri = master.split("\n").find(line => line.endsWith("video.m3u8"));
  assert.equal(
    new URL(audioUri, stream.masterUri).href,
    `${new URL(stream.masterUri).origin}${masterPath.replace("master.m3u8", "stream/audio.m3u8")}`,
  );
  assert.equal(
    new URL(videoUri, stream.masterUri).href,
    `${new URL(stream.masterUri).origin}${masterPath.replace("master.m3u8", "stream/video.m3u8")}`,
  );
  const videoPath = playlistPath(stream.masterUri, "video");
  const playlistReply = await server.requestAndWait(videoPath, 20);
  const playlist = new TextDecoder().decode(playlistReply.bytes);
  assert.match(playlist, /#EXT-X-MEDIA-SEQUENCE:13/);
  assert.equal((playlist.match(/#EXTINF:/g) ?? []).length, 6);
  const root = masterPath.replace("/master.m3u8", "");
  const mapUri = /#EXT-X-MAP:URI="([^"]+)"/.exec(playlist)?.[1];
  const mediaUri = /^v\/18\.m4s$/m.exec(playlist)?.[0];
  const playlistUri = `http://127.0.0.1:43210${videoPath}`;
  assert.equal(new URL(mapUri, playlistUri).pathname, `${root}/stream/v/i.mp4`);
  assert.equal(
    new URL(mediaUri, playlistUri).pathname,
    `${root}/stream/v/18.m4s`,
  );
  assert.equal(video.calls[0], 18);
  assert.deepEqual(video.calls.slice(1), []);
  assert.deepEqual(audio.calls, [18, "init"]);
  assert.match(playlist, /v\/18\.m4s/);

  const initReply = await server.requestAndWait(`${root}/stream/v/i.mp4`, 1);
  assert.deepEqual(initReply, {bytes: init, type: "video/mp4"});
  const segmentReply = await server.requestAndWait(
    `${root}/stream/v/18.m4s`,
    2,
  );
  assert.equal(segmentReply.type, "video/iso.segment");
  assert.deepEqual([...segmentReply.bytes], [...media]);
  assert.deepEqual(requests, [
    {kind: "playlist", track: "video", success: true},
    {kind: "init", track: "video", success: true},
    {kind: "segment", track: "video", sequence: 18, success: true},
  ]);

  assert.deepEqual(stages, ["init", "window", "manifest", "ready"]);
  await stream.stop();
  assert.equal(server.stops, 1);
  assert.equal(server.listeners.size, 0);
});

test("does not stop a shared local server until the last live HLS stream ends", async () => {
  const server = makeServer();
  const one = new AbortController();
  const two = new AbortController();
  const first = await createTvLiveHls(
    options(one.signal, makeTrack("video"), makeTrack("audio")),
    server,
  );
  const second = await createTvLiveHls(
    options(two.signal, makeTrack("video"), makeTrack("audio")),
    server,
  );
  assert.ok(first && second);
  assert.equal(server.starts, 1);
  await first.stop();
  assert.equal(server.stops, 0);
  await second.stop();
  assert.equal(server.stops, 1);
});

test("refreshes the HLS media sequence as both live heads advance", async () => {
  const server = makeServer();
  const controller = new AbortController();
  const video = makeTrack("video");
  const audio = makeTrack("audio");
  const stream = await createTvLiveHls(
    options(controller.signal, video, audio),
    server,
  );
  assert.ok(stream);
  const videoPath = playlistPath(stream.masterUri, "video");
  const firstReply = await server.requestAndWait(videoPath, 30);
  assert.match(
    new TextDecoder().decode(firstReply.bytes),
    /#EXT-X-MEDIA-SEQUENCE:13/,
  );
  const unchangedReply = await server.requestAndWait(videoPath, 33);
  assert.strictEqual(unchangedReply.bytes, firstReply.bytes);
  video.setHead(24);
  audio.setHead(24);
  const advancedReply = await server.requestAndWait(videoPath, 31);
  const advanced = new TextDecoder().decode(advancedReply.bytes);
  assert.match(advanced, /#EXT-X-MEDIA-SEQUENCE:17/);
  assert.equal((advanced.match(/#EXTINF:/g) ?? []).length, 6);
  video.setHead(18);
  audio.setHead(18);
  const lateReply = await server.requestAndWait(videoPath, 32);
  assert.match(
    new TextDecoder().decode(lateReply.bytes),
    /#EXT-X-MEDIA-SEQUENCE:17/,
  );
  await stream.stop();
});

test("uses the complete 12-hour window for 2-second and 5-second segments", async () => {
  for (const targetDurationSec of [2, 5]) {
    const server = makeServer();
    const controller = new AbortController();
    const head = 30_000;
    const duration = 12 * 60 * 60;
    const video = makeTrack("video", {
      head,
      targetDurationSec,
      maxDvrDurationSec: duration,
      codec: "vp09.00.50.08",
      videoRange: "PQ",
    });
    const audio = makeTrack("audio", {
      head,
      targetDurationSec,
      maxDvrDurationSec: duration,
    });
    const stream = await createTvLiveHls(
      options(controller.signal, video, audio),
      server,
    );
    assert.ok(stream);
    const master = server.texts.get(new URL(stream.masterUri).pathname);
    assert.match(master, /CODECS="vp09\.00\.50\.08,mp4a\.40\.2"/);
    assert.match(master, /VIDEO-RANGE=PQ/);
    assert.deepEqual(video.calls, [head - 2, "init"]);
    assert.deepEqual(audio.calls, [head - 2, "init"]);
    const reply = await server.requestAndWait(
      playlistPath(stream.masterUri, "video"),
      40 + targetDurationSec,
    );
    const playlist = new TextDecoder().decode(reply.bytes);
    const totalSequences = Math.floor(duration / targetDurationSec);
    assert.match(
      playlist,
      new RegExp(`#EXT-X-MEDIA-SEQUENCE:${head - totalSequences + 1}`),
    );
    assert.equal(
      (playlist.match(/#EXTINF:/g) ?? []).length,
      totalSequences - 2,
    );
    assert.ok(playlist.length < 2_000_000);
    await stream.stop();
  }
});

test("starts at the later source boundary and clamps fresh broadcasts to sequence one", async () => {
  const server = makeServer();
  const controller = new AbortController();
  const video = makeTrack("video", {
    head: 40,
    maxDvrDurationSec: 12 * 60 * 60,
    firstAvailableSeq: 1,
  });
  const audio = makeTrack("audio", {
    head: 40,
    maxDvrDurationSec: 12 * 60 * 60,
    firstAvailableSeq: 25,
  });
  const stream = await createTvLiveHls(
    options(controller.signal, video, audio),
    server,
  );
  assert.ok(stream);
  const reply = await server.requestAndWait(
    playlistPath(stream.masterUri, "audio"),
    70,
  );
  const playlist = new TextDecoder().decode(reply.bytes);
  assert.match(playlist, /#EXT-X-MEDIA-SEQUENCE:25/);
  assert.equal((playlist.match(/#EXTINF:/g) ?? []).length, 14);
  await stream.stop();

  const freshServer = makeServer();
  const freshController = new AbortController();
  const freshVideo = makeTrack("video", {
    head: 12,
    maxDvrDurationSec: 12 * 60 * 60,
  });
  const freshAudio = makeTrack("audio", {
    head: 12,
    maxDvrDurationSec: 12 * 60 * 60,
  });
  const fresh = await createTvLiveHls(
    options(freshController.signal, freshVideo, freshAudio),
    freshServer,
  );
  assert.ok(fresh);
  const freshReply = await freshServer.requestAndWait(
    playlistPath(fresh.masterUri, "video"),
    71,
  );
  const freshPlaylist = new TextDecoder().decode(freshReply.bytes);
  assert.match(freshPlaylist, /#EXT-X-MEDIA-SEQUENCE:1/);
  assert.equal((freshPlaylist.match(/#EXTINF:/g) ?? []).length, 10);
  await fresh.stop();
});

test("releases a server lease when abort arrives during startServer", async () => {
  let releaseStart;
  const startGate = new Promise(resolve => {
    releaseStart = resolve;
  });
  const server = makeServer({startGate});
  const controller = new AbortController();
  const pending = createTvLiveHls(
    options(controller.signal, makeTrack("video"), makeTrack("audio")),
    server,
  );
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  releaseStart();
  assert.equal(await pending, undefined);
  assert.equal(server.starts, 1);
  assert.equal(server.stops, 1);
  assert.equal(server.listeners.size, 0);
});

test("rejects malformed or out-of-window segment requests", async () => {
  const server = makeServer();
  const controller = new AbortController();
  const stream = await createTvLiveHls(
    options(controller.signal, makeTrack("video"), makeTrack("audio")),
    server,
  );
  assert.ok(stream);
  const root = new URL(stream.masterUri).pathname.replace("/master.m3u8", "");
  server.request(`${root}/stream/v/999999999.m4s`, 10);
  assert.equal(server.replies.get(10).status, 404);
  server.request(`${root}/stream/v/nope.m4s`, 11);
  assert.equal(server.replies.get(11).status, 404);
  await stream.stop();
});

test("fails startup when an initialization segment is incomplete", async () => {
  const server = makeServer();
  const controller = new AbortController();
  const video = makeTrack("video");
  video.track.getSegment = async () => media;
  video.track.getInit = async () => box("ftyp");
  const stream = await createTvLiveHls(
    options(controller.signal, video, makeTrack("audio")),
    server,
  );
  assert.equal(stream, undefined);
  assert.equal(server.stops, 1);
});
