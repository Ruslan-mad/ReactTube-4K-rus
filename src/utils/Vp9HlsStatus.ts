import {File, Paths} from "expo-file-system";
import MediaServer from "../../modules/media-server";
import type {PlaybackDiagnosticCode} from "@/utils/signedInPlayback";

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
  /** Source preparation time; populated only for the TV Shorts profile. */
  prepMs?: number;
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
  client?: string;
  signedIn?: boolean;
  adaptiveFormats?: AdaptiveFormatDiagnostic[];
}

const statusFile = new File(Paths.cache, "reacttube-vp9-hls-status.json");
let writeQueue = Promise.resolve();

/** Replaces the last tiny status record in Library/Caches. */
export function writeVp9HlsStatus(status: Vp9HlsStatus) {
  writeQueue = writeQueue
    .catch(() => {})
    .then(async () => {
      try {
        const json = JSON.stringify({...status, updatedAt: Date.now()});
        if (MediaServer?.writePlaybackDiagnostic?.(json) === true) return;
        statusFile.create({overwrite: true, intermediates: true});
        await statusFile.write(json);
      } catch {
        // Diagnostics never block playback.
      }
    });
}
