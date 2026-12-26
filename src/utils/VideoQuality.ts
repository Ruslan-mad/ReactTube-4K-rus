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
  /** Index of the URI line that belongs to it, when the entry is complete. */
  uriLine?: number;
  tier: number;
  width?: number;
  height?: number;
  codecs?: string[];
  videoRange?: string;
  audioGroup?: string;
}

export function isHdrVideoFormat(format: {
  mime_type?: string;
  color_info?: {transfer_characteristics?: string | number};
}): boolean {
  const transfer = String(
    format.color_info?.transfer_characteristics ?? "",
  ).toUpperCase();
  if (
    [
      "16",
      "18",
      "SMPTEST2084",
      "SMPTE_ST_2084",
      "ARIB_STD_B67",
      "PQ",
      "HLG",
    ].includes(transfer)
  ) {
    return true;
  }
  // A known SDR transfer characteristic is stronger evidence than a codec's
  // bit depth: both VP9 Profile 2 and ten-bit AV1/HEVC can carry SDR video.
  if (
    ["1", "6", "13", "14", "15", "BT709", "BT2020_10", "SDR"].includes(transfer)
  ) {
    return false;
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
      if (lines[uriLine].startsWith("#EXT-X-STREAM-INF")) break;
      uriLine++;
    }
    const resolution = /RESOLUTION=(\d+)x(\d+)/.exec(line);
    const codecsMatch =
      /(?:^|[:,])CODECS=(?:"([^"]*)"|'([^']*)'|([^,]*))/i.exec(line);
    const codecList = codecsMatch?.slice(1).find(Boolean);
    const audioGroup = /(?:^|[:,])AUDIO=(?:"([^"]*)"|'([^']*)'|([^,]*))/i
      .exec(line)
      ?.slice(1)
      .find(Boolean)
      ?.trim();
    const videoRange = /(?:^|[:,])VIDEO-RANGE=(?:"([^"]*)"|'([^']*)'|([^,]*))/i
      .exec(line)
      ?.slice(1)
      .find(Boolean)
      ?.trim()
      .toUpperCase();
    variants.push({
      infoLine: index,
      uriLine:
        uriLine < lines.length &&
        !lines[uriLine].startsWith("#") &&
        lines[uriLine].trim() !== ""
          ? uriLine
          : undefined,
      tier: resolution
        ? streamQualityTier(Number(resolution[1]), Number(resolution[2]))
        : 0,
      width: resolution ? Number(resolution[1]) : undefined,
      height: resolution ? Number(resolution[2]) : undefined,
      codecs: codecList?.split(",").map(codec => codec.trim().toLowerCase()),
      videoRange,
      audioGroup,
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
      (variant.videoRange !== "SDR" &&
        variant.codecs?.some(
          value =>
            /^vp09\.02(?:\.|$)/.test(value) ||
            /^vp9\.2(?:\.|$)/.test(value) ||
            /^av01\..*\.10(?:\.|$)/.test(value) ||
            /^(?:hev1|hvc1)\.2(?:\.|$)/.test(value),
        ));
    if (hdr) {
      dropped.add(variant.infoLine);
      if (variant.uriLine !== undefined) dropped.add(variant.uriLine);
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
      (variant.codecs.some(value => /^vp09\.00(?:\.|$)/.test(value)) ||
        (variant.videoRange === "SDR" &&
          variant.codecs.some(value => /^vp09\.02(?:\.|$)/.test(value)))) &&
      (!variant.videoRange || variant.videoRange === "SDR")
    );
  }
  return (
    variant.codecs.some(value => /^vp09\.02\.[^.]+\.10(?:\.|$)/.test(value)) &&
    (variant.videoRange === "PQ" || variant.videoRange === "HLG")
  );
}

export const ADAPTIVE_SDR_STARTUP_MARKER = "#REACTTUBE-ADAPTIVE-SDR-STARTUP";

interface AdaptiveHlsMaster {
  master: string;
  tier: number;
  initialTier: number;
  variants: number;
  first: MasterVariant;
}

function adaptiveCodecGroup(
  variant: MasterVariant,
  codec: "avc1" | "vp9-sdr",
): string | undefined {
  const videoCodec = variant.codecs?.find(value =>
    codec === "avc1"
      ? /^avc1(?:\.|$)/.test(value)
      : /^vp09\.(?:00|02)(?:\.|$)/.test(value),
  );
  if (!videoCodec) return undefined;
  const profile =
    codec === "avc1"
      ? `${videoCodec.split(".")[0]}.${videoCodec.split(".")[1]?.slice(0, 4)}`
      : videoCodec.split(".").slice(0, 2).join(".");
  const audioCodecs =
    variant.codecs
      ?.filter(
        value => !/^(?:avc1|vp09|vp9|av01|hev1|hvc1)(?:\.|$)/.test(value),
      )
      .sort()
      .join(",") ?? "";
  return [
    profile,
    variant.videoRange ?? "unspecified",
    variant.audioGroup ?? "default-audio",
    audioCodecs,
  ].join("|");
}

function buildAdaptiveHlsMaster(
  master: string,
  parsedVariants: readonly MasterVariant[],
  ceiling: number,
  codec: "avc1" | "vp9-sdr",
): AdaptiveHlsMaster | undefined {
  const lines = master.split("\n");
  const candidates = parsedVariants.filter(
    variant =>
      variant.uriLine !== undefined &&
      variant.tier > 0 &&
      variant.tier <= ceiling &&
      variantMatchesCodec(variant, codec) &&
      (codec !== "avc1" ||
        (variant.videoRange !== "PQ" && variant.videoRange !== "HLG")),
  );
  const groups = new Map<string, MasterVariant[]>();
  for (const variant of candidates) {
    const key = adaptiveCodecGroup(variant, codec);
    if (!key) continue;
    groups.set(key, [...(groups.get(key) ?? []), variant]);
  }
  const compatible = [...groups.values()].sort((a, b) => {
    const maxTierA = Math.max(...a.map(variant => variant.tier));
    const maxTierB = Math.max(...b.map(variant => variant.tier));
    return maxTierB - maxTierA || b.length - a.length;
  })[0];
  if (!compatible?.length) return undefined;

  const tiers = [...new Set(compatible.map(variant => variant.tier))].sort(
    (a, b) => a - b,
  );
  if (tiers.length < 2) return undefined;
  const selectedTier = Math.max(...compatible.map(variant => variant.tier));
  if (codec === "vp9-sdr" && selectedTier < 1440) return undefined;
  const initialTier = tiers.includes(720)
    ? 720
    : tiers.includes(1080)
      ? 1080
      : tiers.reduce((best, tier) =>
          Math.abs(tier - 720) < Math.abs(best - 720) ||
          (Math.abs(tier - 720) === Math.abs(best - 720) && tier < best)
            ? tier
            : best,
        );
  const ordered = [...compatible].sort((a, b) => {
    if (a.tier === initialTier && b.tier !== initialTier) return -1;
    if (b.tier === initialTier && a.tier !== initialTier) return 1;
    return b.tier - a.tier || a.infoLine - b.infoLine;
  });
  const tierByLines = new Set<number>();
  for (const variant of parsedVariants) {
    tierByLines.add(variant.infoLine);
    if (variant.uriLine !== undefined) tierByLines.add(variant.uriLine);
  }
  const selectedAudioGroups = new Set(
    ordered
      .map(variant => variant.audioGroup)
      .filter((group): group is string => group !== undefined),
  );
  const preamble = lines
    .filter((_, index) => !tierByLines.has(index))
    .filter(line => {
      if (
        selectedAudioGroups.size === 0 ||
        !line.startsWith("#EXT-X-MEDIA:") ||
        !/TYPE=AUDIO(?:,|$)/i.test(line)
      ) {
        return true;
      }
      const group = /GROUP-ID="([^"]+)"/i.exec(line)?.[1];
      return group === undefined || selectedAudioGroups.has(group);
    });
  const variantLines = ordered.flatMap(variant => [
    lines[variant.infoLine],
    lines[variant.uriLine!],
  ]);
  return {
    master: [...preamble, ADAPTIVE_SDR_STARTUP_MARKER, ...variantLines].join(
      "\n",
    ),
    tier: selectedTier,
    initialTier,
    variants: ordered.length,
    first: ordered[0],
  };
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
  audioGroup?: string;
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
  return pinParsedHlsMasterToQuality(
    master,
    parseVariants(master.split("\n")),
    wanted,
    options,
  );
}

function pinParsedHlsMasterToQuality(
  master: string,
  parsedVariants: readonly MasterVariant[],
  wanted: number,
  options?: HlsQualityPinOptions,
): HlsQualityPin {
  const lines = master.split("\n");
  const allVariants = parsedVariants.filter(
    variant => variant.uriLine !== undefined,
  );
  const variants = options?.codec
    ? allVariants.filter(variant =>
        variantMatchesCodec(variant, options.codec!),
      )
    : allVariants;
  const cappedVariants = options?.maxQualityTier
    ? variants.filter(
        variant => variant.tier > 0 && variant.tier <= options.maxQualityTier!,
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
      variants: options?.codec || options?.maxQualityTier ? 0 : variants.length,
    };
  }

  const firstKept = cappedVariants.find(variant => variant.tier === tier);

  const dropped = new Set<number>();
  let kept = 0;
  for (const variant of parsedVariants) {
    if (
      variant.uriLine !== undefined &&
      (!options?.maxQualityTier ||
        (variant.tier > 0 && variant.tier <= options.maxQualityTier)) &&
      variant.tier === tier &&
      (!options?.codec || variantMatchesCodec(variant, options.codec))
    ) {
      kept++;
      continue;
    }
    dropped.add(variant.infoLine);
    if (variant.uriLine !== undefined) dropped.add(variant.uriLine);
  }

  return {
    master: lines.filter((_, index) => !dropped.has(index)).join("\n"),
    tier,
    variants: kept,
    width: firstKept?.width,
    height: firstKept?.height,
    codecs: firstKept?.codecs,
    videoRange: firstKept?.videoRange,
    audioGroup: firstKept?.audioGroup,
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
  const controller = new AbortController();
  const abortFromCaller = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener("abort", abortFromCaller, {once: true});
  const timer = setTimeout(
    () => controller.abort(),
    YOUTUBE_HLS_MASTER_TIMEOUT_MS,
  );
  let text: string;
  try {
    const response = await fetch(url, {signal: controller.signal});
    if (!response.ok) return undefined;
    text = await response.text();
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abortFromCaller);
  }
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
  /** Initial tier for a marked adaptive startup master. */
  initialTier?: number;
}

export interface RemoteYoutubeHlsVp9Selection {
  status: "selected" | "http_error" | "invalid_manifest" | "vp9_not_found";
  httpStatus?: number;
  hdr?: PinnedHlsVariant;
  /** One-shot PQ retry without CODECS for AVPlayer parsers that reject it. */
  hdrRetry?: PinnedHlsVariant;
  vp9?: PinnedHlsVariant;
  avc1080?: PinnedHlsVariant;
  /** Available high quality tiers that have a decoder-compatible VP9 variant. */
  availableTiers?: number[];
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
    const videoRange = /VIDEO-RANGE=(?:"([^"]*)"|'([^']*)'|([^,]*))/i
      .exec(line)
      ?.slice(1)
      .find(Boolean)
      ?.trim()
      .toUpperCase();
    const hasHdrVp9Profile2 = match[1]
      .split(",")
      .some(codec => /^vp09\.02\.[^.]+\.10(?:\.|$)/i.test(codec.trim()));
    if (videoRange !== "PQ" || !hasHdrVp9Profile2) return line;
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
  options?: {allowHdr?: boolean; adaptiveSdrStartup?: boolean},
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

  const allVariants = parseVariants(text.split("\n"));
  const availableTiers = [
    ...new Set(
      allVariants
        .filter(
          variant =>
            variant.uriLine !== undefined &&
            (variantMatchesCodec(variant, "vp9-sdr") ||
              (options?.allowHdr && variantMatchesCodec(variant, "vp9-hdr"))),
        )
        .map(variant => variant.tier)
        .filter(tier => tier >= 1440),
    ),
  ].sort((a, b) => b - a);

  const hdrCandidate = options?.allowHdr
    ? pinParsedHlsMasterToQuality(text, allVariants, wanted, {
        codec: "vp9-hdr",
      })
    : undefined;
  const sdr = pinParsedHlsMasterToQuality(text, allVariants, wanted, {
    codec: "vp9-sdr",
  });
  const hdr =
    hdrCandidate?.tier !== undefined &&
    hdrCandidate.tier >= 1440 &&
    hdrCandidate.tier >= (sdr.tier ?? 0)
      ? hdrCandidate
      : undefined;
  const avc = pinParsedHlsMasterToQuality(text, allVariants, 1080, {
    codec: "avc1",
  });
  const adaptiveVp9 = options?.adaptiveSdrStartup
    ? buildAdaptiveHlsMaster(text, allVariants, wanted, "vp9-sdr")
    : undefined;
  const adaptiveAvc =
    options?.adaptiveSdrStartup &&
    !allVariants.some(
      variant =>
        variant.uriLine !== undefined &&
        variant.tier >= 2160 &&
        variantMatchesCodec(variant, "vp9-sdr"),
    )
      ? buildAdaptiveHlsMaster(text, allVariants, 1080, "avc1")
      : undefined;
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
    adaptiveVp9 && adaptiveVp9.variants > 1
      ? hlsMasterDataUri(absolutizeHlsMaster(adaptiveVp9.master, url))
      : sdr.tier !== undefined && sdr.tier >= 1440 && sdr.variants > 0
        ? hlsMasterDataUri(absolutizeHlsMaster(sdr.master, url))
        : undefined;
  const avcUri =
    adaptiveAvc && adaptiveAvc.variants > 1
      ? hlsMasterDataUri(absolutizeHlsMaster(adaptiveAvc.master, url))
      : avc.tier !== undefined && avc.variants > 0
        ? hlsMasterDataUri(absolutizeHlsMaster(avc.master, url))
        : undefined;

  return {
    status: vp9Uri || hdrUri ? "selected" : "vp9_not_found",
    availableTiers,
    vp9: vp9Uri
      ? {
          uri: vp9Uri,
          tier: adaptiveVp9 !== undefined ? adaptiveVp9.tier : sdr.tier!,
          initialTier:
            adaptiveVp9 !== undefined ? adaptiveVp9.initialTier : undefined,
          variants:
            adaptiveVp9 !== undefined ? adaptiveVp9.variants : sdr.variants,
          width:
            adaptiveVp9 !== undefined ? adaptiveVp9.first.width : sdr.width,
          height:
            adaptiveVp9 !== undefined ? adaptiveVp9.first.height : sdr.height,
          codecs:
            adaptiveVp9 !== undefined ? adaptiveVp9.first.codecs : sdr.codecs,
          videoRange:
            adaptiveVp9 !== undefined
              ? (adaptiveVp9.first.videoRange ?? "SDR")
              : (sdr.videoRange ?? "SDR"),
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
          tier: adaptiveAvc !== undefined ? adaptiveAvc.tier : avc.tier!,
          initialTier:
            adaptiveAvc !== undefined ? adaptiveAvc.initialTier : undefined,
          variants:
            adaptiveAvc !== undefined ? adaptiveAvc.variants : avc.variants,
          width:
            adaptiveAvc !== undefined ? adaptiveAvc.first.width : avc.width,
          height:
            adaptiveAvc !== undefined ? adaptiveAvc.first.height : avc.height,
          codecs:
            adaptiveAvc !== undefined ? adaptiveAvc.first.codecs : avc.codecs,
          videoRange:
            adaptiveAvc !== undefined
              ? (adaptiveAvc.first.videoRange ?? "SDR")
              : (avc.videoRange ?? "SDR"),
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
