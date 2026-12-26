import {
  collectGeneratedHlsIndexes,
  isAvcAacCandidate,
  type createIndexRequestGate,
  type GeneratedHlsIndexes,
} from "./GeneratedHlsFallback.ts";
import {withPlaybackDeadline} from "./PlaybackDeadline.ts";
import type {SabrPlaybackSource} from "./SabrPlayback";
import type {YTTV, Misc} from "./Youtube";
import {
  sanitizePlaybackAttemptFailures,
  type PlaybackAttemptDiagnostic,
} from "./signedInPlayback.ts";

export interface TvFallbackDiagnostic {
  result: "unavailable" | "generated" | "sabr" | "progressive" | "failed";
  indexedVideoCount: number;
  indexedAudioCount: number;
  duplicateCount: number;
  hasSabr: boolean;
  hasProgressive: boolean;
  generatedHlsIndexes?: GeneratedHlsIndexes;
  generatedHlsFailure?: PlaybackAttemptDiagnostic;
  sabrResult?: "ready" | "failed" | "timeout";
  sabrFailure?: PlaybackAttemptDiagnostic;
}

type FallbackSource = {
  diagnostic: TvFallbackDiagnostic;
  generated?: string;
  sabr?: SabrPlaybackSource;
  progressive?: string;
};

function failure(error: unknown) {
  return sanitizePlaybackAttemptFailures([{error: String(error)}])[0];
}

/** No new player requests. Only use the matching, already authorized TV response. */
export async function prepareTvPlaybackFallback(options: {
  info?: YTTV.VideoInfo;
  videoId?: string;
  signal: AbortSignal;
  gate: ReturnType<typeof createIndexRequestGate>;
  progressiveFormat?: Misc.Format;
  generate: (
    info: YTTV.VideoInfo,
    signal: AbortSignal,
    onIndex: ReturnType<typeof collectGeneratedHlsIndexes>["record"],
    onFailure: (error: unknown) => void,
  ) => Promise<string | undefined>;
  sabr: (
    info: YTTV.VideoInfo,
    signal: AbortSignal,
    onFailure: (error: unknown) => void,
  ) => Promise<SabrPlaybackSource | undefined>;
  sabrTimeoutMs?: number;
}): Promise<FallbackSource> {
  const {info, videoId, signal, gate, progressiveFormat} = options;
  const diagnostic: TvFallbackDiagnostic = {
    result: "unavailable",
    indexedVideoCount: 0,
    indexedAudioCount: 0,
    duplicateCount: 0,
    hasSabr: false,
    hasProgressive: false,
  };
  const output: FallbackSource = {diagnostic};
  if (
    !info ||
    !videoId ||
    info.basic_info.id !== videoId ||
    info.playability_status?.status !== "OK" ||
    signal.aborted ||
    info.basic_info.is_live ||
    info.basic_info.is_post_live_dvr
  )
    return output;

  const streaming = info.streaming_data;
  const formats = (streaming?.adaptive_formats ?? []).filter(isAvcAacCandidate);
  diagnostic.indexedVideoCount = formats.filter(
    format => format.has_video,
  ).length;
  diagnostic.indexedAudioCount = formats.filter(
    format => format.has_audio,
  ).length;
  diagnostic.hasSabr =
    !!streaming?.server_abr_streaming_url &&
    !!info.player_config?.media_common_config?.media_ustreamer_request_config
      ?.video_playback_ustreamer_config;
  const progressive =
    progressiveFormat &&
    streaming?.formats?.includes(progressiveFormat) &&
    !progressiveFormat.drm_families?.length &&
    /^video\/mp4;.*avc1\./i.test(progressiveFormat.mime_type)
      ? progressiveFormat
      : undefined;
  diagnostic.hasProgressive = !!progressive;
  if (progressive) {
    try {
      const uri = await progressive.decipher(info.actions.session.player);
      if (/^https:\/\//i.test(uri)) output.progressive = uri;
    } catch {
      // A broken muxed format must not prevent independent HLS preparation.
    }
  }
  if (signal.aborted) return output;
  const before = gate.duplicateCount;
  if (diagnostic.indexedVideoCount && diagnostic.indexedAudioCount) {
    const indexes = collectGeneratedHlsIndexes();
    diagnostic.generatedHlsIndexes = indexes.summary;
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, {once: true});
    try {
      output.generated = await withPlaybackDeadline(
        options.generate(info, controller.signal, indexes.record, error => {
          diagnostic.generatedHlsFailure = failure(error);
        }),
        5000,
        abort,
        "TV index timeout",
      );
    } catch (error) {
      diagnostic.generatedHlsFailure = failure(error);
    } finally {
      signal.removeEventListener("abort", abort);
    }
    diagnostic.duplicateCount = gate.duplicateCount - before;
  }
  if (signal.aborted) return output;
  if (output.generated) {
    diagnostic.result = "generated";
    return output;
  }
  if (diagnostic.hasSabr) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, {once: true});
    try {
      const operation = options
        .sabr(info, controller.signal, error => {
          diagnostic.sabrFailure = failure(error);
        })
        .then(async source => {
          if (!controller.signal.aborted) return source;
          await source?.stop().catch(() => {});
          return undefined;
        });
      output.sabr = await withPlaybackDeadline(
        operation,
        options.sabrTimeoutMs ?? 5500,
        abort,
        "TV SABR timeout",
      );
      diagnostic.sabrResult = output.sabr ? "ready" : "failed";
    } catch (error) {
      diagnostic.sabrResult = controller.signal.aborted ? "timeout" : "failed";
      diagnostic.sabrFailure = failure(error);
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
  diagnostic.result = output.sabr
    ? "sabr"
    : output.progressive
      ? "progressive"
      : "failed";
  return output;
}
