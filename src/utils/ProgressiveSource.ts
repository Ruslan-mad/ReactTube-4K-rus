import Logger from "@/utils/Logger";
import {isHdrVideoFormat, streamQualityTier} from "@/utils/VideoQuality";
import {Innertube, Misc, YT} from "@/utils/Youtube";

const LOGGER = Logger.extend("VIDEO");

type Player = Innertube["session"]["player"];

/** The best single-URL format that carries both video and audio. */
export function chooseProgressiveFormat(
  info: Pick<YT.VideoInfo, "chooseFormat">,
  options?: {excludeHdrVariants?: boolean; maxQualityTier?: number},
): Misc.Format | undefined {
  try {
    if (options?.maxQualityTier) {
      const formats = (info as YT.VideoInfo).streaming_data?.formats ?? [];
      return formats
        .filter(
          format =>
            format.has_video !== false &&
            format.has_audio !== false &&
            !!format.width &&
            !!format.height &&
            !!(format.url || format.signature_cipher || format.cipher) &&
            streamQualityTier(format.width, format.height) <=
              options.maxQualityTier! &&
            (!options.excludeHdrVariants || !isHdrVideoFormat(format)),
        )
        .sort(
          (left, right) =>
            streamQualityTier(right.width!, right.height!) -
            streamQualityTier(left.width!, left.height!),
        )[0];
    }
    return info.chooseFormat({
      type: "video+audio",
      quality: "best",
      ...(options?.excludeHdrVariants ? {codec: "avc1"} : {}),
    });
  } catch {
    return undefined;
  }
}

/**
 * Deciphers a progressive format into a playable URL, or `undefined` when that
 * fails, which under Hermes is the expected outcome for many clients.
 */
export async function decipherProgressiveUrl(
  format: Misc.Format | undefined,
  player: Player,
): Promise<string | undefined> {
  if (!format || !player) return undefined;
  try {
    const url = await format.decipher(player);
    LOGGER.info(
      `Decipher ok: itag=${format.itag} ${format.quality_label ?? ""} · ` +
        `host=${url.split("/")[2]}`,
    );
    return url || undefined;
  } catch (e: any) {
    LOGGER.warn(
      `Decipher fehlgeschlagen (itag=${format.itag}): ${String(
        e?.message ?? e,
      )} — unter Hermes ist das der erwartete Ausfall, siehe Einstellungen ▸ Playback diagnostics`,
    );
    return undefined;
  }
}
