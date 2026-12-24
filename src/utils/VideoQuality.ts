/**
 * Fixed video quality ("1080p" instead of automatic), as in YouTube's own
 * quality menu.
 *
 * AVPlayer offers no way to pin an HLS variant: `preferredPeakBitRate` and
 * `preferredMaximumResolution` are only upper bounds, and the adaptive logic
 * still drops below them on a slow connection. The only reliable pin is a
 * manifest that contains nothing else, so the master playlist is reduced to
 * the chosen tier before it reaches the player. SABR and VLC already play a
 * single format; for them the quality is an upper bound on that choice.
 *
 * The tier is the YouTube quality label, not the raw pixel height: portrait
 * shorts (1080x1920) and letterboxed films (3840x1608) keep the label YouTube
 * shows for them.
 */
import {qualityTierHeight} from "./PlaybackSize.ts";

import type {AppSettings} from "@/context/AppDataContext";

/** Tiers offered in the menus, highest first. */
export const VIDEO_QUALITY_HEIGHTS = [2160, 1440, 1080, 720, 480, 360] as const;

export type FixedVideoQuality = (typeof VIDEO_QUALITY_HEIGHTS)[number];
export type VideoQuality = "auto" | FixedVideoQuality;

export const videoQualityOptions: readonly VideoQuality[] = [
  "auto",
  ...VIDEO_QUALITY_HEIGHTS,
];

type VideoQualitySettings = Pick<AppSettings, "videoQuality">;

/** The stored quality; unknown or missing values mean automatic. */
export function parseVideoQuality(
  settings: VideoQualitySettings,
): VideoQuality {
  const stored = settings.videoQuality;
  return (VIDEO_QUALITY_HEIGHTS as readonly number[]).includes(stored as number)
    ? (stored as FixedVideoQuality)
    : "auto";
}

/** The pinned tier, or `undefined` for automatic quality. */
export function fixedVideoHeight(
  settings: VideoQualitySettings,
): FixedVideoQuality | undefined {
  const quality = parseVideoQuality(settings);
  return quality === "auto" ? undefined : quality;
}

/** A per-video override wins; null/undefined keeps the app preference. */
export function fixedVideoHeightForOverride(
  settings: VideoQualitySettings,
  override?: VideoQuality | null,
): FixedVideoQuality | undefined {
  if (override == null) return fixedVideoHeight(settings);
  return override === "auto" ? undefined : override;
}

/** The quality tier of a stream with the given frame size. */
export function streamQualityTier(width?: number, height?: number): number {
  if (!height) return 0;
  if (!width) return height;
  return qualityTierHeight({width, height});
}

/**
 * The tier that plays for a wanted quality: the wanted one when the video has
 * it, otherwise the next lower one, and the lowest tier if the video only has
 * higher ones.
 */
export function pickQualityTier(
  available: readonly number[],
  wanted: number,
): number | undefined {
  const tiers = [...new Set(available.filter(tier => tier > 0))].sort(
    (a, b) => b - a,
  );
  return tiers.find(tier => tier <= wanted) ?? tiers[tiers.length - 1];
}

/** Whether a stream fits under a wanted quality (no wanted quality: always). */
export function fitsVideoQuality(
  stream: {width?: number; height?: number},
  wanted?: number,
): boolean {
  return !wanted || streamQualityTier(stream.width, stream.height) <= wanted;
}

/**
 * The quality tiers a video offers, from its stream formats, highest first.
 * Formats without a picture (audio-only) or a size are skipped.
 */
export function availableQualityTiers(
  formats: readonly {has_video?: boolean; width?: number; height?: number}[],
): number[] {
  const tiers = formats
    .filter(format => format.has_video !== false)
    .map(format => streamQualityTier(format.width, format.height))
    .filter(tier => tier > 0);
  return [...new Set(tiers)].sort((a, b) => b - a);
}

/**
 * The menu options for the video in the player: automatic plus the tiers the
 * video has, so a 1080p video does not offer 4K. Without known tiers (still
 * loading, or no sizes in the formats) every option stays.
 */
export function videoQualityOptionsFor(
  available?: readonly number[],
): readonly VideoQuality[] {
  const offered = VIDEO_QUALITY_HEIGHTS.filter(tier =>
    available?.includes(tier),
  );
  return offered.length > 0 ? ["auto", ...offered] : videoQualityOptions;
}

/**
 * The option to mark as selected in a filtered menu. A saved 4K preference on
 * a 1080p video plays 1080p (see `pickQualityTier`), so 1080p is marked.
 */
export function selectedVideoQualityOption(
  quality: VideoQuality,
  options: readonly VideoQuality[],
): VideoQuality {
  if (quality === "auto" || options.includes(quality)) return quality;
  const tiers = options.filter(
    (option): option is FixedVideoQuality => option !== "auto",
  );
  return (pickQualityTier(tiers, quality) as FixedVideoQuality) ?? quality;
}

interface MasterVariant {
  /** Index of the `#EXT-X-STREAM-INF` line. */
  infoLine: number;
  /** Index of the URI line that belongs to it. */
  uriLine: number;
  tier: number;
  width?: number;
  height?: number;
  codecs?: string[];
  videoRange?: string;
}

export function isHdrVideoFormat(format: {
  mime_type?: string;
  color_info?: {transfer_characteristics?: string | number};
}): boolean {
  const transfer = String(
    format.color_info?.transfer_characteristics ?? "",
  ).toUpperCase();
  if (
    ["16", "18", "SMPTEST2084", "ARIB_STD_B67", "PQ", "HLG"].includes(transfer)
  ) {
    return true;
  }
  const codecs = /codecs="([^"]+)"/i.exec(format.mime_type ?? "")?.[1] ?? "";
  return codecs.split(",").some(codec => {
    const value = codec.trim().toLowerCase();
    return (
      /^vp09\.02(?:\.|$)/.test(value) ||
      /^vp9\.2(?:\.|$)/.test(value) ||
      /^av01\..*\.10(?:\.|$)/.test(value) ||
      /^(?:hev1|hvc1)\.2(?:\.|$)/.test(value)
    );
  });
}

/** Whether a Shorts video rendition must be removed from a prepared ladder. */
export function shouldExcludeVideoFormatForShorts(
  format: {
    has_video?: boolean;
    width?: number;
    height?: number;
    mime_type?: string;
    color_info?: {transfer_characteristics?: string | number};
  },
  maxQualityTier?: number,
  excludeHdr = true,
): boolean {
  if (format.has_video !== true) return false;
  if (excludeHdr && isHdrVideoFormat(format)) return true;
  if (maxQualityTier === undefined) return false;
  if (!format.width || !format.height) return true;
  return streamQualityTier(format.width, format.height) > maxQualityTier;
}

/** tvOS Shorts stay SDR unless an ordinary video screen explicitly opts in. */
export function shouldExcludeHdrHlsForTvSurface(options: {
  isTv: boolean;
  allowHdrVp9: boolean;
}): boolean {
  return options.isTv && !options.allowHdrVp9;
}

function parseVariants(lines: readonly string[]): MasterVariant[] {
  const variants: MasterVariant[] = [];
  lines.forEach((line, index) => {
    if (!line.startsWith("#EXT-X-STREAM-INF")) return;
    let uriLine = index + 1;
    while (
      uriLine < lines.length &&
      (lines[uriLine].trim() === "" || lines[uriLine].startsWith("#"))
    ) {
      uriLine++;
    }
    const resolution = /RESOLUTION=(\d+)x(\d+)/.exec(line);
    const codecsMatch =
      /(?:^|[:,])CODECS=(?:"([^"]*)"|'([^']*)'|([^,]*))/i.exec(line);
    const codecList = codecsMatch?.slice(1).find(Boolean);
    const videoRange = /(?:^|[:,])VIDEO-RANGE=(?:"([^"]*)"|'([^']*)'|([^,]*))/i
      .exec(line)
      ?.slice(1)
      .find(Boolean)
      ?.trim()
      .toUpperCase();
    variants.push({
      infoLine: index,
      uriLine,
      tier: resolution
        ? streamQualityTier(Number(resolution[1]), Number(resolution[2]))
        : 0,
      width: resolution ? Number(resolution[1]) : undefined,
      height: resolution ? Number(resolution[2]) : undefined,
      codecs: codecList?.split(",").map(codec => codec.trim().toLowerCase()),
      videoRange,
    });
  });
  return variants;
}

/** Removes declared or high-bit-depth HDR renditions from an HLS master. */
export function stripHdrVariantsFromHlsMaster(master: string): string {
  const lines = master.split("\n");
  const dropped = new Set<number>();
  for (const variant of parseVariants(lines)) {
    const hdr =
      variant.videoRange === "PQ" ||
      variant.videoRange === "HLG" ||
      variant.codecs?.some(
        value =>
          /^vp09\.02(?:\.|$)/.test(value) ||
          /^vp9\.2(?:\.|$)/.test(value) ||
          /^av01\..*\.10(?:\.|$)/.test(value) ||
          /^(?:hev1|hvc1)\.2(?:\.|$)/.test(value),
      );
    if (hdr) {
      dropped.add(variant.infoLine);
      dropped.add(variant.uriLine);
    }
  }
  return lines.filter((_, index) => !dropped.has(index)).join("\n");
}

export type HlsVideoCodecPreference = "avc1" | "vp9-sdr" | "vp9-hdr";

function variantMatchesCodec(
  variant: MasterVariant,
  codec: HlsVideoCodecPreference,
) {
  if (!variant.codecs?.length) return false;
  if (codec === "avc1")
    return variant.codecs.some(value => /^avc1(?:\.|$)/.test(value));
  if (codec === "vp9-sdr") {
    return (
      variant.codecs.some(value => /^vp09\.00(?:\.|$)/.test(value)) &&
      (!variant.videoRange || variant.videoRange === "SDR")
    );
  }
  return (
    variant.codecs.some(value => /^vp09\.02\.[^.]+\.10(?:\.|$)/.test(value)) &&
    (variant.videoRange === "PQ" || variant.videoRange === "HLG")
  );
}

export interface HlsQualityPinOptions {
  /** Restrict the manifest to one known decoder family. */
  codec?: HlsVideoCodecPreference;
  /** Remove HDR renditions before selecting or returning the master. */
  excludeHdrVariants?: boolean;
  /** Exclude variants whose YouTube tier is above this ceiling. */
  maxQualityTier?: number;
}

export interface HlsQualityPin {
  master: string;
  tier?: number;
  variants: number;
  width?: number;
  height?: number;
  codecs?: string[];
  videoRange?: string;
}

/**
 * Reduces an HLS master playlist to the variants of one quality tier.
 *
 * Audio and subtitle renditions (`#EXT-X-MEDIA`) and I-frame playlists stay:
 * they do not change the picture quality, and dropping them would cost the
 * language menu and the scrubbing previews.
 *
 * @returns The playlist unchanged (`tier` undefined) when no variant carries
 *   a resolution — there is nothing to pin against then.
 */
export function pinHlsMasterToQuality(
  master: string,
  wanted: number,
  options?: HlsQualityPinOptions,
): HlsQualityPin {
  const lines = master.split("\n");
  const allVariants = parseVariants(lines);
  const variants = options?.codec
    ? allVariants.filter(variant =>
        variantMatchesCodec(variant, options.codec!),
      )
    : allVariants;
  const cappedVariants = options?.maxQualityTier
    ? variants.filter(
        variant =>
          variant.tier > 0 && variant.tier <= options.maxQualityTier!,
      )
    : variants;
  const tiers = [
    ...new Set(cappedVariants.map(variant => variant.tier).filter(Boolean)),
  ].sort((a, b) => b - a);
  const tier = options?.codec
    ? tiers.find(candidate => candidate <= wanted)
    : options?.maxQualityTier
      ? tiers.find(candidate => candidate <= wanted)
      : pickQualityTier(tiers, wanted);
  if (tier === undefined) {
    return {
      master,
      variants:
        options?.codec || options?.maxQualityTier ? 0 : variants.length,
    };
  }

  const firstKept = cappedVariants.find(variant => variant.tier === tier);

  const dropped = new Set<number>();
  let kept = 0;
  for (const variant of allVariants) {
    if (
      (!options?.maxQualityTier ||
        (variant.tier > 0 && variant.tier <= options.maxQualityTier)) &&
      variant.tier === tier &&
      (!options?.codec || variantMatchesCodec(variant, options.codec))
    ) {
      kept++;
      continue;
    }
    dropped.add(variant.infoLine);
    dropped.add(variant.uriLine);
  }

  return {
    master: lines.filter((_, index) => !dropped.has(index)).join("\n"),
    tier,
    variants: kept,
    width: firstKept?.width,
    height: firstKept?.height,
    codecs: firstKept?.codecs,
    videoRange: firstKept?.videoRange,
  };
}

/**
 * Makes the URIs of a remote master absolute, so it still resolves once it is
 * handed to the player as a `data:` URI without a base.
 */
export function absolutizeHlsMaster(master: string, baseUrl: string): string {
  const base = baseUrl.split("?")[0].replace(/[^/]*$/, "");
  const absolute = (uri: string) =>
    /^[a-z][a-z0-9+.-]*:/i.test(uri) ? uri : base + uri.replace(/^\.?\//, "");
  return master
    .split("\n")
    .map(line => {
      if (line.startsWith("#")) {
        return line.replace(
          /URI="([^"]+)"/,
          (_, uri) => `URI="${absolute(uri)}"`,
        );
      }
      return line.trim() === "" ? line : absolute(line.trim());
    })
    .join("\n");
}

/** The player source for a master playlist, as the generated HLS uses it. */
export function hlsMasterDataUri(master: string): string {
  return `data:application/vnd.apple.mpegurl,${encodeURIComponent(master)}`;
}

/**
 * Loads YouTube's own HLS master and pins it to the wanted quality.
 *
 * @returns A `data:` URI with only the chosen tier, or `undefined` when the
 *   manifest cannot be loaded or offers no safe rendition. Callers that require
 *   a filtered manifest must fail over instead of using the original URL.
 */
export async function pinRemoteHlsMaster(
  url: string,
  wanted: number | undefined,
  signal?: AbortSignal,
  options?: HlsQualityPinOptions,
): Promise<(HlsQualityPin & {uri: string}) | undefined> {
  const response = await fetch(url, {signal});
  if (!response.ok) return undefined;
  let text = await response.text();
  if (!text.startsWith("#EXTM3U")) return undefined;
  if (options?.excludeHdrVariants) {
    text = stripHdrVariantsFromHlsMaster(text);
  }
  const pinned = wanted
    ? pinHlsMasterToQuality(text, wanted, options)
    : {master: text, variants: parseVariants(text.split("\n")).length};
  if (
    (pinned.tier === undefined && !options?.excludeHdrVariants) ||
    pinned.variants === 0
  ) {
    return undefined;
  }
  return {
    ...pinned,
    uri: hlsMasterDataUri(absolutizeHlsMaster(pinned.master, url)),
  };
}

export interface PinnedHlsVariant {
  uri: string;
  tier: number;
  variants: number;
  width?: number;
  height?: number;
  codecs?: string[];
  videoRange?: string;
}

export interface RemoteYoutubeHlsVp9Selection {
  status: "selected" | "http_error" | "invalid_manifest" | "vp9_not_found";
  httpStatus?: number;
  hdr?: PinnedHlsVariant;
  /** One-shot PQ retry without CODECS for AVPlayer parsers that reject it. */
  hdrRetry?: PinnedHlsVariant;
  vp9?: PinnedHlsVariant;
  avc1080?: PinnedHlsVariant;
}

/** Removes only the CODECS attribute from a muxed PQ VP9 profile2 variant. */
function removeVp9Profile2CodecsAttribute(master: string):
  | {
      master: string;
    }
  | undefined {
  let removed = false;
  const lines = master.split("\n").map(line => {
    if (!line.startsWith("#EXT-X-STREAM-INF:")) return line;
    const match = /CODECS="([^"]+)"/i.exec(line);
    if (!match) return line;
    const variant = parseVariants([line])[0];
    if (
      variant?.videoRange !== "PQ" ||
      !variantMatchesCodec(variant, "vp9-hdr")
    )
      return line;
    const start =
      match.index > 0 && line[match.index - 1] === ","
        ? match.index - 1
        : match.index;
    const afterAttribute = match.index + match[0].length;
    const end =
      start === match.index && line[afterAttribute] === ","
        ? afterAttribute + 1
        : afterAttribute;
    removed = true;
    return line.slice(0, start) + line.slice(end);
  });
  return removed ? {master: lines.join("\n")} : undefined;
}

export const YOUTUBE_HLS_MASTER_TIMEOUT_MS = 8_000;

/**
 * Fetches one YouTube HLS master and pins compatible HDR VP9, same-tier SDR
 * VP9, and AVC fallback variants. Codec and HDR identity come from HLS tags.
 */
export async function selectRemoteYoutubeHlsVp9(
  url: string,
  wanted: number,
  signal?: AbortSignal,
  options?: {allowHdr?: boolean},
): Promise<RemoteYoutubeHlsVp9Selection> {
  const controller = new AbortController();
  const abortFromCaller = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener("abort", abortFromCaller, {once: true});
  const timer = setTimeout(
    () => controller.abort(),
    YOUTUBE_HLS_MASTER_TIMEOUT_MS,
  );
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, {signal: controller.signal});
    if (!response.ok)
      return {status: "http_error", httpStatus: response.status};
    text = await response.text();
  } catch {
    return {status: "http_error"};
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abortFromCaller);
  }
  if (!text.startsWith("#EXTM3U")) return {status: "invalid_manifest"};

  const hdrCandidate = options?.allowHdr
    ? pinHlsMasterToQuality(text, wanted, {codec: "vp9-hdr"})
    : undefined;
  const sdr = pinHlsMasterToQuality(text, wanted, {
    codec: "vp9-sdr",
  });
  const hdr =
    hdrCandidate?.tier !== undefined &&
    hdrCandidate.tier >= 1440 &&
    hdrCandidate.tier >= (sdr.tier ?? 0)
      ? hdrCandidate
      : undefined;
  const avc = pinHlsMasterToQuality(text, 1080, {codec: "avc1"});
  const hdrUri =
    hdr?.tier !== undefined && hdr.variants > 0
      ? hlsMasterDataUri(absolutizeHlsMaster(hdr.master, url))
      : undefined;
  const noCodecsHdr =
    hdr?.videoRange === "PQ"
      ? removeVp9Profile2CodecsAttribute(hdr.master)
      : undefined;
  const hdrRetryUri = noCodecsHdr
    ? hlsMasterDataUri(absolutizeHlsMaster(noCodecsHdr.master, url))
    : undefined;
  const vp9Uri =
    sdr.tier !== undefined && sdr.tier >= 1440 && sdr.variants > 0
      ? hlsMasterDataUri(absolutizeHlsMaster(sdr.master, url))
      : undefined;
  const avcUri =
    avc.tier !== undefined && avc.variants > 0
      ? hlsMasterDataUri(absolutizeHlsMaster(avc.master, url))
      : undefined;

  return {
    status: vp9Uri || hdrUri ? "selected" : "vp9_not_found",
    vp9: vp9Uri
      ? {
          uri: vp9Uri,
          tier: sdr.tier!,
          variants: sdr.variants,
          width: sdr.width,
          height: sdr.height,
          codecs: sdr.codecs,
          videoRange: sdr.videoRange ?? "SDR",
        }
      : undefined,
    hdr: hdrUri
      ? {
          uri: hdrUri,
          tier: hdr!.tier!,
          variants: hdr!.variants,
          width: hdr!.width,
          height: hdr!.height,
          codecs: hdr!.codecs,
          videoRange: hdr!.videoRange,
        }
      : undefined,
    hdrRetry:
      hdr && hdrRetryUri
        ? {
            uri: hdrRetryUri,
            tier: hdr.tier!,
            variants: hdr.variants,
            width: hdr.width,
            height: hdr.height,
            videoRange: "PQ",
          }
        : undefined,
    avc1080: avcUri
      ? {
          uri: avcUri,
          tier: avc.tier!,
          variants: avc.variants,
          width: avc.width,
          height: avc.height,
          codecs: avc.codecs,
          videoRange: avc.videoRange ?? "SDR",
        }
      : undefined,
  };
}

/**
 * Translation key and values for a quality option's label.
 *
 * @param options.short - The compact form for a row value next to its label
 *   (settings row, player sheet subtitle). The long automatic label pushed the
 *   row label out on phones.
 */
export function videoQualityLabel(
  quality: VideoQuality,
  options?: {short?: boolean},
): {
  key:
    | "settings.videoQuality.auto"
    | "settings.videoQuality.autoShort"
    | "settings.videoQuality.tier"
    | "settings.videoQuality.uhd";
  values?: {height: number};
} {
  if (quality === "auto") {
    return {
      key: options?.short
        ? "settings.videoQuality.autoShort"
        : "settings.videoQuality.auto",
    };
  }
  return {
    key:
      quality >= 2160
        ? "settings.videoQuality.uhd"
        : "settings.videoQuality.tier",
    values: {height: quality},
  };
}
