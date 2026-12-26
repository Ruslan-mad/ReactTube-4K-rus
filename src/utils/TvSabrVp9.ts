import {
  createResumeReader,
  segmentStartsMs,
  sequenceAt,
  type SabrResumeDiagnostic,
} from "./SabrResume.ts";
import {
  hlsMasterDataUri,
  isHdrVideoFormat,
  streamQualityTier,
} from "./VideoQuality.ts";
import {
  parseVp9WebmInit,
  remuxVp9Cluster,
  vp9Codec,
  vp9Mp4Init,
  type Vp9Track,
} from "./Vp9Webm.ts";
import type {Misc} from "./Youtube";
import type {PlaybackAttemptDiagnostic} from "./signedInPlayback";

type Container = "mp4" | "webm" | "other";

export interface SabrVp9Diagnostic {
  result: "unavailable" | "failed" | "ready" | "timeout";
  stage: "selection" | "open" | "init" | "first_segment" | "manifest" | "ready";
  itag?: number;
  width?: number;
  height?: number;
  fps?: number;
  container?: Container;
  initContainer?: Container;
  firstSegment?: "cluster" | "fmp4" | "other";
  schedule?: "cues" | "measured" | "sidx";
  segmentCount?: number;
  resume?: SabrResumeDiagnostic;
  codec?: string;
  videoRange?: Vp9Track["videoRange"];
  failure?: PlaybackAttemptDiagnostic;
}

export type SabrVp9Selection = {
  format: Misc.Format;
  track: Vp9Track;
  diagnostic: SabrVp9Diagnostic;
};

function range(format: Misc.Format): Vp9Track["videoRange"] | undefined {
  if (!isHdrVideoFormat(format)) return "SDR";
  const transfer = String(
    format.color_info?.transfer_characteristics ?? "",
  ).toUpperCase();
  if (/^(18|HLG|ARIB_STD_B67)$/.test(transfer)) return "HLG";
  if (/^(16|PQ|SMPTEST2084|SMPTE_ST_2084)$/.test(transfer)) return "PQ";
}

/** Rank quality tiers before frame rate. Unknown HDR transfer functions are unsafe. */
export function selectSabrVp9(
  formats: readonly Misc.Format[],
  tier: number,
  allowHdr: boolean,
  diagnostic: SabrVp9Diagnostic,
): SabrVp9Selection | undefined {
  const candidates = formats.flatMap(format => {
    const {width, height, fps, mime_type: mime} = format;
    if (
      !format.has_video ||
      format.has_audio ||
      format.drm_families?.length ||
      !width ||
      !height ||
      !fps ||
      fps > 60 ||
      width > 4096 ||
      height > 4096 ||
      !/^video\/(webm|mp4);\s*codecs="(?:vp9|vp09)(?:\.|")/i.test(mime)
    )
      return [];
    const resolution = streamQualityTier(width, height);
    if (resolution < 1440 || resolution > Math.min(tier, 2160)) return [];
    const videoRange = range(format);
    if (!videoRange || (videoRange !== "SDR" && !allowHdr)) return [];
    const preference = videoRange === "HLG" ? 2 : videoRange === "SDR" ? 1 : 0;
    return [
      {format, track: {width, height, fps, videoRange}, resolution, preference},
    ];
  });
  const selected = candidates.sort(
    (a, b) =>
      b.resolution - a.resolution ||
      b.preference - a.preference ||
      b.track.fps - a.track.fps,
  )[0];
  if (!selected) return undefined;
  const {format, track} = selected;
  Object.assign(diagnostic, {
    ...track,
    itag: format.itag,
    codec: vp9Codec(track),
    container: format.mime_type.startsWith("video/webm") ? "webm" : "mp4",
  });
  return {format, track, diagnostic};
}

type Format = {
  key: string;
  itag: number;
  duration_ms: number;
  total_segments: number;
  is_video: boolean;
};
type Source = {
  formats: readonly Format[];
  getInit: (key: string) => Promise<Uint8Array>;
  getSegment: (key: string, sequence: number) => Promise<Uint8Array>;
  seek: (timeMs: number) => void;
};

function check(value: unknown): asserts value {
  if (!value) throw new Error("Unsupported SABR VP9 segment");
}

function containsAtom(data: Uint8Array, name: string, limit = 16384) {
  for (let i = 4; i <= Math.min(data.length - 4, limit); i++)
    if (
      data[i] === name.charCodeAt(0) &&
      data[i + 1] === name.charCodeAt(1) &&
      data[i + 2] === name.charCodeAt(2) &&
      data[i + 3] === name.charCodeAt(3)
    )
      return true;
  return false;
}

function schedule(starts: number[], total: number) {
  return starts.map((start, i) => {
    const duration = (starts[i + 1] ?? total) - start;
    check(duration > 0 && Number.isFinite(duration));
    return duration / 1000;
  });
}

function media(base: string, key: string, durations: number[]) {
  const prefix = base + "/seg/" + encodeURIComponent(key);
  const target = durations.reduce(
    (max, duration) => Math.max(max, duration),
    0,
  );
  check(Number.isFinite(target) && target > 0);
  return [
    "#EXTM3U",
    "#EXT-X-VERSION:7",
    "#EXT-X-PLAYLIST-TYPE:VOD",
    "#EXT-X-TARGETDURATION:" + Math.ceil(target),
    "#EXT-X-MEDIA-SEQUENCE:1",
    `#EXT-X-MAP:URI="${prefix}/init.mp4"`,
    ...durations.map(
      (duration, i) =>
        `#EXTINF:${duration.toFixed(6)},\n${prefix}/${i + 1}.m4s`,
    ),
    "#EXT-X-ENDLIST",
    "",
  ].join("\n");
}

/** Retain SABR's original AAC, and repack only WebM video clusters. */
export async function prepareSabrVp9Media(
  choice: SabrVp9Selection,
  audio: Misc.Format,
  source: Source,
  index: Record<string, {durations: number[]}>,
  signal?: AbortSignal,
) {
  const {format, track, diagnostic} = choice;
  diagnostic.stage = "init";
  const video = source.formats.find(
    item => item.is_video && item.itag === format.itag,
  );
  const sound = source.formats.find(
    item => !item.is_video && item.itag === audio.itag,
  );
  check(
    video &&
      sound &&
      video.duration_ms > 0 &&
      video.total_segments > 0 &&
      video.total_segments <= 100000,
  );
  const audioDurations = index[sound.key]?.durations;
  check(
    audioDurations?.length &&
      audioDurations.every(value => Number.isFinite(value) && value > 0),
  );
  const audioDuration =
    audioDurations.reduce((sum, value) => sum + value, 0) * 1000;
  check(Math.abs(audioDuration - video.duration_ms) < 2000);
  const init = await source.getInit(video.key);
  diagnostic.initContainer =
    init[0] === 0x1a && init[1] === 0x45 && init[2] === 0xdf && init[3] === 0xa3
      ? "webm"
      : containsAtom(init, "ftyp") && containsAtom(init, "vp09")
        ? "mp4"
        : "other";
  check(diagnostic.initContainer !== "other" && !signal?.aborted);
  const webm =
    diagnostic.initContainer === "webm"
      ? parseVp9WebmInit(init, track)
      : undefined;
  const mp4Init = webm ? vp9Mp4Init(track) : init;
  diagnostic.stage = "first_segment";
  const {resume} = diagnostic;
  const preflightStarted = Date.now();
  const hasCues =
    webm?.starts.length === video.total_segments && webm.starts[0] === 0;
  const audioStarts = segmentStartsMs(audioDurations);
  const targetMs = Math.floor((resume?.requestedSeconds ?? 0) * 1000);
  const resumeStarts = resume
    ? hasCues
      ? webm.starts
      : segmentStartsMs(index[video.key]?.durations ?? [])
    : undefined;
  if (resumeStarts) check(resumeStarts.length === video.total_segments);
  const videoSequence = resumeStarts ? sequenceAt(resumeStarts, targetMs) : 1;
  const audioSequence = sequenceAt(audioStarts, targetMs);
  const read = createResumeReader(source, resume?.initialMs ?? 0);
  let primedAudio: Uint8Array | undefined;
  let first: Uint8Array;
  if (resume && resumeStarts) {
    const videoStartMs = resumeStarts[videoSequence - 1];
    const audioStartMs = audioStarts[audioSequence - 1];
    Object.assign(resume, {
      videoSequence,
      videoStartMs,
      audioSequence,
      audioStartMs,
    });
    [first, primedAudio] = await Promise.all([
      read(video.key, videoSequence, videoStartMs),
      read(sound.key, audioSequence, audioStartMs),
    ]);
  } else {
    first = await source.getSegment(video.key, 1);
  }
  diagnostic.firstSegment =
    first[0] === 0x1f &&
    first[1] === 0x43 &&
    first[2] === 0xb6 &&
    first[3] === 0x75
      ? "cluster"
      : containsAtom(first, "moof") && containsAtom(first, "mdat")
        ? "fmp4"
        : "other";
  check(
    !signal?.aborted && diagnostic.firstSegment === (webm ? "cluster" : "fmp4"),
  );
  let durations: number[];
  let firstVideo: Uint8Array | undefined;
  if (webm) {
    const remux = remuxVp9Cluster(
      first,
      webm,
      videoSequence,
      track.fps,
      hasCues ? (webm.starts[videoSequence] ?? video.duration_ms) : undefined,
    );
    if (hasCues || videoSequence === 1)
      check(Math.abs(remux.start - (webm.starts[videoSequence - 1] ?? 0)) <= 1);
    firstVideo = remux.data;
    const starts = hasCues
      ? webm.starts
      : (resumeStarts ??
        Array.from({length: video.total_segments}, (_, i) => i * remux.end));
    if (
      !hasCues &&
      !resumeStarts &&
      (starts[starts.length - 1] >= video.duration_ms ||
        video.duration_ms - starts[starts.length - 1] > remux.end * 1.1)
    ) {
      // Variable GOPs without Cues still carry absolute presentation timestamps.
      for (let i = 1; i < starts.length; i++)
        starts[i] = Math.round((i * video.duration_ms) / starts.length);
    }
    durations = schedule(starts, video.duration_ms);
    diagnostic.schedule = hasCues ? "cues" : "measured";
  } else {
    durations = index[video.key]?.durations;
    check(durations?.length === video.total_segments);
    firstVideo = first;
    diagnostic.schedule = "sidx";
  }
  diagnostic.segmentCount = durations.length;
  diagnostic.stage = "manifest";
  if (resume) resume.preflightMs = Math.max(0, Date.now() - preflightStarted);
  const startsByKey = new Map([
    [video.key, segmentStartsMs(durations)],
    [sound.key, audioStarts],
  ]);
  const pendingFragments = new Map<number, Promise<Uint8Array>>();
  return {
    manifest(base: string) {
      const master = [
        "#EXTM3U",
        "#EXT-X-VERSION:7",
        "#EXT-X-INDEPENDENT-SEGMENTS",
        `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Audio",DEFAULT=YES,AUTOSELECT=YES,URI="${base}/audio.m3u8"`,
        `#EXT-X-STREAM-INF:BANDWIDTH=${Math.ceil(format.bitrate + audio.bitrate)},RESOLUTION=${track.width}x${track.height},FRAME-RATE=${track.fps.toFixed(3)},CODECS="${vp9Codec(track)},mp4a.40.2",VIDEO-RANGE=${track.videoRange},AUDIO="audio"`,
        base + "/video.m3u8",
        "",
      ].join("\n");
      return {
        master,
        masterUri: hlsMasterDataUri(master),
        playlists: [
          {name: "video.m3u8", content: media(base, video.key, durations)},
          {name: "audio.m3u8", content: media(base, sound.key, audioDurations)},
        ],
      };
    },
    async getInit(key: string) {
      check(key === video.key || key === sound.key);
      return key === video.key ? mp4Init : source.getInit(key);
    },
    async getSegment(key: string, sequence: number) {
      const starts = startsByKey.get(key);
      check(starts && sequence >= 1 && sequence <= starts.length);
      const start = starts[sequence - 1];
      if (key === sound.key && sequence === audioSequence && primedAudio) {
        const payload = primedAudio;
        primedAudio = undefined;
        return payload;
      }
      if (key === video.key && sequence === videoSequence && firstVideo) {
        const payload = firstVideo;
        firstVideo = undefined;
        return payload;
      }
      const segmentEnd =
        key === sound.key
          ? (starts[sequence] ?? Math.round(audioDuration))
          : diagnostic.schedule === "measured"
            ? undefined
            : (starts[sequence] ?? video.duration_ms);
      if (key !== video.key || !webm)
        return read(key, sequence, start, segmentEnd);
      // Duplicate local requests share the remux as well as the SABR read.
      const existing = pendingFragments.get(sequence);
      if (existing) return existing;
      const fragment = read(key, sequence, start, segmentEnd).then(bytes => {
        const result = remuxVp9Cluster(
          bytes,
          webm,
          sequence,
          track.fps,
          segmentEnd,
        );
        if (diagnostic.schedule === "cues")
          check(Math.abs(result.start - start) <= 1);
        return result.data;
      });
      pendingFragments.set(sequence, fragment);
      try {
        return await fragment;
      } finally {
        pendingFragments.delete(sequence);
      }
    },
  };
}
