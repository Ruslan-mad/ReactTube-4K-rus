import {acquireMediaServerLease} from "./MediaServerLease";
import type {MediaServerLeaseHost} from "./MediaServerLease";
import MediaServer from "../../modules/media-server";

export type LiveTrack = {
  codec: string;
  bitrate: number;
  width?: number;
  height?: number;
  targetDurationSec: number;
  maxDvrDurationSec?: number;
  firstAvailableSeq?: number;
  videoRange?: "SDR" | "PQ" | "HLG";
  headSeq: number;
  getHead: () => Promise<number>;
  getInit: () => Promise<Uint8Array>;
  getSegment: (sequence: number) => Promise<Uint8Array>;
};

export type TvLiveHlsOptions = {
  signal: AbortSignal;
  video: LiveTrack;
  audio: LiveTrack;
  onStage?: (
    stage: "init" | "window" | "manifest" | "ready" | "failed",
  ) => void;
  onRequest?: (request: {
    kind: "playlist" | "segment" | "init";
    track: "video" | "audio";
    sequence?: number;
    success: boolean;
  }) => void;
};

type SegmentRequest = {requestId: number; path: string};
type Server = MediaServerLeaseHost & {
  addListener: (
    event: "onSegmentRequest",
    listener: (event: SegmentRequest) => void,
  ) => {remove: () => void};
  registerText: (path: string, body: string, contentType: string) => void;
  registerStreamPrefix: (prefix: string) => void;
  unregisterPrefix?: (prefix: string) => void;
  respondToSegment: (
    requestId: number,
    data: Uint8Array,
    contentType: string,
  ) => void;
  failSegment: (requestId: number, status: number, message: string) => void;
};

type TrackState = {
  track: LiveTrack;
  name: "video" | "audio";
  init?: Uint8Array;
  cachedSequence?: number;
  cachedSegment?: Uint8Array;
};

const HLS_TYPE = "application/vnd.apple.mpegurl";
const SEGMENT_TYPE = "video/iso.segment";
const INIT_TYPE = "video/mp4";
const WINDOW_SEGMENTS = 6;
const HEAD_SAFETY_SEGMENTS = 2;

function randomToken(): string {
  return Math.random().toString(36).slice(2, 12);
}

function boxAt(bytes: Uint8Array, offset: number) {
  if (offset + 8 > bytes.length) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size32 = view.getUint32(offset);
  const type = String.fromCharCode(
    bytes[offset + 4],
    bytes[offset + 5],
    bytes[offset + 6],
    bytes[offset + 7],
  );
  let size = size32;
  let headerSize = 8;
  if (size32 === 1) {
    if (offset + 16 > bytes.length) return undefined;
    const high = view.getUint32(offset + 8);
    const low = view.getUint32(offset + 12);
    size = high * 0x100000000 + low;
    headerSize = 16;
  } else if (size32 === 0) {
    size = bytes.length - offset;
  }
  if (size < headerSize || offset + size > bytes.length) return undefined;
  return {type, size};
}

function hasTopLevelBox(bytes: Uint8Array, wanted: string) {
  let offset = 0;
  while (offset < bytes.length) {
    const box = boxAt(bytes, offset);
    if (!box) return false;
    if (box.type === wanted) return true;
    offset += box.size;
  }
  return false;
}

function isValidInit(bytes: Uint8Array) {
  return hasTopLevelBox(bytes, "ftyp") && hasTopLevelBox(bytes, "moov");
}

/** Keep initialization boxes separate from the media fragment for EXT-X-MAP. */
function splitFragment(bytes: Uint8Array): {
  init?: Uint8Array;
  media: Uint8Array;
} {
  const initParts: Uint8Array[] = [];
  const mediaParts: Uint8Array[] = [];
  let offset = 0;
  let sawMoof = false;
  while (offset < bytes.length) {
    const box = boxAt(bytes, offset);
    if (!box) return {media: bytes};
    const part = bytes.subarray(offset, offset + box.size);
    if (box.type === "moof") sawMoof = true;
    if (box.type === "ftyp" || box.type === "moov") initParts.push(part);
    else mediaParts.push(part);
    offset += box.size;
  }
  if (
    !sawMoof ||
    !initParts.some(
      part => String.fromCharCode(...part.subarray(4, 8)) === "ftyp",
    ) ||
    !initParts.some(
      part => String.fromCharCode(...part.subarray(4, 8)) === "moov",
    )
  )
    return {media: bytes};
  const initLength = initParts.reduce((total, part) => total + part.length, 0);
  const init = new Uint8Array(initLength);
  let cursor = 0;
  for (const part of initParts) {
    init.set(part, cursor);
    cursor += part.length;
  }
  const mediaLength = mediaParts.reduce(
    (total, part) => total + part.length,
    0,
  );
  const media = new Uint8Array(mediaLength);
  cursor = 0;
  for (const part of mediaParts) {
    media.set(part, cursor);
    cursor += part.length;
  }
  return {init, media};
}

function mediaPlaylist(
  base: string,
  state: TrackState,
  first: number,
  last: number,
) {
  const target = Math.max(1, Math.ceil(state.track.targetDurationSec));
  const lines = [
    "#EXTM3U",
    "#EXT-X-VERSION:7",
    `#EXT-X-TARGETDURATION:${target}`,
    `#EXT-X-MEDIA-SEQUENCE:${first}`,
    `#EXT-X-MAP:URI="${state.name === "video" ? "v" : "a"}/i.mp4"`,
  ];
  for (let sequence = first; sequence <= last; sequence++) {
    lines.push(
      `#EXTINF:${state.track.targetDurationSec.toFixed(3)},`,
      `${state.name === "video" ? "v" : "a"}/${sequence}.m4s`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function masterManifest(base: string, video: LiveTrack, audio: LiveTrack) {
  const codecs = [video.codec, audio.codec].filter(Boolean).join(",");
  const quote = String.fromCharCode(34);
  const bandwidth = Math.max(1, Math.floor(video.bitrate + audio.bitrate));
  const resolution =
    video.width && video.height
      ? `,RESOLUTION=${video.width}x${video.height}`
      : "";
  const videoRange = video.videoRange ? `,VIDEO-RANGE=${video.videoRange}` : "";
  return [
    "#EXTM3U",
    "#EXT-X-VERSION:7",
    `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=${quote}live-audio${quote},NAME=${quote}Audio${quote},DEFAULT=YES,AUTOSELECT=YES,URI=${quote}stream/audio.m3u8${quote}`,
    `#EXT-X-STREAM-INF:BANDWIDTH=${bandwidth},CODECS="${codecs}"${resolution}${videoRange},AUDIO="live-audio"`,
    `${base}/stream/video.m3u8`,
    "",
  ].join("\n");
}

/** Injectable server form used by deterministic tests with synthetic MP4 boxes. */
export async function createTvLiveHls(
  options: TvLiveHlsOptions,
  server: Server,
): Promise<{masterUri: string; stop: () => Promise<void>} | undefined> {
  if (options.signal.aborted) return undefined;
  options.onStage?.("init");

  type Lease = Awaited<ReturnType<typeof acquireMediaServerLease>>;
  let lease: Lease | undefined;
  let leasePromise: Promise<Lease> | undefined;
  let subscription: {remove: () => void} | undefined;
  let stopped = false;
  let stopping: Promise<void> | undefined;
  let updating: Promise<void> | undefined;
  const root = `/tv-live/${randomToken()}`;
  const baseRef = {value: ""};
  const windowRef = {first: 0, last: -1};
  const playlists = new Map<"video" | "audio", Uint8Array>();
  const video: TrackState = {track: options.video, name: "video"};
  const audio: TrackState = {track: options.audio, name: "audio"};
  const tracks = [video, audio];

  const stop = () => {
    if (stopping) return stopping;
    stopped = true;
    subscription?.remove();
    server.unregisterPrefix?.(root);
    options.signal.removeEventListener("abort", onAbort);
    stopping = (async () => {
      const acquired = lease ?? (await leasePromise?.catch(() => undefined));
      await acquired?.release();
      lease = undefined;
      for (const state of tracks) {
        state.cachedSegment = undefined;
        state.init = undefined;
      }
    })();
    return stopping;
  };
  const onAbort = () => {
    stop().catch(() => undefined);
  };
  options.signal.addEventListener("abort", onAbort, {once: true});

  const reportRequest = (request: {
    kind: "playlist" | "segment" | "init";
    track: "video" | "audio";
    sequence?: number;
    success: boolean;
  }) => {
    try {
      options.onRequest?.(request);
    } catch {
      // Diagnostics must not interrupt a media response.
    }
  };

  const availableSequenceCount = (track: LiveTrack) => {
    const duration = track.maxDvrDurationSec;
    if (!Number.isFinite(duration) || (duration ?? 0) <= 0) {
      return WINDOW_SEGMENTS + HEAD_SAFETY_SEGMENTS;
    }
    const targetDuration = Math.max(0.1, track.targetDurationSec);
    return Math.max(1, Math.floor(duration! / targetDuration));
  };

  const installWindow = async (initial = false) => {
    if (stopped) return;
    const heads = await Promise.all(tracks.map(({track}) => track.getHead()));
    if (stopped) return;
    if (
      heads.some(head => !Number.isSafeInteger(head) || head < 0) ||
      tracks.some(
        ({track}) =>
          track.firstAvailableSeq !== undefined &&
          (!Number.isSafeInteger(track.firstAvailableSeq) ||
            track.firstAvailableSeq < 1),
      )
    ) {
      throw new Error("invalid live head sequence");
    }
    const rawHeads = heads.map((head, index) =>
      Math.max(head, tracks[index].track.headSeq),
    );
    const safeLast = Math.max(
      windowRef.last,
      1,
      Math.min(...rawHeads) - HEAD_SAFETY_SEGMENTS,
    );
    const firstCandidates = tracks.map(({track}, index) => {
      const byDuration = rawHeads[index] - availableSequenceCount(track) + 1;
      return Math.max(1, byDuration, track.firstAvailableSeq ?? 1);
    });
    const first = Math.min(
      safeLast,
      Math.max(windowRef.first, ...firstCandidates),
    );
    const boundsChanged =
      initial || first !== windowRef.first || safeLast !== windowRef.last;
    windowRef.first = first;
    windowRef.last = safeLast;
    if (initial) options.onStage?.("window");

    if (initial) {
      await Promise.all(
        tracks.map(async state => {
          const bytes = await state.track.getSegment(safeLast);
          if (stopped) return;
          const split = splitFragment(bytes);
          if (!hasTopLevelBox(split.media, "moof")) {
            throw new Error("live segment has no media fragment");
          }
          state.cachedSequence = safeLast;
          state.cachedSegment = split.media;
          state.init = split.init ?? (await state.track.getInit());
          if (!isValidInit(state.init)) {
            throw new Error("invalid initialization segment");
          }
        }),
      );
    }
    if (stopped || !boundsChanged) return;
    for (const state of tracks) {
      playlists.set(
        state.name,
        new TextEncoder().encode(
          mediaPlaylist(baseRef.value, state, first, safeLast),
        ),
      );
    }
    if (initial) options.onStage?.("manifest");
  };

  const refreshWindow = () => {
    if (!updating) {
      const current = installWindow();
      updating = current.finally(() => {
        updating = undefined;
      });
    }
    return updating;
  };

  try {
    leasePromise = acquireMediaServerLease(server);
    lease = await leasePromise;
    if (stopped || options.signal.aborted) {
      await stop();
      return undefined;
    }
    baseRef.value = `http://127.0.0.1:${lease.port}${root}`;
    subscription = server.addListener(
      "onSegmentRequest",
      ({requestId, path}) => {
        if (!path.startsWith(`${root}/stream/`)) return;
        const relative = path.slice(`${root}/stream/`.length);
        const playlistMatch = /^(video|audio)\.m3u8$/.exec(relative);
        if (playlistMatch) {
          const state = playlistMatch[1] === "video" ? video : audio;
          const answerPlaylist = async () => {
            try {
              if (stopped) throw new Error("live stream stopped");
              await refreshWindow();
              if (stopped) throw new Error("live stream stopped");
              const content = playlists.get(state.name);
              if (!content) throw new Error("live playlist unavailable");
              server.respondToSegment(requestId, content, HLS_TYPE);
              reportRequest({
                kind: "playlist",
                track: state.name,
                success: true,
              });
            } catch {
              server.failSegment(requestId, 404, "live playlist unavailable");
              reportRequest({
                kind: "playlist",
                track: state.name,
                success: false,
              });
            }
          };
          answerPlaylist().catch(() => undefined);
          return;
        }
        const match = /^(v|a)\/(i\.mp4|([0-9]+)\.m4s)$/.exec(relative);
        if (!match) {
          server.failSegment(requestId, 404, "unknown live segment");
          return;
        }
        const state = match[1] === "v" ? video : audio;
        const kind = match[2] === "i.mp4" ? "init" : "segment";
        const answer = async () => {
          if (stopped) {
            server.failSegment(requestId, 404, "live stream stopped");
            return;
          }
          if (kind === "init") {
            const init = state.init;
            if (!init) throw new Error("initialization segment unavailable");
            server.respondToSegment(requestId, init, INIT_TYPE);
            reportRequest({kind, track: state.name, success: true});
            return;
          }
          const sequence = Number(match[3]);
          if (
            !Number.isSafeInteger(sequence) ||
            sequence < Math.max(0, windowRef.first - 2) ||
            sequence > windowRef.last + HEAD_SAFETY_SEGMENTS
          ) {
            server.failSegment(requestId, 404, "segment outside live window");
            reportRequest({
              kind: "segment",
              track: state.name,
              sequence,
              success: false,
            });
            return;
          }
          const bytes =
            state.cachedSequence === sequence
              ? state.cachedSegment
              : await state.track.getSegment(sequence);
          if (!bytes || stopped) throw new Error("live segment unavailable");
          const split = splitFragment(bytes);
          if (!hasTopLevelBox(split.media, "moof")) {
            throw new Error("live segment has no media fragment");
          }
          if (split.init) state.init ??= split.init;
          server.respondToSegment(requestId, split.media, SEGMENT_TYPE);
          reportRequest({
            kind,
            track: state.name,
            sequence,
            success: true,
          });
        };
        answer().catch(() => {
          server.failSegment(requestId, 404, "live segment unavailable");
          reportRequest({kind, track: state.name, success: false});
        });
      },
    );
    server.registerStreamPrefix(`${root}/stream`);
    server.registerText(
      `${root}/master.m3u8`,
      masterManifest(baseRef.value, options.video, options.audio),
      HLS_TYPE,
    );
    await installWindow(true);
    if (stopped || options.signal.aborted) {
      await stop();
      return undefined;
    }
    options.onStage?.("ready");
    return {masterUri: `${baseRef.value}/master.m3u8`, stop};
  } catch {
    options.onStage?.("failed");
    await stop();
    return undefined;
  }
}

export function startTvLiveHls(
  options: TvLiveHlsOptions,
): Promise<{masterUri: string; stop: () => Promise<void>} | undefined> {
  if (!MediaServer || options.signal.aborted) return Promise.resolve(undefined);
  return createTvLiveHls(options, MediaServer as unknown as Server);
}
