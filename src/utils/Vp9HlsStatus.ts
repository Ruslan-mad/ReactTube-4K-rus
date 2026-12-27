import {File, Paths} from "expo-file-system";

import MediaServer from "../../modules/media-server";

import type {GeneratedHlsIndexes} from "@/utils/GeneratedHlsFallback";
import type {summarizeTvInfo} from "@/utils/PlaybackMetadata";
import type {TvLiveDiagnostic} from "@/utils/TvLivePlayback";
import type {TvFallbackDiagnostic} from "@/utils/TvPlaybackFallback";
import type {SabrVp9Diagnostic} from "@/utils/TvSabrVp9";
import type {TvShortsStartup} from "@/utils/TvShortsPlayback";
import type {
  PlaybackAttemptDiagnostic,
  PlaybackDiagnosticCode,
} from "@/utils/signedInPlayback";

export interface AdaptiveFormatDiagnostic {
  itag: number;
  codec?: string;
  width?: number;
  height?: number;
  fps?: number;
  container: "mp4" | "webm" | "other";
  hasUrl: boolean;
  hasCipher: boolean;
  hasIndexRange: boolean;
  hasInitRange: boolean;
  colorPrimaries?: string;
  colorTransfer?: string;
  colorMatrix?: string;
  hdr: boolean;
}

/** A single replaceable diagnostic record. It contains no video or account data. */
export interface Vp9HlsStatus {
  code:
    | "quality_evaluated"
    | "source_resolution_started"
    | "source_resolution_failed"
    | "source_resolution_ready"
    | "tv_metadata_ready"
    | "signed_in_fallback_started"
    | "signed_in_fallback_ready"
    | "signed_in_fallback_failed"
    | "avc1080_fallback_ready"
    | "player_source_ready"
    | "decoder_ready"
    | "decoder_unavailable"
    | "hls_http_error"
    | "hls_invalid_manifest"
    | "vp9_variant_not_found"
    | "vp9_variant_selected"
    | "vp9_playback_size"
    | "vp9_start_failed"
    | "avc_fallback_selected";
  requestedTier?: number;
  selectedTier?: number;
  /** Source preparation time for TV playback. */
  prepMs?: number;
  tvShortsStartup?: TvShortsStartup;
  resumeSeconds?: number;
  width?: number;
  height?: number;
  codec?: string;
  videoRange?: "PQ" | "HLG" | "SDR" | "unknown";
  hdr?: boolean;
  variantCount?: number;
  httpStatus?: number;
  hasHls?: boolean;
  canGenerateHls?: boolean;
  tvGateEnabled?: boolean;
  decoderAvailable?: boolean;
  failureClass?: "login_required" | "network" | "other";
  attemptCodes?: PlaybackDiagnosticCode[];
  signedInAttemptCodes?: PlaybackDiagnosticCode[];
  attemptFailures?: PlaybackAttemptDiagnostic[];
  signedInAttemptFailures?: PlaybackAttemptDiagnostic[];
  generatedHlsFailure?: PlaybackAttemptDiagnostic;
  generatedHlsIndexes?: GeneratedHlsIndexes;
  resolvedTvInfo?: ReturnType<typeof summarizeTvInfo>;
  tvFallback?: TvFallbackDiagnostic;
  tvLive?: TvLiveDiagnostic;
  sabrVp9?: SabrVp9Diagnostic;
  recoveryStage?: "hls_retry";
  client?: string;
  signedIn?: boolean;
  adaptiveFormats?: AdaptiveFormatDiagnostic[];
}

const statusFile = new File(Paths.cache, "reacttube-vp9-hls-status.json");
let writeQueue = Promise.resolve();
const tvShortsRecent: TvShortsStartup[] = [];

/** Replaces the last tiny status record in Library/Caches. */
export function writeVp9HlsStatus(status: Vp9HlsStatus) {
  writeQueue = writeQueue
    .catch(() => {})
    .then(async () => {
      try {
        if (status.tvShortsStartup) {
          tvShortsRecent.push(status.tvShortsStartup);
          if (tvShortsRecent.length > 3) tvShortsRecent.shift();
        }
        const json = JSON.stringify({
          ...status,
          ...(status.tvShortsStartup ? {tvShortsRecent} : {}),
          updatedAt: Date.now(),
        });
        const {
          attemptFailures: _attemptFailures,
          signedInAttemptFailures: _signedInAttemptFailures,
          generatedHlsFailure: _generatedHlsFailure,
          generatedHlsIndexes: _generatedHlsIndexes,
          resolvedTvInfo: _resolvedTvInfo,
          tvFallback: _tvFallback,
          tvLive: _tvLive,
          sabrVp9: _sabrVp9,
          tvShortsStartup: _tvShortsStartup,
          resumeSeconds: _resumeSeconds,
          recoveryStage: _recoveryStage,
          ...nativeStatus
        } = status;
        const hasExtendedDiagnostics =
          !!status.attemptFailures?.length ||
          !!status.signedInAttemptFailures?.length ||
          !!status.generatedHlsFailure ||
          !!status.generatedHlsIndexes ||
          !!status.resolvedTvInfo ||
          !!status.tvFallback ||
          !!status.tvLive ||
          !!status.sabrVp9 ||
          !!status.tvShortsStartup ||
          !!status.resumeSeconds ||
          !!status.recoveryStage;
        if (
          MediaServer?.writePlaybackDiagnostic?.(
            JSON.stringify({...nativeStatus, updatedAt: Date.now()}),
          ) === true &&
          !hasExtendedDiagnostics
        )
          return;
        statusFile.create({overwrite: true, intermediates: true});
        await statusFile.write(json);
      } catch {
        // Diagnostics never block playback.
      }
    });
}
