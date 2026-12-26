import {
  pinRemoteHlsMaster,
  selectRemoteYoutubeHlsVp9,
  type RemoteYoutubeHlsVp9Selection,
  type VideoQuality,
} from "./VideoQuality.ts";

export type TvHighQualityStatusCode =
  | "vp9_variant_selected"
  | "hls_http_error"
  | "hls_invalid_manifest"
  | "vp9_variant_not_found"
  | "decoder_unavailable";

export interface TvHighQualityHlsPlan {
  vp9Uri?: string;
  vp9Codecs?: string;
  hdrUri?: string;
  hdrCodecs?: string;
  hdrVideoRange?: "PQ" | "HLG";
  hdrRetryUri?: string;
  hdrRetryCodecs?: string;
  avcUri?: string;
  avcCodecs?: string;
  availableTiers: number[];
  diagnostics: {
    code: TvHighQualityStatusCode;
    selectedTier?: number;
    width?: number;
    height?: number;
    codec?: string;
    videoRange: "SDR" | "PQ" | "HLG";
    hdr: boolean;
    variantCount?: number;
    httpStatus?: number;
  };
}

export function shouldPrepareGeneratedAvcFallback(
  plan: TvHighQualityHlsPlan,
): boolean {
  return !plan.avcUri && !plan.hdrUri && !plan.vp9Uri;
}

/** A saved 4K preference is a ceiling, not a request for this particular video. */
export function shouldShowTvUhdFallback(
  manualUhd: boolean,
  source: {
    quality_tiers?: readonly number[];
    vp9_hls_url?: string;
    vp9_hdr_hls_url?: string;
    generated_hls_url?: string;
    sabr_hls_url?: string;
  },
): boolean {
  return (
    manualUhd &&
    source.quality_tiers?.includes(2160) === true &&
    !source.vp9_hls_url &&
    !source.vp9_hdr_hls_url &&
    !!(source.generated_hls_url || source.sabr_hls_url)
  );
}

export function shouldUseAdaptiveTvSdrStartup(options: {
  systemPlayer: boolean;
  qualityOverride?: VideoQuality | null;
  savedQuality?: number;
  configuredQuality?: number;
}): boolean {
  if (
    !options.systemPlayer ||
    (options.qualityOverride !== undefined &&
      options.qualityOverride !== null &&
      options.qualityOverride !== "auto")
  ) {
    return false;
  }
  const ceiling =
    options.qualityOverride === "auto"
      ? options.savedQuality
      : options.configuredQuality;
  return (ceiling ?? 0) >= 1440;
}

export function createTvHighQualityHlsPlan(
  selection: RemoteYoutubeHlsVp9Selection,
): TvHighQualityHlsPlan {
  const preferred = selection.hdr ?? selection.vp9;
  return {
    vp9Uri: selection.vp9?.uri,
    vp9Codecs: selection.vp9?.codecs?.join(","),
    hdrUri: selection.hdr?.uri,
    hdrCodecs: selection.hdr?.codecs?.join(","),
    hdrVideoRange:
      selection.hdr?.videoRange === "PQ" || selection.hdr?.videoRange === "HLG"
        ? selection.hdr.videoRange
        : undefined,
    hdrRetryUri: selection.hdrRetry?.uri,
    hdrRetryCodecs: selection.hdrRetry?.codecs?.join(","),
    avcUri: selection.avc1080?.uri,
    avcCodecs: selection.avc1080?.codecs?.join(","),
    availableTiers: selection.availableTiers ?? [],
    diagnostics: {
      code:
        selection.status === "selected"
          ? "vp9_variant_selected"
          : selection.status === "http_error"
            ? "hls_http_error"
            : selection.status === "invalid_manifest"
              ? "hls_invalid_manifest"
              : "vp9_variant_not_found",
      selectedTier: preferred?.initialTier ?? preferred?.tier,
      width: preferred?.width,
      height: preferred?.height,
      codec: preferred?.codecs?.join(","),
      videoRange:
        preferred?.videoRange === "PQ" || preferred?.videoRange === "HLG"
          ? preferred.videoRange
          : "SDR",
      hdr: !!selection.hdr,
      variantCount: preferred?.variants,
      httpStatus: selection.httpStatus,
    },
  };
}

export async function prepareTvHighQualityHlsPlan(options: {
  manifestUrl: string;
  requestedTier: number;
  decoderAvailable: boolean;
  allowHdr: boolean;
  adaptiveSdrStartup: boolean;
  signal: AbortSignal;
}): Promise<TvHighQualityHlsPlan> {
  if (options.decoderAvailable) {
    const selection = await selectRemoteYoutubeHlsVp9(
      options.manifestUrl,
      options.requestedTier,
      options.signal,
      {
        allowHdr: options.allowHdr,
        adaptiveSdrStartup: options.adaptiveSdrStartup,
      },
    );
    return createTvHighQualityHlsPlan(selection);
  }

  let avcUri: string | undefined;
  let avcCodecs: string | undefined;
  try {
    const fallback = await pinRemoteHlsMaster(
      options.manifestUrl,
      1080,
      options.signal,
      {codec: "avc1"},
    );
    avcUri = fallback?.uri;
    avcCodecs = fallback?.codecs?.join(",");
  } catch {
    avcUri = undefined;
  }
  return {
    avcUri,
    avcCodecs,
    availableTiers: [],
    diagnostics: {
      code: "decoder_unavailable",
      videoRange: "SDR",
      hdr: false,
    },
  };
}
