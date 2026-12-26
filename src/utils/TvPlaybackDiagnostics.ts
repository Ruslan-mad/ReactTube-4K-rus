import {streamQualityTier} from "./VideoQuality";
import type {AdaptiveFormatDiagnostic} from "./Vp9HlsStatus";
import type {Misc} from "./Youtube";

export function summarizeHighAdaptiveFormats(
  formats: readonly Misc.Format[] | undefined,
): AdaptiveFormatDiagnostic[] {
  return (formats ?? [])
    .filter(
      format =>
        format.has_video &&
        streamQualityTier(format.width, format.height) >= 1440,
    )
    .map(format => {
      const codecList = /codecs="([^"]+)"/i.exec(format.mime_type)?.[1] ?? "";
      const codec = codecList
        .split(",")
        .map(value => value.trim().toLowerCase())
        .find(value => /^(?:vp09|vp9|av01|avc1|hev1|hvc1)/.test(value));
      const mime = format.mime_type.split(";")[0].trim().toLowerCase();
      const rawColorTransfer = String(
        format.color_info?.transfer_characteristics ?? "",
      ).toUpperCase();
      const colorCode = (value?: string | number) =>
        value === undefined ? undefined : String(value).slice(0, 24);
      const colorPrimaries = colorCode(format.color_info?.primaries);
      const colorTransfer = colorCode(
        format.color_info?.transfer_characteristics,
      );
      const colorMatrix = colorCode(format.color_info?.matrix_coefficients);
      return {
        itag: Number.isFinite(format.itag) ? format.itag : 0,
        codec: codec?.slice(0, 64),
        width: Number.isFinite(format.width) ? format.width : undefined,
        height: Number.isFinite(format.height) ? format.height : undefined,
        fps: Number.isFinite(format.fps) ? format.fps : undefined,
        container: mime.includes("webm")
          ? ("webm" as const)
          : mime.includes("mp4")
            ? ("mp4" as const)
            : ("other" as const),
        hasUrl: !!format.url,
        hasCipher: !!(format.signature_cipher || format.cipher),
        hasIndexRange: !!format.index_range,
        hasInitRange: !!format.init_range,
        colorPrimaries,
        colorTransfer,
        colorMatrix,
        hdr:
          /^(?:16|18|SMPTEST2084|SMPTE_ST_2084|ARIB_STD_B67|PQ|HLG)/.test(
            rawColorTransfer,
          ) ||
          /^(?:vp09\.02|vp9\.2)(?:\.|$)|^(?:av01\..*\.10|hev1\..*\.10|hvc1\..*\.10)(?:\.|$)/i.test(
            codec ?? "",
          ),
      };
    })
    .sort(
      (a, b) =>
        (b.height ?? 0) - (a.height ?? 0) ||
        (b.fps ?? 0) - (a.fps ?? 0) ||
        a.itag - b.itag,
    )
    .slice(0, 8);
}
