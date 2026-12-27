import {withPlaybackDeadline} from "./PlaybackDeadline.ts";
import type {LiveTrack, startTvLiveHls} from "./TvLiveHls";
import type {TvLiveCandidate} from "./TvLivePlayback";
import {prepareLiveVp9} from "./TvLiveVp9.ts";
import {selectSabrVp9} from "./TvSabrVp9.ts";
import {streamQualityTier} from "./VideoQuality.ts";
import {vp9Codec, type Vp9Track} from "./Vp9Webm.ts";
import type {Misc, Sabr} from "./Youtube";
import {pickSabrAudioFormats} from "./sabrAudioTracks.ts";

type Fragment = {
  elapsedMs?: number;
  headersMs?: number;
  bytes?: number;
  streamed?: boolean;
  timeout?: boolean;
  status?: number;
  headSeq?: number;
  kind:
    | "init"
    | "media"
    | "combined"
    | "mp4"
    | "ts"
    | "webm"
    | "other"
    | "empty"
    | "error";
  boxes?: string[];
  timescale?: number;
  hasTfdt?: boolean;
  hasTrun?: boolean;
  hasSidx?: boolean;
};

type Track = {
  codec?: string;
  container?: string;
  videoRange?: Vp9Track["videoRange"];
  transport?: "remux" | "fmp4";
  stage?:
    | "url"
    | "head"
    | "head_zero"
    | "headers"
    | "media"
    | "init"
    | "ready"
    | "failed";
  urlMs?: number;
  headMs?: number;
  headStatus?: number;
  zeroStatus?: number;
  headerStatus?: number;
  itag: number;
  height?: number;
  targetDurationSec?: number;
  hasDvr: boolean;
  maxDvrDurationSec?: number;
  currentHeadSeq?: number;
  observedHeadSeq?: number;
  headUpdates?: number;
  headErrors?: number;
  lastHeadStatus?: number;
  headTicks?: number;
  segmentCount?: number;
  segmentErrors?: number;
  lastSeq?: number;
  lastStatus?: number;
  lastSegmentMs?: number;
  sinceStartMs?: number;
  lastHeadMs?: number;
  playlistRequests?: number;
  playerSegments?: number;
  playerErrors?: number;
  lastPlayerSeq?: number;
  init?: Fragment;
  media?: Fragment;
  headSeq?: number;
  mediaSeq?: number;
};

type Manifest = {
  status?: number;
  type: "dynamic" | "static" | "unknown";
  template: boolean;
  list: boolean;
  timeline: boolean;
  avc: boolean;
  aac: boolean;
  protected: boolean;
};

export interface TvLiveProbe {
  source: TvLiveCandidate["source"];
  maxHeight: number;
  maxDirectHeight: number;
  heights: number[];
  videoFormats: ReturnType<typeof videoFormat>[];
  vp9Result?:
    | "no_direct"
    | "quality"
    | "decoder"
    | "unsupported"
    | "pending"
    | "ready"
    | "failed"
    | "timeout"
    | "player_error";
  vp9Attempt?: Track;
  hlsStage?: "init" | "window" | "manifest" | "ready" | "failed";
  sabr?: {
    result: "pending" | "complete" | "error" | "timeout";
    status?: number;
    protection?: "pending" | "required" | "ok" | "unknown";
    formatCount?: number;
    initCount?: number;
    mediaCount?: number;
    firstSeq?: number;
    lastSeq?: number;
    streamed?: boolean;
  };
  result: "pending" | "complete" | "timeout" | "error";
  hasDash: boolean;
  hasSabrUrl: boolean;
  hasUstreamer: boolean;
  formatCount: number;
  avcCount: number;
  aacCount: number;
  directCount: number;
  cipherCount: number;
  protectedCount: number;
  mpd?: Manifest;
  video?: Track;
  audio?: Track;
}

function allowed(url?: string) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      !parsed.username &&
      !parsed.password &&
      !parsed.port &&
      /(^|\.)(googlevideo|youtube)\.com$/i.test(parsed.hostname)
    );
  } catch {
    return false;
  }
}

function protectedTrack(format: Misc.Format) {
  return !!(
    format.drm_families?.length ||
    format.drm_track_type ||
    format.fair_play_key_uri
  );
}

function number(value?: number) {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function head(response: Response) {
  const value = response.headers.get("X-Head-Seqnum");
  return value && /^\d+$/.test(value) ? number(Number(value)) : undefined;
}

// Inspect only box signatures, never retain a fragment or expose its payload.
function classify(data: Uint8Array, result: Fragment) {
  if (!data.length) return;
  if (data[0] === 0x47 && data[188] === 0x47) {
    result.kind = "ts";
    return;
  }
  if (
    (data[0] === 0x1a &&
      data[1] === 0x45 &&
      data[2] === 0xdf &&
      data[3] === 0xa3) ||
    (data[0] === 0x1f &&
      data[1] === 0x43 &&
      data[2] === 0xb6 &&
      data[3] === 0x75)
  ) {
    result.kind = "webm";
    return;
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const boxes = new Set<string>();
  const known = new Set([
    "ftyp",
    "styp",
    "sidx",
    "moov",
    "moof",
    "mdat",
    "emsg",
    "free",
    "prft",
    "ssix",
    "uuid",
    "lmsg",
  ]);
  result.boxes = [];
  const scan = (from: number, limit: number, depth: number) => {
    for (let i = from; i + 8 <= limit; ) {
      const size = view.getUint32(i);
      if (size < 8) break;
      const name = String.fromCharCode(
        data[i + 4],
        data[i + 5],
        data[i + 6],
        data[i + 7],
      );
      boxes.add(name);
      if (!depth && result.boxes!.length < 12)
        result.boxes!.push(known.has(name) ? name : "other");
      if ((name === "mdhd" || name === "sidx") && i + 12 <= limit) {
        const offset = i + (name === "sidx" ? 16 : data[i + 8] === 1 ? 28 : 20);
        if (offset + 4 <= Math.min(i + size, limit))
          result.timescale = view.getUint32(offset);
      }
      if (depth < 3 && ["moof", "traf", "moov", "trak", "mdia"].includes(name))
        scan(i + 8, Math.min(i + size, limit), depth + 1);
      i += size;
    }
  };
  scan(0, Math.min(data.length, 65536), 0);
  const init = boxes.has("moov");
  const media = boxes.has("moof") && boxes.has("mdat");
  result.kind = init
    ? media
      ? "combined"
      : "init"
    : media
      ? "media"
      : boxes.has("ftyp") || boxes.has("styp") || boxes.has("sidx")
        ? "mp4"
        : "other";
  result.hasTfdt = boxes.has("tfdt");
  result.hasTrun = boxes.has("trun");
  result.hasSidx = boxes.has("sidx");
}

async function manifest(url: string, signal: AbortSignal): Promise<Manifest> {
  const summary: Manifest = {
    type: "unknown",
    template: false,
    list: false,
    timeline: false,
    avc: false,
    aac: false,
    protected: false,
  };
  try {
    const response = await fetch(url, {
      signal,
      credentials: "omit",
      headers: {Range: "bytes=0-131071"},
    });
    summary.status = number(response.status);
    if (!response.ok) return summary;
    // Classification only. Never resolve or follow links found in XML.
    const xml = (await response.text()).slice(0, 131072);
    const root = /<(?:\w+:)?MPD\b[^>]*>/i.exec(xml)?.[0];
    if (!root) return summary;
    const type = /\btype\s*=\s*["'](dynamic|static)["']/i.exec(root)?.[1];
    summary.type =
      type === "dynamic" ? "dynamic" : type === "static" ? "static" : "unknown";
    summary.template = /<(?:\w+:)?SegmentTemplate\b/i.test(xml);
    summary.list = /<(?:\w+:)?SegmentList\b/i.test(xml);
    summary.timeline = /<(?:\w+:)?SegmentTimeline\b/i.test(xml);
    summary.protected = /<(?:\w+:)?ContentProtection\b/i.test(xml);
    summary.avc = /\bavc1\./i.test(xml);
    summary.aac = /\bmp4a\.40\./i.test(xml);
  } catch {
    // Network failures are reflected by the missing status, never an exception string.
  }
  return summary;
}

type LocalSource = NonNullable<Awaited<ReturnType<typeof startTvLiveHls>>>;
type LiveOptions = {
  now?: () => number;
  startHls?: typeof startTvLiveHls;
  maxHeight?: number;
  canDecodeVp9?: () => boolean;
  allowHdrVp9?: boolean;
  forceAvc?: boolean;
  sabr?: typeof Sabr.SabrStream;
  tvVersion?: string;
};

const elapsed = (since: number) => Math.max(0, Date.now() - since);

async function timed<T>(
  parent: AbortSignal,
  ms: number,
  work: (signal: AbortSignal) => Promise<T>,
  onTimeout?: () => void,
) {
  if (parent.aborted) throw new Error("Live playback cancelled");
  const task = new AbortController();
  const cancel = () => task.abort();
  parent.addEventListener("abort", cancel, {once: true});
  try {
    return await withPlaybackDeadline(work(task.signal), ms, () => {
      onTimeout?.();
      cancel();
    });
  } finally {
    parent.removeEventListener("abort", cancel);
    cancel();
  }
}

async function fragment(
  url: string,
  signal: AbortSignal,
  headers: Record<string, string>,
  diagnostic?: Fragment,
  inspectBoxes = true,
  limits = {maxBytes: 12 * 1024 * 1024, timeoutMs: 4000},
) {
  const started = Date.now();
  const result = diagnostic ?? {kind: "error"};
  try {
    return await timed(
      signal,
      limits.timeoutMs,
      async requestSignal => {
        const response = await fetch(url, {
          headers,
          credentials: "omit",
          signal: requestSignal,
        });
        result.status = number(response.status);
        result.headSeq = head(response);
        result.headersMs = elapsed(started);
        if (!response.ok) throw new Error("Live media unavailable");
        // Expo fetch publishes headers before the body is complete. Older RN
        // builds expose only a buffered arrayBuffer. Both paths are bounded.
        const reader = response.body?.getReader?.();
        result.streamed = !!reader;
        let data: Uint8Array;
        if (reader) {
          const chunks: Uint8Array[] = [];
          let size = 0;
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            size += chunk.value.byteLength;
            result.bytes = size;
            if (size > limits.maxBytes || requestSignal.aborted)
              throw new Error("Invalid live fragment");
            chunks.push(chunk.value);
          }
          data = new Uint8Array(size);
          let offset = 0;
          for (const chunk of chunks) {
            data.set(chunk, offset);
            offset += chunk.length;
          }
        } else data = new Uint8Array(await response.arrayBuffer());
        if (data.length > limits.maxBytes || requestSignal.aborted)
          throw new Error("Invalid live fragment");
        result.bytes = data.length;
        result.kind = "empty";
        if (diagnostic && inspectBoxes) classify(data, result);
        return data;
      },
      () => {
        result.timeout = true;
      },
    );
  } finally {
    result.elapsedMs = elapsed(started);
  }
}

async function openTrack(
  format: Misc.Format,
  track: Track,
  info: TvLiveCandidate["info"],
  signal: AbortSignal,
  headers: Record<string, string>,
  now: () => number,
  onTick: () => void,
  vp9?: Vp9Track,
): Promise<LiveTrack | undefined> {
  track.stage = "url";
  const started = Date.now();
  const player = info.actions?.session?.player;
  const url = player
    ? await withPlaybackDeadline(format.decipher(player), 1600, () => {}).catch(
        () => undefined,
      )
    : format.url;
  track.urlMs = elapsed(started);
  if (!url || !allowed(url) || signal.aborted) return;
  const parsed = new URL(url);
  if (parsed.searchParams.has("sq") || parsed.hash) return;
  const base = url + (parsed.search ? "&" : "?");
  const prefix = base + "sq=";
  const initialHead = async () => {
    const before = Date.now();
    // sq=0 can be far outside the DVR window. Read only response headers
    // until the server has given us its current sequence.
    const requests = [
      {stage: "head", url, method: "HEAD", status: "headStatus"},
      {
        stage: "head_zero",
        url: base + "rn=0&sq=0",
        method: "HEAD",
        status: "zeroStatus",
      },
      {
        stage: "headers",
        url: prefix + "0",
        method: "GET",
        status: "headerStatus",
      },
    ] as const;
    for (const request of requests) {
      if (signal.aborted) break;
      track.stage = request.stage;
      const response = await timed(signal, 1600, async requestSignal => {
        const reply = await fetch(request.url, {
          method: request.method,
          signal: requestSignal,
          headers: {...headers, "Cache-Control": "no-cache"},
          credentials: "omit",
        });
        return {status: reply.status, head: head(reply), ok: reply.ok};
      }).catch(() => undefined);
      track.headMs = elapsed(before);
      if (!response) continue;
      track[request.status] = number(response.status);
      if (response.status === 401 || response.status === 403) break;
      if (
        response.head !== undefined &&
        (response.ok || response.status === 404 || response.status === 410)
      ) {
        return response.head;
      }
    }
    throw new Error("Live edge unavailable");
  };
  track.headSeq = await initialHead().catch(() => undefined);
  if (track.headSeq === undefined || track.headSeq < 3 || signal.aborted)
    return;
  const codec = vp9
    ? vp9Codec(vp9)
    : /codecs="(avc1\.[a-f\d]{6}|mp4a\.40\.(?:2|5|29))"/i.exec(
        format.mime_type,
      )?.[1];
  if (!codec) return;
  track.codec = codec;
  if (vp9) track.videoRange = vp9.videoRange;
  // HEAD sq=0 may be cached for the whole broadcast. Advance locally
  // between fresh live-edge observations, never rewinding on DVR reads.
  const targetDurationSec = Math.max(1, track.targetDurationSec ?? 2);
  const durationMs = targetDurationSec * 1000;
  // A five-second UHD fragment can exceed the old 12 MiB AVC budget.
  // Allow a bitrate burst, with a hard memory cap even on buffered RN fetch.
  const limits = vp9
    ? {
        maxBytes: Math.min(
          32 * 1024 * 1024,
          Math.max(
            12 * 1024 * 1024,
            Math.ceil(((number(format.bitrate) ?? 0) * targetDurationSec) / 4),
          ),
        ),
        timeoutMs: Math.max(4000, Math.min(8000, durationMs + 1500)),
      }
    : undefined;
  const start = now();
  let anchorTime = start;
  let anchorSeq = track.headSeq;
  let current = track.headSeq;
  let lastCheck = start;
  let checking = false;
  let requestNumber = 0;
  track.observedHeadSeq = current;
  track.currentHeadSeq = current;
  Object.assign(track, {
    headTicks: 0,
    headUpdates: 0,
    headErrors: 0,
    segmentCount: 0,
    segmentErrors: 0,
    playlistRequests: 0,
    playerSegments: 0,
    playerErrors: 0,
  });
  const clockHead = (time: number) =>
    anchorSeq + Math.floor(Math.max(0, time - anchorTime) / durationMs);
  const observe = (seq: number | undefined) => {
    if (signal.aborted || seq === undefined || seq <= track.observedHeadSeq!)
      return;
    const time = now();
    track.observedHeadSeq = seq;
    track.headUpdates!++;
    track.lastHeadMs = Math.round(time - start);
    if (seq !== clockHead(time)) {
      anchorTime = time;
      anchorSeq = seq;
    }
    current = Math.max(current, seq);
    track.currentHeadSeq = current;
  };
  const refresh = async () => {
    try {
      // Keep the successful endpoint. For DVR-only headers advance the
      // request number so a cached sq=0 cannot pin the live window.
      const checkUrl =
        track.zeroStatus === 200
          ? base + "rn=" + ++requestNumber + "&sq=0"
          : track.headStatus === 200
            ? url
            : prefix + Math.max(1, current - 2);
      const reply = await timed(signal, 1600, async child => {
        const response = await fetch(checkUrl, {
          method: "HEAD",
          headers: {...headers, "Cache-Control": "no-cache"},
          credentials: "omit",
          signal: child,
        });
        track.lastHeadStatus = number(response.status);
        if (!response.ok) return;
        return head(response);
      });
      if (reply === undefined) track.headErrors!++;
      else observe(reply);
    } catch {
      if (!signal.aborted) track.headErrors!++;
    } finally {
      checking = false;
    }
  };
  const getHead = async () => {
    if (signal.aborted) throw new Error("Live playback cancelled");
    const time = now();
    track.sinceStartMs = Math.round(Math.max(0, time - start));
    track.headTicks!++;
    current = Math.max(current, clockHead(time));
    track.currentHeadSeq = current;
    if (!checking && time - lastCheck >= Math.max(durationMs * 3, 12000)) {
      lastCheck = time;
      checking = true;
      refresh().catch(() => {});
    }
    onTick();
    return current;
  };
  const pending = new Map<number, Promise<Uint8Array>>();
  let first: Promise<Uint8Array> | undefined;
  const readSegment = async (seq: number, initial: boolean) => {
    const sample: Fragment = {kind: "error"};
    if (initial) track.media = sample;
    try {
      const data = await fragment(
        prefix + seq,
        signal,
        headers,
        sample,
        initial,
        limits,
      );
      if (!data.length) throw new Error("Empty live segment");
      observe(sample.headSeq);
      track.segmentCount!++;
      return data;
    } catch (error) {
      if (!signal.aborted) track.segmentErrors!++;
      throw error;
    } finally {
      track.lastSeq = seq;
      track.lastStatus = sample.status;
      track.lastSegmentMs = Math.round(Math.max(0, now() - start));
      pending.delete(seq);
      onTick();
    }
  };
  const getSegment = (seq: number) => {
    // Promise.all must still observe the other track if a fetch cancels synchronously.
    if (!Number.isSafeInteger(seq) || seq < 1 || signal.aborted)
      return Promise.reject(new Error("Invalid live sequence"));
    if (!first) {
      track.stage = "media";
      track.mediaSeq = seq;
      first = readSegment(seq, true);
    }
    if (seq === track.mediaSeq) return first;
    const existing = pending.get(seq);
    if (existing) return existing;
    const operation = readSegment(seq, false);
    pending.set(seq, operation);
    return operation;
  };
  let init: Promise<Uint8Array> | undefined;
  const getInit = () => {
    if (!init) {
      track.stage = "init";
      track.init = {kind: "error"};
      init = fragment(prefix + "0", signal, headers, track.init);
    }
    return init;
  };
  return {
    codec,
    bitrate: format.bitrate,
    width: format.width,
    height: format.height,
    targetDurationSec,
    maxDvrDurationSec: track.maxDvrDurationSec,
    headSeq: track.headSeq,
    getHead,
    getInit,
    getSegment,
  };
}

function videoFormat(format: Misc.Format) {
  const mime = format.mime_type ?? "";
  const codec = /codecs="avc1/i.test(mime)
    ? "avc"
    : /codecs="vp0?9/i.test(mime)
      ? "vp9"
      : /codecs="av01/i.test(mime)
        ? "av1"
        : /codecs="(?:hev1|hvc1)/i.test(mime)
          ? "hevc"
          : "other";
  const container = /^video\/webm;/i.test(mime)
    ? "webm"
    : /^video\/mp4;/i.test(mime)
      ? "mp4"
      : "other";
  return {
    itag: number(format.itag) ?? 0,
    width: number(format.width),
    height: number(format.height),
    fps: number(format.fps),
    codec,
    container,
    direct: !protectedTrack(format) && allowed(format.url),
  };
}

function select(
  info: TvLiveCandidate["info"],
  maxHeight: number,
  direct: boolean,
  allowHdr = false,
) {
  const formats = info.streaming_data?.adaptive_formats ?? [];
  const clear = formats.filter(f => !protectedTrack(f));
  const videos = clear.filter(
    f =>
      f.has_video &&
      !f.has_audio &&
      /^video\/mp4;\s*codecs="avc1\./i.test(f.mime_type),
  );
  const audios = clear.filter(
    f =>
      f.has_audio &&
      !f.has_video &&
      /^audio\/mp4;\s*codecs="mp4a\.40\.(2|5|29)"/i.test(f.mime_type),
  );
  const usable = (f: Misc.Format) => !direct || allowed(f.url);
  const video = videos
    .filter(
      f =>
        usable(f) && !!f.height && f.height <= maxHeight && (f.fps ?? 30) <= 60,
    )
    .sort(
      (a, b) =>
        (b.height ?? 0) - (a.height ?? 0) ||
        (b.fps ?? 0) - (a.fps ?? 0) ||
        b.bitrate - a.bitrate,
    )[0];
  const audio = pickSabrAudioFormats(audios.filter(usable))[0];
  const videoFormats = formats.filter(f => f.has_video).map(videoFormat);
  const heights = [
    ...new Set(videoFormats.map(f => f.height ?? 0).filter(Boolean)),
  ].sort((a, b) => a - b);
  const vp9 = selectSabrVp9(clear.filter(usable), maxHeight, allowHdr, {
    result: "unavailable",
    stage: "selection",
  });
  return {
    video,
    audio,
    vp9,
    summary: {
      maxHeight: Math.max(0, ...heights),
      maxDirectHeight: Math.max(
        0,
        ...videoFormats.filter(f => f.direct).map(f => f.height ?? 0),
      ),
      heights,
      videoFormats,
      formatCount: formats.length,
      avcCount: videos.length,
      aacCount: audios.length,
      cipherCount: clear.filter(f => f.cipher || f.signature_cipher).length,
      directCount: clear.filter(f => allowed(f.url)).length,
      protectedCount: formats.length - clear.length,
    },
  };
}

/** One normal TV SABR round trip only when direct live media was unavailable. */
async function checkSabr(
  info: TvLiveCandidate["info"],
  probe: TvLiveProbe,
  signal: AbortSignal,
  options: LiveOptions,
) {
  const Stream = options.sabr;
  const version = options.tvVersion;
  const config =
    info.player_config?.media_common_config?.media_ustreamer_request_config
      ?.video_playback_ustreamer_config;
  const url = info.streaming_data?.server_abr_streaming_url;
  if (!Stream || !version || !url || !allowed(url) || !config || signal.aborted)
    return;
  const {video, audio} = select(
    info,
    Math.min(options.maxHeight ?? 1080, 1080),
    false,
  );
  if (!video || !audio) return;
  const state: NonNullable<TvLiveProbe["sabr"]> = {result: "pending"};
  probe.sabr = state;
  const id = (f: Misc.Format) => ({
    itag: f.itag,
    lastModified: Number(f.last_modified_ms ?? 0),
    xtags: f.xtags,
  });
  try {
    await timed(
      signal,
      3000,
      async requestSignal => {
        const streamingUrl =
          (await info.actions?.session?.player?.decipher(url)) ?? url;
        if (requestSignal.aborted || !allowed(streamingUrl)) return;
        const stream = new Stream({
          server_abr_streaming_url: streamingUrl,
          ustreamer_config: config,
          client_name: "TV",
          client_version: version,
          video_format_id: id(video),
          audio_format_id: id(audio),
          video_id: info.basic_info.id,
          fetch: async (input, init) => {
            const response = await fetch(input as Parameters<typeof fetch>[0], {
              ...(init as RequestInit),
              signal: requestSignal,
            });
            state.status = number(response.status);
            return response;
          },
        });
        const response = await stream.requestNext();
        state.protection = stream.protection_status;
        state.streamed = response.streamed;
        state.formatCount = response.formats.length;
        const sequences = response.segments
          .filter(segment => !segment.is_init)
          .map(segment => segment.sequence_number);
        state.initCount = response.segments.length - sequences.length;
        state.mediaCount = sequences.length;
        state.firstSeq = number(sequences[0]);
        state.lastSeq = number(sequences.at(-1));
        state.result = "complete";
      },
      () => {
        state.result = "timeout";
      },
    );
  } catch {
    if (state.result === "pending") state.result = "error";
  }
}

function describe(format: Misc.Format): Track {
  return {
    itag: number(format.itag) ?? 0,
    height: number(format.height),
    container: format.has_video ? videoFormat(format).container : undefined,
    targetDurationSec: number(Number(format.target_duration_sec)),
    hasDvr: !!format.max_dvr_duration_sec,
    maxDvrDurationSec: number(Number(format.max_dvr_duration_sec)),
  };
}

/** Run only after every remote HLS path failed for this active, authorized broadcast. */
export async function probeLiveSegments(
  candidates: readonly TvLiveCandidate[],
  id: string,
  signal: AbortSignal,
  report: (probes: TvLiveProbe[]) => void,
  headers: Record<string, string> = {},
  options: LiveOptions = {},
): Promise<
  (LocalSource & {candidate: TvLiveCandidate; vp9: boolean}) | undefined
> {
  if (signal.aborted) return;
  const cap = Math.min(2160, options.maxHeight ?? 2160);
  const sources = candidates.flatMap(candidate => {
    const {info, source} = candidate;
    const basic = info.basic_info;
    const data = info.streaming_data;
    if (
      !id ||
      basic?.id !== id ||
      !basic.is_live ||
      basic.is_post_live_dvr ||
      basic.is_upcoming ||
      info.playability_status?.status !== "OK" ||
      !data ||
      data.hls_manifest_url
    )
      return [];
    const {video, audio, summary, vp9} = select(
      info,
      cap,
      true,
      options.allowHdrVp9,
    );
    const probe: TvLiveProbe = {
      source,
      result: "pending",
      hasDash: !!data.dash_manifest_url,
      hasSabrUrl: !!data.server_abr_streaming_url,
      hasUstreamer:
        !!info.player_config?.media_common_config
          ?.media_ustreamer_request_config?.video_playback_ustreamer_config,
      ...summary,
    };
    if (summary.videoFormats.some(f => f.codec === "vp9")) {
      probe.vp9Result = options.forceAvc
        ? "player_error"
        : cap < 1440
          ? "quality"
          : !summary.videoFormats.some(f => f.codec === "vp9" && f.direct)
            ? "no_direct"
            : !vp9 || !audio
              ? "unsupported"
              : !options.canDecodeVp9?.()
                ? "decoder"
                : "pending";
    }
    return [
      {
        candidate,
        probe,
        video,
        audio,
        vp9: probe.vp9Result === "pending" ? vp9 : undefined,
      },
    ];
  });
  if (!sources.length) return;
  const probes = sources.map(s => s.probe);
  const update = () => {
    if (!signal.aborted) report(probes);
  };
  update();
  const pairs = sources
    .flatMap(({candidate, probe, video, audio, vp9}) => {
      if (!audio) return [];
      return [
        ...(vp9
          ? [{candidate, probe, video: vp9.format, audio, track: vp9.track}]
          : []),
        ...(video ? [{candidate, probe, video, audio, track: undefined}] : []),
      ];
    })
    .sort(
      (a, b) =>
        streamQualityTier(b.video.width, b.video.height) -
        streamQualityTier(a.video.width, a.video.height),
    );
  const attempts = [pairs.find(p => p.track), pairs.find(p => !p.track)].filter(
    p => p !== undefined,
  );
  for (const pair of attempts) {
    if (signal.aborted) return;
    const controller = new AbortController();
    const requestSignal = controller.signal;
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, {once: true});
    let live: LocalSource | undefined;
    const now = options.now ?? (() => globalThis.performance.now());
    let lastReport = now();
    const onTick = () => {
      if (!live || requestSignal.aborted || now() - lastReport < 3000) return;
      lastReport = now();
      update();
    };
    const prepare = async () => {
      const {probe, video, audio, candidate} = pair;
      probe.video = describe(video);
      if (pair.track) probe.vp9Attempt = probe.video;
      probe.audio = describe(audio);
      const [picture, sound] = await Promise.all([
        openTrack(
          video,
          probe.video,
          candidate.info,
          requestSignal,
          headers,
          now,
          onTick,
          pair.track,
        ),
        openTrack(
          audio,
          probe.audio,
          candidate.info,
          requestSignal,
          headers,
          now,
          onTick,
        ),
      ]);
      update();
      if (!picture || !sound || requestSignal.aborted) return;
      const seq = Math.min(picture.headSeq, sound.headSeq) - 2;
      const [first] = await Promise.all([
        picture.getSegment(seq),
        sound.getSegment(seq),
      ]);
      let prepared = picture;
      if (pair.track && !requestSignal.aborted) {
        const converted = await prepareLiveVp9(
          picture,
          pair.track,
          seq,
          first,
          probe.video.media?.kind,
        );
        prepared = converted.video;
        probe.video.transport = converted.transport;
      }
      update();
      if (requestSignal.aborted) return;
      if (!options.startHls) {
        await Promise.all([picture.getInit(), sound.getInit()]);
        return;
      }
      const source = await options.startHls({
        signal: requestSignal,
        video: prepared,
        audio: sound,
        onRequest: request => {
          if (requestSignal.aborted) return;
          const entry = probe[request.track];
          if (!entry) return;
          if (!request.success) entry.playerErrors!++;
          if (request.kind === "playlist") entry.playlistRequests!++;
          if (request.kind === "segment") {
            entry.playerSegments!++;
            entry.lastPlayerSeq = number(request.sequence);
          }
          onTick();
        },
        onStage: stage => {
          if (!live && !requestSignal.aborted) {
            probe.hlsStage = stage;
            update();
          }
        },
      });
      if (requestSignal.aborted) {
        await source?.stop();
        return;
      }
      if (source) {
        probe.video.stage = "ready";
        probe.audio.stage = "ready";
        live = source;
      }
    };
    try {
      await withPlaybackDeadline(
        prepare(),
        pair.track && attempts.length > 1 ? 8500 : 11000,
        abort,
      );
      for (const probe of probes) probe.result = "complete";
    } catch {
      for (const probe of probes)
        probe.result = requestSignal.aborted ? "timeout" : "error";
    }
    if (pair.track)
      pair.probe.vp9Result = live
        ? "ready"
        : requestSignal.aborted
          ? "timeout"
          : "failed";
    if (live && !signal.aborted) {
      update();
      const source = live as LocalSource;
      signal.removeEventListener("abort", abort);
      let stopped = false;
      const shutdown = () => {
        stop().catch(() => {});
      };
      const stop = async () => {
        if (stopped) return;
        stopped = true;
        signal.removeEventListener("abort", shutdown);
        abort();
        await source.stop();
      };
      signal.addEventListener("abort", shutdown, {once: true});
      return {
        masterUri: source.masterUri,
        stop,
        candidate: pair.candidate,
        vp9: !!pair.track,
      };
    }
    signal.removeEventListener("abort", abort);
    abort();
    update();
  }
  if (!attempts.length) {
    for (const probe of probes) probe.result = "complete";
    update();
  }
  // These optional diagnostics never run on a working live source.
  const tv = sources.find(
    s =>
      s.candidate.source === "tv" && s.probe.hasSabrUrl && s.probe.hasUstreamer,
  );
  const mpd = sources.find(s => s.probe.hasDash);
  if (!signal.aborted && (tv || mpd)) {
    const checks: Promise<void>[] = [];
    if (tv)
      checks.push(checkSabr(tv.candidate.info, tv.probe, signal, options));
    const url = mpd?.candidate.info.streaming_data?.dash_manifest_url;
    if (mpd && url && allowed(url))
      checks.push(
        timed(signal, 2500, async child => {
          mpd.probe.mpd = await manifest(url, child);
        }).catch(() => {}),
      );
    await Promise.all(checks);
    update();
  }
}
