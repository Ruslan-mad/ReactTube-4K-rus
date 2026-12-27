import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {Platform} from "react-native";
// @ts-ignore
import {InnerTubeClient} from "youtubei.js/dist/src/types";

import MediaServer from "../../modules/media-server";

import {useAppData} from "@/context/AppDataContext";
import {useNetworkStatus} from "@/context/NetworkContext";
import {useYoutubeContext, useYoutubeTVContext} from "@/context/YoutubeContext";
import {HorizontalData} from "@/extraction/ShelfExtraction";
import {ElementData, YTVideoInfo} from "@/extraction/Types";
import {
  getElementDataFromTVVideoInfo,
  getElementDataFromVideoInfo,
} from "@/extraction/YTElements";
import {resolveVideoDetailFallback} from "@/extraction/videoInfoFallback";
import {
  DISLIKE_OVERRIDE,
  LIKE_OVERRIDE,
  NO_RATING_OVERRIDE,
  type RatingOverride,
  resolveRating,
} from "@/hooks/video/ratingOverride";
import {
  useSubtitleLabel,
  useSubtitleTranslationLanguages,
} from "@/hooks/video/useSubtitleChoices";
import {
  AutomaticPlaybackSession,
  automaticPlaybackOrder,
  type AutomaticPlaybackState,
} from "@/utils/AutomaticPlayback";
import {
  createAutomaticVideoPreparer,
  type AutomaticVideoSource,
} from "@/utils/AutomaticVideoSource";
import {
  buildGeneratedHls,
  releaseGeneratedHls,
  type GeneratedHlsOptions,
} from "@/utils/GeneratedHls";
import {
  collectGeneratedHlsIndexes,
  createIndexRequestGate,
} from "@/utils/GeneratedHlsFallback";
import Logger from "@/utils/Logger";
import {PlaybackAttemptController} from "@/utils/PlaybackAttempt";
import {getPlaybackCapabilities} from "@/utils/PlaybackCapabilities";
import {withPlaybackDeadline} from "@/utils/PlaybackDeadline";
import {describeStreamingData} from "@/utils/PlaybackDiagnostics";
import {
  buildPlaybackLadder,
  sameLadder,
  type PlaybackStep,
} from "@/utils/PlaybackLadder";
import {
  matchingTvHls,
  mergeLatePlaybackMetadata,
  summarizeTvInfo,
} from "@/utils/PlaybackMetadata";
import {
  clampPlaybackResumePosition,
  hlsResumeUri,
  playbackStartAfterReload,
  playbackStartAt,
  requestedPlaybackStart,
  updatePlaybackProgress,
  type PlaybackStart,
} from "@/utils/PlaybackPosition";
import {
  playbackModeFromSettings,
  resolveStreamingSource,
  resolveWatchHistoryInfo,
  type PlaybackMode,
  type StreamingSource,
} from "@/utils/PlaybackSource";
import {parsePlayerResolution} from "@/utils/PlayerResolution";
import {
  chooseProgressiveFormat,
  decipherProgressiveUrl,
} from "@/utils/ProgressiveSource";
import {startSabrPlayback, type SabrPlaybackSource} from "@/utils/SabrPlayback";
import {getSubtitleChoices, getSubtitleTrackList} from "@/utils/Subtitles";
import {
  prepareTvHighQualityHlsPlan,
  shouldPrepareGeneratedAvcFallback,
  shouldShowTvUhdFallback,
  shouldUseAdaptiveTvSdrStartup,
} from "@/utils/TvHighQualityPlayback";
import {startTvLiveHls} from "@/utils/TvLiveHls";
import {
  activeTvBroadcast,
  resolveTvLivePlayback,
  TvLiveUnavailableError,
  type LiveAcceptance,
  type TvLiveSource,
  type TvLiveDiagnostic,
} from "@/utils/TvLivePlayback";
import {probeLiveSegments} from "@/utils/TvLiveProbe";
import {summarizeHighAdaptiveFormats} from "@/utils/TvPlaybackDiagnostics";
import {
  prepareTvPlaybackFallback,
  type TvFallbackDiagnostic,
} from "@/utils/TvPlaybackFallback";
import {selectSabrVp9, type SabrVp9Diagnostic} from "@/utils/TvSabrVp9";
import {
  tvShortsHlsFormats,
  type TvShortsStartup,
} from "@/utils/TvShortsPlayback";
import {
  availableQualityTiers,
  fixedVideoHeight,
  fixedVideoHeightForOverride,
  pinRemoteHlsMaster,
  shouldExcludeHdrHlsForTvSurface,
  type VideoQuality,
} from "@/utils/VideoQuality";
import {pickVlcFormats} from "@/utils/VlcPlayback";
import {writeVp9HlsStatus} from "@/utils/Vp9HlsStatus";
import {
  Constants,
  Innertube,
  Misc,
  Sabr,
  YT,
  YTTV,
  YTNodes,
} from "@/utils/Youtube";
import {
  clientNeedsPoToken,
  getContentPoToken,
  poTokenMinter,
} from "@/utils/potoken/PoTokenProvider";
import {
  createSignedInRetryGate,
  sanitizePlaybackAttemptFailures,
} from "@/utils/signedInPlayback";
import {
  createWatchHistoryReporter,
  createWatchProgressTracker,
} from "@/utils/watchHistory";

const LOGGER = Logger.extend("VIDEO");
const VIDEO_SOURCE_TIMEOUT_MS = 30_000;
const YOUTUBE_CLIENT_WAIT_MS = 20_000;
let vp9DecoderAvailable: boolean | undefined;

function prepareVp9Decoder() {
  if (vp9DecoderAvailable !== undefined) return vp9DecoderAvailable;
  try {
    vp9DecoderAvailable = MediaServer?.prepareVp9Decoder?.() === true;
  } catch {
    vp9DecoderAvailable = false;
  }
  return vp9DecoderAvailable;
}

/**
 * Pins YouTube's own HLS manifest to a fixed quality.
 *
 * The reduced master reaches the player as a `data:` URI, the path the
 * generated manifest already uses. On Android that needs the
 * `react-native-video` patch, which lets ExoPlayer accept `data:` sources and
 * read them as HLS.
 *
 * @returns The pinned source, or `undefined` to keep the original URL.
 */
async function pinYoutubeHls(
  url: string | undefined,
  fixedQuality: number | undefined,
  signal?: AbortSignal,
  excludeHdrVariants = false,
  maxQualityTier?: number,
): Promise<string | undefined> {
  if (!url || (!fixedQuality && !excludeHdrVariants)) return undefined;
  try {
    const pinned = await pinRemoteHlsMaster(url, fixedQuality, signal, {
      excludeHdrVariants,
      maxQualityTier,
    });
    if (pinned?.tier) {
      LOGGER.info(`YouTube HLS pinned to ${pinned.tier}p`);
    }
    return pinned?.uri;
  } catch (error: any) {
    LOGGER.warn(
      `YouTube HLS could not be pinned (${String(error?.message ?? error)}) — it stays adaptive.`,
    );
    return undefined;
  }
}

/**
 * Starts SABR playback when the setting and the source allow it (plan phase
 * 6.5).
 *
 * As with the app's own manifest only on explicit request: setting it up costs
 * a SABR round, and without the mode selected the stage would sit unused in
 * the ladder.
 */
async function startSabrIfPossible(
  streaming: StreamingSource,
  mode: PlaybackMode,
  options: {
    youtube: Innertube;
    coordinateSeeks?: boolean;
    resumeSeconds?: number;
    allowAv1?: boolean;
    excludeHdrVariants?: boolean;
    fixedQuality?: number;
    signal?: AbortSignal;
  },
) {
  if (mode !== "sabr" || !streaming.canUseSabr) {
    return undefined;
  }

  const videoId = streaming.info.basic_info.id ?? "";
  // Plan phase 5: only `WEB` measurably needs a token; the chain picks it
  // only where one can be minted, so other clients never wait for BotGuard.
  const needsPoToken = clientNeedsPoToken(streaming.client);

  return startSabrPlayback(streaming.info, {
    videoId,
    client: streaming.client,
    resumeSeconds: options.resumeSeconds,
    coordinateSeeks: options.coordinateSeeks,
    clientVersion: options.youtube.session.context.client.clientVersion,
    allowAv1: options.allowAv1,
    excludeHdrVariants: options.excludeHdrVariants,
    fixedQuality: options.fixedQuality,
    signal: options.signal,
    poToken: needsPoToken ? await getContentPoToken(videoId) : undefined,
    refreshPoToken: needsPoToken
      ? () => {
          poTokenMinter.reportRejected(videoId);
          return getContentPoToken(videoId);
        }
      : undefined,
    decipherUrl: async url =>
      (await options.youtube.session.player?.decipher(url)) ?? url,
  });
}

/**
 * Builds the app's own manifest when the source allows it (plan phase 2c).
 *
 * Deliberately before the metadata is published: building costs one range
 * request per rendition (about half a second). If it ran afterwards, the
 * player would first get YouTube's manifest and then ours — and visibly
 * restart playback.
 */
async function generateIfPossible(
  streaming: StreamingSource,
  mode: PlaybackMode,
  options: GeneratedHlsOptions,
) {
  // Only build it when it is selected. Otherwise it costs one and a half
  // seconds of startup time and then sits unused in the ladder — with
  // "YouTube HLS" it is the wrong first step. Signed-in sources (private and
  // age-restricted videos) are the exception: they have neither YouTube HLS
  // nor SABR, so this is their only path.
  if (
    !streaming.canGenerateHls ||
    (mode !== "generated" && !streaming.authenticated)
  ) {
    return undefined;
  }

  return buildGeneratedHls(
    streaming.info,
    streaming.info.basic_info.id ?? "video",
    options,
  );
}

/**
 * Picks the direct stream URLs for the VLC player.
 *
 * Needs a client whose byte ranges are not capped — VLC reads the formats
 * progressively, and a capped client breaks off after about 0.37 MB. That is
 * the same condition as for the generated manifest, so `canGenerateHls`
 * answers it.
 */
async function resolveVlcSource(
  streaming: StreamingSource,
  youtube: Innertube,
  fixedQuality?: number,
): Promise<{videoUrl: string; audioUrl?: string} | undefined> {
  if (!streaming.canGenerateHls) {
    return undefined;
  }

  const selection = pickVlcFormats(
    streaming.info.streaming_data?.adaptive_formats ?? [],
    {fixedQuality},
  );
  if (!selection) {
    return undefined;
  }

  const player = youtube.session.player;
  // Without a player `decipher` returns the plain URL, which is what the
  // uncapped clients deliver anyway.
  const decipher = async (format: Misc.Format | undefined) =>
    format ? (await format.decipher(player)) || undefined : undefined;

  try {
    const [videoUrl, audioUrl] = await Promise.all([
      decipher(selection.video),
      decipher(selection.audio),
    ]);
    if (!videoUrl) {
      return undefined;
    }

    LOGGER.info(
      `VLC-Quelle: itag ${selection.video.itag} ` +
        `${selection.video.quality_label ?? ""} ` +
        `(${selection.video.mime_type}) · Ton itag ${
          selection.audio?.itag ?? "–"
        }`,
    );

    return {videoUrl, audioUrl};
  } catch (error: any) {
    LOGGER.warn(
      `VLC-Quelle nicht möglich (${String(error?.message ?? error)})`,
    );
    return undefined;
  }
}

/** TV metadata and stream formats come from separate responses. */
function videoDetailsFromSource(
  streaming: StreamingSource,
  tvInfo?: YTTV.VideoInfo,
) {
  const parsed = getElementDataFromVideoInfo(streaming.info);
  parsed.quality_tiers = availableQualityTiers(
    streaming.info.streaming_data?.adaptive_formats ?? [],
  );
  if (!tvInfo) return parsed;
  const metadata = getElementDataFromTVVideoInfo(tvInfo);
  const detailFallback = resolveVideoDetailFallback(metadata, parsed);
  return {
    ...metadata,
    chapters: parsed.chapters,
    hls_manifest_url: parsed.hls_manifest_url,
    hls_manifest_codecs: parsed.hls_manifest_codecs,
    hls_manifest_video_range: parsed.hls_manifest_video_range,
    vp9_hls_url: parsed.vp9_hls_url,
    vp9_hls_codecs: parsed.vp9_hls_codecs,
    vp9_hls_video_range: parsed.vp9_hls_video_range,
    vp9_hdr_hls_url: parsed.vp9_hdr_hls_url,
    vp9_hdr_hls_codecs: parsed.vp9_hdr_hls_codecs,
    vp9_hdr_hls_video_range: parsed.vp9_hdr_hls_video_range,
    vp9_hdr_retry_hls_url: parsed.vp9_hdr_retry_hls_url,
    vp9_hdr_retry_hls_codecs: parsed.vp9_hdr_retry_hls_codecs,
    expires: parsed.expires,
    best_format: parsed.best_format,
    quality_tiers: parsed.quality_tiers,
    subtitles: parsed.subtitles,
    durationSeconds: metadata.durationSeconds ?? parsed.durationSeconds,
    playlist: metadata.playlist ?? parsed.playlist,
    description: detailFallback.description,
    commentsEntryPointHeader: detailFallback.commentsEntryPointHeader,
    frameSize: metadata.frameSize ?? parsed.frameSize,
    author: metadata.author?.thumbnail
      ? metadata.author
      : metadata.author && {
          ...metadata.author,
          thumbnail: parsed.author?.thumbnail,
        },
  };
}

/**
 * An access restriction is not a delivery problem: claiming that every playback
 * type failed would suggest a retry that cannot help.
 */
function automaticPlaybackFailureKey(
  automatic: boolean,
  state: AutomaticVideoState | undefined,
):
  | "video.playback.exhausted"
  | "video.playback.accessDenied"
  | "video.playback.membersOnly"
  | undefined {
  if (!automatic || state?.phase !== "failed") return undefined;
  if (state.reason === "membersOnly") return "video.playback.membersOnly";
  return state.reason === "access"
    ? "video.playback.accessDenied"
    : "video.playback.exhausted";
}

type AutomaticVideoState = AutomaticPlaybackState<AutomaticVideoSource> & {
  session: AutomaticPlaybackSession<AutomaticVideoSource>;
  target: string | YTNodes.NavigationEndpoint;
  refresh: boolean;
  runId: number;
  sessionOrderSize: number;
};

type PlaybackNoticeKey = "video.quality.avc1080Fallback";

export default function useVideoDetails(
  videoId: string | YTNodes.NavigationEndpoint,
  client?: InnerTubeClient,
  passedStartSeconds?: number,
  qualityOverride?: VideoQuality | null,
  options?: {
    allowHdrVp9?: boolean;
    tvShorts?: boolean;
    tvSystemPlayer?: boolean;
  },
) {
  // TODO: Refactor for future TV client usage?
  // TODO: Include actions like like/sub/addToWatchLater?
  // TODO: Add option for init seconds?

  const youtube = useYoutubeContext();
  const tvYoutube = useYoutubeTVContext();
  const videoRef = useRef<YT.VideoInfo>(undefined);
  const videoTVRef = useRef<YTTV.VideoInfo>(undefined);
  const [videoInfo, setVideoInfo] = useState<YTVideoInfo>();
  /**
   * States of the metadata request. A failure used to end in `LOGGER.warn`,
   * and the UI showed a loading state indefinitely — with no difference
   * between "still loading" and "never arriving".
   */
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>();
  const [playbackNoticeKey, setPlaybackNoticeKey] =
    useState<PlaybackNoticeKey>();
  const [watchNextFeed, setWatchNextFeed] = useState<ElementData[]>();
  const [watchNextSections, setWatchNextSections] =
    useState<HorizontalData[]>();
  const {appSettings} = useAppData();
  /** The selected path — decides the client chain, manifest build, and ladder order. */
  const selectedResolution = parsePlayerResolution(appSettings).key;
  const configuredPlaybackMode = playbackModeFromSettings(appSettings);
  const allowAv1 =
    selectedResolution === "hlsLocalAv1" || selectedResolution === "sabr";
  /** Pinned quality tier; `undefined` lets the player adapt. */
  const tvShorts =
    options?.tvShorts === true &&
    client === "TV" &&
    Platform.OS === "ios" &&
    Platform.isTV;
  const tvSystemPlayerRequested =
    options?.tvSystemPlayer === true &&
    client === "TV" &&
    Platform.OS === "ios" &&
    Platform.isTV;
  const configuredQuality = fixedVideoHeightForOverride(
    appSettings,
    qualityOverride,
  );
  const savedQuality = fixedVideoHeight(appSettings);
  const adaptiveSdrStartup = shouldUseAdaptiveTvSdrStartup({
    systemPlayer:
      tvSystemPlayerRequested && !tvShorts && !appSettings.vlcEnabled,
    qualityOverride,
    savedQuality,
    configuredQuality,
  });
  const fixedQuality = tvShorts
    ? 1080
    : adaptiveSdrStartup
      ? savedQuality
      : configuredQuality;
  const [autoState, setAutoState] = useState<AutomaticVideoState>();
  const autoRunRef = useRef(0);
  const vlcEnabled = !tvShorts && !!appSettings.vlcEnabled;
  const tvHighQuality =
    client === "TV" &&
    Platform.OS === "ios" &&
    Platform.isTV &&
    !vlcEnabled &&
    (fixedQuality ?? 0) >= 1440;
  const tvSystemPlayer = tvSystemPlayerRequested;
  const tvLiveEnabled = tvSystemPlayer && !tvShorts && !vlcEnabled;
  const manualUhd = tvHighQuality && qualityOverride === 2160;
  const vp9Ready = tvHighQuality ? prepareVp9Decoder() : false;
  const allowHdrVp9 = options?.allowHdrVp9 === true;
  const excludeHdrVariants = shouldExcludeHdrHlsForTvSurface({
    isTv: client === "TV" && Platform.OS === "ios" && Platform.isTV,
    allowHdrVp9,
  });
  // Pinned high-quality tvOS playback uses YouTube's HLS VP9 rendition.
  // Auto, 1080p, VLC, phones, and authenticated-only streams keep their paths.
  const playbackMode: PlaybackMode = tvShorts
    ? "generated"
    : tvHighQuality
      ? "youtube-hls"
      : configuredPlaybackMode;
  const automatic =
    !tvShorts && selectedResolution === "auto" && !vlcEnabled && !tvHighQuality;
  /**
   * VLC plays the adaptive formats directly and needs uncapped clients — the
   * same chain the generated manifest uses. Neither the manifest nor a SABR
   * stream is built for it.
   */
  const streamMode: PlaybackMode = vlcEnabled ? "generated" : playbackMode;
  /**
   * The running SABR stream. It holds a local server and an open connection
   * to googlevideo — both must go when the video changes or the screen is
   * left, otherwise the port stays taken and the stream keeps running.
   */
  const sabrRef = useRef<SabrPlaybackSource | undefined>(undefined);
  const liveVp9 = useRef<
    | {
        uri: string;
        signal: AbortSignal;
        failed: boolean;
        target: typeof videoId;
        quality?: number;
        refresh: boolean;
      }
    | undefined
  >(undefined);
  const manualLiveStop = useRef<(() => Promise<void>) | undefined>(undefined);

  // Read through a ref: choosing a subtitle changes the preferred language,
  // which must not reload the video.
  const subtitleLabel = useSubtitleLabel();
  const subtitleLanguages = useSubtitleTranslationLanguages();
  const subtitleOptionsRef = useRef({
    label: subtitleLabel,
    languages: subtitleLanguages,
  });
  useEffect(() => {
    subtitleOptionsRef.current = {
      label: subtitleLabel,
      languages: subtitleLanguages,
    };
  }, [subtitleLabel, subtitleLanguages]);
  /** Subtitle renditions for the generated manifest's native subtitle menu. */
  const nativeSubtitleOptions = (streaming: StreamingSource) => ({
    tracks: getSubtitleChoices(
      getSubtitleTrackList(streaming.info.captions),
      subtitleOptionsRef.current.languages,
    ),
    label: subtitleOptionsRef.current.label,
  });

  const replaceSabrSource = useCallback(
    (next: SabrPlaybackSource | undefined) => {
      const previous = sabrRef.current;
      sabrRef.current = next;
      previous?.stop().catch(reason => LOGGER.warn(reason));
      return next;
    },
    [],
  );

  useEffect(
    () => () => {
      sabrRef.current?.stop().catch(() => {});
      sabrRef.current = undefined;
    },
    [],
  );
  const [startTime, setStartTimeState] = useState<PlaybackStart>({
    fromPlayback: false,
  });
  const startTimeRef = useRef(startTime);
  const resumeTargetRef = useRef<number | undefined>(undefined);
  const setStartTime = useCallback(
    (next: PlaybackStart | ((previous: PlaybackStart) => PlaybackStart)) => {
      const value =
        typeof next === "function" ? next(startTimeRef.current) : next;
      startTimeRef.current = value;
      resumeTargetRef.current =
        tvSystemPlayer && value.seconds !== undefined && value.seconds > 0
          ? value.seconds
          : undefined;
      setStartTimeState(value);
    },
    [tvSystemPlayer],
  );
  /** Last known playback position — survives source changes and refreshes. */
  const positionRef = useRef<number | undefined>(undefined);
  /** The video the start time belongs to. */
  const startVideoRef = useRef(videoId);

  // TODO: Consider replacing this with a function.
  const [refresh, setRefresh] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    const sourceAbortController = new AbortController();
    const sourceResolutionStartedAt = Date.now();
    let generatedHlsFailure: ReturnType<
      typeof sanitizePlaybackAttemptFailures
    >[number];
    let generatedHlsIndexes:
      | ReturnType<typeof collectGeneratedHlsIndexes>
      | undefined;
    const indexGate = createIndexRequestGate();
    let tvFallback: TvFallbackDiagnostic | undefined;
    let sabrVp9: SabrVp9Diagnostic | undefined;
    let vp9Source: SabrPlaybackSource | undefined;
    const generateTvAvc = (streaming: StreamingSource) => {
      if (!streaming.canGenerateHls) return undefined;
      generatedHlsIndexes = collectGeneratedHlsIndexes();
      return generateIfPossible(streaming, "generated", {
        allowAv1: false,
        fixedQuality: 1080,
        maxQualityTier: 1080,
        excludeHdrVariants: true,
        subtitles: nativeSubtitleOptions(streaming),
        recoverAvcAac: {
          signal: sourceAbortController.signal,
          on_index: generatedHlsIndexes.record,
          claim_index: indexGate.claim,
        },
        onFailure: generationError => {
          generatedHlsFailure = sanitizePlaybackAttemptFailures([
            {error: String(generationError)},
          ])[0];
        },
      });
    };
    // Shared only by this effect run: AutomaticPlayback can try several
    // modes, but a manual retry or quality change gets one fresh account try.
    const claimSignedInRetry = createSignedInRetryGate();
    if (client === "TV" && Platform.OS === "ios" && Platform.isTV) {
      writeVp9HlsStatus({
        code: "quality_evaluated",
        requestedTier: fixedQuality,
        tvGateEnabled: tvHighQuality,
        decoderAvailable: vp9Ready,
      });
    }
    const sameVideo = startVideoRef.current === videoId;
    startVideoRef.current = videoId;
    if (!sameVideo) {
      setManualRetryPending(false);
      positionRef.current = undefined;
      setVideoInfo(undefined);
      setWatchNextFeed(undefined);
      setWatchNextSections(undefined);
    }
    setLoading(true);
    setError(undefined);
    setPlaybackNoticeKey(undefined);
    setLadderExhausted(false);
    const endpointSeconds =
      typeof videoId !== "string"
        ? videoId.payload.startTimeSeconds
        : undefined;
    const startTimeSeconds =
      tvSystemPlayer && !tvShorts
        ? requestedPlaybackStart(endpointSeconds, passedStartSeconds)
        : ((endpointSeconds as number | undefined) ?? passedStartSeconds);
    setStartTime(previous => ({
      seconds: playbackStartAfterReload({
        sameVideo,
        currentSeconds: positionRef.current,
        previousStartSeconds: previous.seconds,
        requestedStartSeconds: startTimeSeconds,
      }),
      fromPlayback:
        sameVideo &&
        (positionRef.current !== undefined || previous.fromPlayback),
    }));

    const resumeFor = (streaming: StreamingSource) => {
      const basic = streaming.info.basic_info;
      if (
        !tvSystemPlayer ||
        tvShorts ||
        basic.is_live ||
        basic.is_post_live_dvr
      )
        return undefined;
      const start = startTimeRef.current;
      return clampPlaybackResumePosition(
        positionRef.current ?? start.seconds,
        basic.duration,
        positionRef.current !== undefined || start.fromPlayback,
      );
    };

    if (!youtube) {
      const timer = setTimeout(() => {
        if (!active) return;
        setError(new Error("YouTube client initialization timed out"));
        setLoading(false);
      }, YOUTUBE_CLIENT_WAIT_MS);
      return () => {
        active = false;
        clearTimeout(timer);
      };
    }

    const publish = (parsed: YTVideoInfo, publishFeed = true) => {
      if (!active || sourceAbortController.signal.aborted) return;
      setVideoInfo(previous => ({
        ...parsed,
        endscreen:
          previous?.id === parsed.id
            ? (previous.endscreen ?? parsed.endscreen)
            : parsed.endscreen,
        storyboard:
          previous?.id === parsed.id
            ? (previous.storyboard ?? parsed.storyboard)
            : parsed.storyboard,
      }));
      if (publishFeed) {
        setWatchNextSections(parsed.watchNextSections);
        const feed =
          client === "TV"
            ? parsed.watchNextSections?.[parsed.playlist ? 1 : 0]?.parsedData
            : parsed.watchNextFeed;
        if (feed) setWatchNextFeed(feed);
      }
    };

    let resolvedStreaming: StreamingSource | undefined;
    let resolvedTvInfo: YTTV.VideoInfo | undefined;
    let preparedDetails: YTVideoInfo | undefined;
    const tvMetadata =
      client === "TV" ? tvYoutube?.tv?.getInfo(videoId) : undefined;
    const targetId =
      typeof videoId === "string"
        ? videoId
        : (videoId.payload?.videoId as string | undefined);
    // A native item failure gets one AVC attempt for this broadcast only.
    // The usual retry, quality change or next video can try VP9 again.
    const previousLive = liveVp9.current;
    const forceAvc =
      !!previousLive?.failed &&
      previousLive.refresh !== refresh &&
      previousLive.target === videoId &&
      previousLive.quality === configuredQuality;
    liveVp9.current = undefined;
    let liveFailure: TvLiveUnavailableError | undefined;
    const resolveSource = async (mode: PlaybackMode, signal: AbortSignal) => {
      if (liveFailure) return;
      const resolvePlayer = (
        attemptSignal: AbortSignal,
        acceptLive?: LiveAcceptance,
      ) =>
        resolveStreamingSource(youtube, videoId, {
          mode,
          signal: attemptSignal,
          acceptLive,
          // A failing /next request must not discard an otherwise usable /player response.
          playerOnly: tvHighQuality || undefined,
          retryHlsOnly: tvHighQuality,
          signedInYoutube: tvYoutube,
          throwOnAccessDenied: automatic,
          useSignedInOnSourceFailure: client === "TV",
          preferSignedIn: tvShorts && !!tvYoutube?.session.logged_in,
          diagnosticTier: fixedQuality,
          diagnosticEnabled:
            client === "TV" && Platform.OS === "ios" && Platform.isTV,
          onSignedInFallbackStart: claimSignedInRetry,
        });
      if (!tvLiveEnabled) return resolvePlayer(signal);
      let livePrepMs: number | undefined;
      const reportLive = (tvLive: TvLiveDiagnostic) => {
        const elapsed = Math.max(0, Date.now() - sourceResolutionStartedAt);
        if (tvLive.selected) livePrepMs ??= elapsed;
        writeVp9HlsStatus({
          code: tvLive.selected
            ? "player_source_ready"
            : "source_resolution_failed",
          hasHls: tvLive.hasHls || tvLive.localHls === true,
          canGenerateHls: false,
          prepMs: livePrepMs ?? elapsed,
          tvLive,
        });
      };
      try {
        return await resolveTvLivePlayback(
          targetId,
          signal,
          tvMetadata,
          resolvePlayer,
          reportLive,
          async (tvLive, candidates) => {
            if (!targetId) return;
            const local = await probeLiveSegments(
              candidates,
              targetId,
              signal,
              probes => {
                tvLive.probes = probes;
                reportLive({...tvLive, probes});
              },
              Constants.STREAM_HEADERS,
              {
                maxHeight: configuredQuality,
                allowHdrVp9,
                canDecodeVp9: prepareVp9Decoder,
                forceAvc,
                startHls: startTvLiveHls,
                sabr: Sabr.SabrStream,
                tvVersion: Constants.CLIENTS.TV.VERSION,
              },
            ).catch(() => undefined);
            if (local?.vp9 && !signal.aborted) {
              liveVp9.current = {
                uri: local.masterUri,
                signal,
                failed: false,
                target: videoId,
                quality: configuredQuality,
                refresh,
              };
            }
            if (local && !signal.aborted && !automatic)
              manualLiveStop.current = local.stop;
            return local;
          },
        );
      } catch (reason) {
        if (reason instanceof TvLiveUnavailableError) liveFailure = reason;
        throw reason;
      }
    };
    const publishLive = (source: TvLiveSource, tvInfo?: YTTV.VideoInfo) => {
      // Preserve the original live master (or media playlist) for AVPlayer.
      // Filtering for indexed VOD variants drops valid live renditions.
      const details =
        source.live === "tv"
          ? getElementDataFromTVVideoInfo(source.info)
          : videoDetailsFromSource(source.player, tvInfo);
      preparedDetails = {
        ...details,
        livestream: true,
        hls_manifest_url: source.uri,
        best_format: undefined,
      };
      if (source.live === "player") resolvedStreaming = source.player;
      setStartTime(playbackStartAt(undefined));
      publish(preparedDetails);
    };
    !automatic &&
      tvMetadata
        ?.then(info => {
          if (!active || sourceAbortController.signal.aborted || !info) return;
          if (tvLiveEnabled && info.basic_info.id !== targetId) return;
          resolvedTvInfo = info;
          videoTVRef.current = info;
          const currentStreaming = resolvedStreaming;
          if (preparedDetails && currentStreaming) {
            publish(
              mergeLatePlaybackMetadata(
                preparedDetails,
                videoDetailsFromSource(currentStreaming, info) as YTVideoInfo,
              ) as YTVideoInfo,
            );
          }
        })
        .catch(reason => {
          if (active) LOGGER.warn(`TV metadata unavailable: ${String(reason)}`);
        });

    if (automatic) {
      const runId = ++autoRunRef.current;
      let session: AutomaticPlaybackSession<AutomaticVideoSource> | undefined;
      let tvInfo: YTTV.VideoInfo | undefined;
      let published = false;
      setAutoState(undefined);
      const publishAutomaticSource = (source: AutomaticVideoSource) => {
        if (!active) return;
        if ("live" in source.streaming) {
          publishLive(source.streaming, tvInfo);
          published = true;
          return;
        }
        if (!published && client !== "TV")
          videoRef.current = source.streaming.info;
        const parsed = videoDetailsFromSource(source.streaming, tvInfo);
        if (source.kind === "generated-hls")
          parsed.generated_hls_url = source.uri;
        if (source.kind === "sabr-hls") parsed.sabr_hls_url = source.uri;
        publish(parsed, !published);
        published = true;
      };
      tvMetadata
        ?.then(info => {
          if (!active || !info) return;
          if (tvLiveEnabled && info.basic_info.id !== targetId) return;
          tvInfo = info;
          videoTVRef.current = info;
          if (session?.state.source) {
            published = false;
            publishAutomaticSource(session.state.source);
          }
        })
        .catch(() => {
          // Stream metadata still allows playback if TV recommendations fail.
        });

      getPlaybackCapabilities()
        .then(capabilities => {
          if (!active) return;
          const order = automaticPlaybackOrder(capabilities);
          const prepare = createAutomaticVideoPreparer({
            resolve: resolveSource,
            generate: async (streaming, av1Allowed, signal) => {
              const uri = await buildGeneratedHls(
                streaming.info,
                streaming.info.basic_info.id ?? "video",
                {
                  allowAv1: av1Allowed,
                  excludeHdrVariants,
                  fixedQuality,
                  signal,
                  subtitles: nativeSubtitleOptions(streaming),
                },
              );
              return uri
                ? {uri, dispose: () => releaseGeneratedHls(uri)}
                : undefined;
            },
            sabr: (streaming, signal) =>
              startSabrIfPossible(streaming, "sabr", {
                youtube,
                resumeSeconds: resumeFor(streaming),
                coordinateSeeks: tvSystemPlayer && !tvShorts,
                allowAv1: false,
                excludeHdrVariants,
                fixedQuality,
                signal,
              }),
            youtubeHls: (streaming, signal) =>
              pinYoutubeHls(
                streaming.info.streaming_data?.hls_manifest_url,
                fixedQuality,
                signal,
                excludeHdrVariants,
              ),
            requireYoutubeHlsReplacement: excludeHdrVariants,
            progressive: streaming =>
              decipherProgressiveUrl(
                chooseProgressiveFormat(streaming.info, {
                  excludeHdrVariants,
                }),
                youtube.session.player,
              ),
          });
          session = new AutomaticPlaybackSession({
            order,
            prepare,
            onChange: state => {
              if (!active || !session) return;
              LOGGER.info(
                `Automatic playback: attempt ${state.index + 1}/${order.length}, type=${state.type ?? "none"}, phase=${state.phase}, reason=${state.reason ?? "none"}${state.source ? `, client=${state.source.streaming.client}` : ""}`,
              );
              setAutoState({
                ...state,
                session,
                target: videoId,
                refresh,
                runId,
                sessionOrderSize: order.length,
              });
              setLoading(state.phase === "preparing");
              if (state.source) {
                if (state.phase === "starting") {
                  setStartTime(previous =>
                    positionRef.current !== undefined
                      ? playbackStartAt(positionRef.current)
                      : previous,
                  );
                  publishAutomaticSource(state.source);
                }
              } else if (state.phase === "failed") {
                setError(
                  liveFailure ?? new Error("Automatic playback exhausted"),
                );
              }
            },
          });
          session.start();
        })
        .catch(() => {
          if (active) {
            setError(new Error("Playback capabilities unavailable"));
            setLoading(false);
          }
        });
      return () => {
        active = false;
        sourceAbortController.abort();
        session?.dispose();
      };
    }

    const sourceTask = resolveSource(streamMode, sourceAbortController.signal);
    withPlaybackDeadline(
      sourceTask.then(async streaming => {
        if (!active || sourceAbortController.signal.aborted) return;
        if (!streaming) throw new Error("No video source available");
        if ("live" in streaming) {
          publishLive(streaming, resolvedTvInfo);
          setManualRetryPending(false);
          setLoading(false);
          return;
        }
        resolvedStreaming = streaming;
        const tvShortsStartup: TvShortsStartup | undefined = tvShorts
          ? {
              timestampMs: Date.now(),
              sourceMs: Math.max(0, Date.now() - sourceResolutionStartedAt),
              hlsMs: 0,
              videoIndexes: 0,
              audioIndexes: 0,
            }
          : undefined;
        const tvInfo = resolvedTvInfo;
        if (client === "TV" && Platform.OS === "ios" && Platform.isTV) {
          writeVp9HlsStatus({
            code: "tv_metadata_ready",
            requestedTier: fixedQuality,
            hasHls: !!streaming.info.streaming_data?.hls_manifest_url,
            canGenerateHls: streaming.canGenerateHls,
          });
        }
        if (client !== "TV") videoRef.current = streaming.info;
        LOGGER.info(describeStreamingData(streaming.info, streaming.client));
        const parsed = videoDetailsFromSource(streaming, tvInfo);
        const initialResumeSeconds = resumeFor(streaming);
        if (
          tvHighQuality &&
          !parsed.hls_manifest_url &&
          !(
            tvLiveEnabled &&
            tvInfo &&
            (activeTvBroadcast(tvInfo) || tvInfo.basic_info.is_upcoming)
          )
        ) {
          parsed.hls_manifest_url = matchingTvHls(
            tvInfo,
            streaming.info.basic_info.id,
          );
        }
        if (excludeHdrVariants) {
          const safeProgressiveFormat = chooseProgressiveFormat(
            streaming.info,
            {
              excludeHdrVariants: true,
              maxQualityTier: tvShorts ? 1080 : undefined,
            },
          );
          parsed.best_format = safeProgressiveFormat
            ? {
                ...parsed.best_format,
                originalFormat: safeProgressiveFormat,
                type: "audio+video",
              }
            : undefined;
        }
        if (vlcEnabled) {
          parsed.vlc_source = await resolveVlcSource(
            streaming,
            youtube,
            fixedQuality,
          );
          if (!active || sourceAbortController.signal.aborted) return;
        } else if (tvHighQuality && parsed.hls_manifest_url) {
          const plan = await prepareTvHighQualityHlsPlan({
            manifestUrl: parsed.hls_manifest_url,
            requestedTier: fixedQuality!,
            decoderAvailable: vp9Ready,
            allowHdr: allowHdrVp9,
            adaptiveSdrStartup,
            signal: sourceAbortController.signal,
          });
          parsed.quality_tiers = Array.from(
            new Set([...(parsed.quality_tiers ?? []), ...plan.availableTiers]),
          ).sort((a, b) => b - a);
          parsed.vp9_hls_url = plan.vp9Uri;
          parsed.vp9_hls_codecs = plan.vp9Codecs;
          parsed.vp9_hls_video_range = plan.vp9Uri ? "SDR" : undefined;
          parsed.vp9_hdr_hls_url = plan.hdrUri;
          parsed.vp9_hdr_hls_codecs = plan.hdrCodecs;
          parsed.vp9_hdr_hls_video_range = plan.hdrVideoRange;
          parsed.vp9_hdr_retry_hls_url = plan.hdrRetryUri;
          parsed.vp9_hdr_retry_hls_codecs = plan.hdrRetryCodecs;
          parsed.hls_manifest_url = plan.avcUri;
          parsed.hls_manifest_codecs = plan.avcCodecs;
          parsed.hls_manifest_video_range = plan.avcUri ? "SDR" : undefined;
          writeVp9HlsStatus({
            ...plan.diagnostics,
            requestedTier: fixedQuality,
          });
          // Build a capped AVC fallback only when YouTube HLS did not expose a
          // safe rendition. This path is not on the critical VP9 start path.
          parsed.generated_hls_url = shouldPrepareGeneratedAvcFallback(plan)
            ? await generateTvAvc(streaming)
            : undefined;
        } else if (tvHighQuality) {
          parsed.generated_hls_url = await generateTvAvc(streaming);
          if (!active || sourceAbortController.signal.aborted) return;
          const safeProgressiveFormat = chooseProgressiveFormat(
            streaming.info,
            {excludeHdrVariants: true, maxQualityTier: 1080},
          );
          parsed.best_format = safeProgressiveFormat
            ? {
                ...parsed.best_format,
                originalFormat: safeProgressiveFormat,
                type: "audio+video",
              }
            : undefined;
        } else {
          const hlsOptions: GeneratedHlsOptions = {
            allowAv1,
            excludeHdrVariants,
            fixedQuality,
            maxQualityTier: tvShorts ? 1080 : undefined,
            subtitles: nativeSubtitleOptions(streaming),
          };
          const prepareShort = async (timing: TvShortsStartup) => {
            if (!streaming.canGenerateHls) return undefined;
            const startedAt = Date.now();
            const controller = new AbortController();
            const abort = () => controller.abort();
            sourceAbortController.signal.addEventListener("abort", abort, {
              once: true,
            });
            try {
              return await withPlaybackDeadline(
                generateIfPossible(streaming, playbackMode, {
                  ...hlsOptions,
                  allowAv1: false,
                  shortsFormats: tvShortsHlsFormats(
                    streaming.info.streaming_data?.adaptive_formats ?? [],
                  ),
                  recoverAvcAac: {
                    signal: controller.signal,
                    claim_index: indexGate.claim,
                    on_index: entry => {
                      if (controller.signal.aborted) return;
                      if (entry.height !== undefined) timing.videoIndexes++;
                      else timing.audioIndexes++;
                    },
                  },
                }),
                7000,
                abort,
              );
            } catch {
              return undefined;
            } finally {
              sourceAbortController.signal.removeEventListener("abort", abort);
              timing.hlsMs = Math.max(0, Date.now() - startedAt);
            }
          };
          const [generated, pinnedHls] = await Promise.all([
            tvShortsStartup
              ? prepareShort(tvShortsStartup)
              : generateIfPossible(streaming, playbackMode, hlsOptions),
            pinYoutubeHls(
              parsed.hls_manifest_url,
              fixedQuality,
              sourceAbortController.signal,
              excludeHdrVariants,
              tvShorts ? 1080 : undefined,
            ),
          ]);
          parsed.generated_hls_url = generated;
          if (pinnedHls || excludeHdrVariants) {
            parsed.hls_manifest_url = pinnedHls;
          }
          if (!active) return;
          const sabr = await startSabrIfPossible(streaming, playbackMode, {
            youtube,
            resumeSeconds: initialResumeSeconds,
            coordinateSeeks: tvSystemPlayer && !tvShorts,
            allowAv1,
            excludeHdrVariants,
            fixedQuality,
            signal: sourceAbortController.signal,
          });
          if (!active || sourceAbortController.signal.aborted) {
            await sabr?.stop();
            return;
          }
          parsed.sabr_hls_url = replaceSabrSource(sabr)?.masterUri;
        }
        if (!active || sourceAbortController.signal.aborted) return;
        if (
          tvHighQuality &&
          streaming.authenticated &&
          tvYoutube &&
          !parsed.generated_hls_url &&
          !parsed.vp9_hdr_hls_url &&
          !parsed.vp9_hls_url &&
          !parsed.hls_manifest_url
        ) {
          // A slow /next must not delay successful playback or start another request.
          const reserveInfo =
            resolvedTvInfo ??
            (tvMetadata
              ? await withPlaybackDeadline(tvMetadata, 750, () => {}).catch(
                  () => undefined,
                )
              : undefined);
          if (!active || sourceAbortController.signal.aborted) return;
          const reserve = await prepareTvPlaybackFallback({
            info: reserveInfo,
            videoId: streaming.info.basic_info.id,
            signal: sourceAbortController.signal,
            gate: indexGate,
            progressiveFormat: reserveInfo
              ? chooseProgressiveFormat(reserveInfo, {
                  excludeHdrVariants: true,
                  maxQualityTier: 1080,
                })
              : undefined,
            generate: (info, signal, onIndex, onFailure) =>
              buildGeneratedHls(info, info.basic_info.id!, {
                allowAv1: false,
                fixedQuality: 1080,
                maxQualityTier: 1080,
                excludeHdrVariants: true,
                subtitles: nativeSubtitleOptions(streaming),
                recoverAvcAac: {
                  signal,
                  on_index: onIndex,
                  claim_index: indexGate.claim,
                },
                onFailure,
              }),
            sabr: (info, signal, onFailure) =>
              startSabrPlayback(info, {
                videoId: info.basic_info.id!,
                client: "TV",
                clientVersion: Constants.CLIENTS.TV.VERSION,
                allowAv1: false,
                fixedQuality: 1080,
                excludeHdrVariants: true,
                primaryAudioOnly: true,
                resumeSeconds: initialResumeSeconds,
                signal,
                onFailure,
                decipherUrl: async url =>
                  (await info.actions.session.player?.decipher(url)) ?? url,
              }),
          });
          if (!active || sourceAbortController.signal.aborted) {
            await reserve.sabr?.stop();
            return;
          }
          tvFallback = reserve.diagnostic;
          parsed.generated_hls_url = reserve.generated;
          parsed.sabr_hls_url = replaceSabrSource(reserve.sabr)?.masterUri;
          parsed.tv_progressive_url = reserve.progressive;
        }
        // Preserve the working AVC source while trying an independent 4K TV stream.
        // A successful YouTube UHD manifest always wins without any extra requests.
        if (
          tvHighQuality &&
          vp9Ready &&
          streaming.authenticated &&
          tvYoutube &&
          !parsed.vp9_hls_url &&
          !parsed.vp9_hdr_hls_url &&
          !parsed.hls_manifest_url &&
          (parsed.generated_hls_url ||
            parsed.sabr_hls_url ||
            parsed.tv_progressive_url)
        ) {
          const info =
            resolvedTvInfo ??
            (tvMetadata && !tvFallback
              ? await withPlaybackDeadline(tvMetadata, 750, () => {}).catch(
                  () => undefined,
                )
              : undefined);
          if (!active || sourceAbortController.signal.aborted) return;
          sabrVp9 = {stage: "selection", result: "unavailable"};
          const budget = Math.min(
            6500,
            VIDEO_SOURCE_TIMEOUT_MS -
              (Date.now() - sourceResolutionStartedAt) -
              1000,
          );
          if (
            budget > 500 &&
            info?.basic_info.id &&
            info.basic_info.id === streaming.info.basic_info.id &&
            info.playability_status?.status === "OK" &&
            !info.basic_info.is_live &&
            !info.basic_info.is_post_live_dvr &&
            info.streaming_data?.server_abr_streaming_url &&
            info.player_config?.media_common_config
              ?.media_ustreamer_request_config?.video_playback_ustreamer_config
          ) {
            const selected = selectSabrVp9(
              info.streaming_data.adaptive_formats ?? [],
              fixedQuality!,
              allowHdrVp9,
              sabrVp9,
            );
            if (selected) {
              const controller = new AbortController();
              const abort = () => controller.abort();
              sourceAbortController.signal.addEventListener("abort", abort, {
                once: true,
              });
              sabrVp9.stage = "open";
              sabrVp9.result = "failed";
              try {
                const operation = startSabrPlayback(info, {
                  videoId: info.basic_info.id,
                  client: "TV",
                  clientVersion: Constants.CLIENTS.TV.VERSION,
                  vp9: selected,
                  resumeSeconds: initialResumeSeconds,
                  primaryAudioOnly: true,
                  signal: controller.signal,
                  onFailure: preparationError => {
                    if (!controller.signal.aborted)
                      selected.diagnostic.failure =
                        sanitizePlaybackAttemptFailures([
                          {error: String(preparationError)},
                        ])[0];
                  },
                  decipherUrl: async url =>
                    (await info.actions.session.player?.decipher(url)) ?? url,
                }).then(async source => {
                  if (!controller.signal.aborted) return source;
                  await source?.stop().catch(() => {});
                  return undefined;
                });
                vp9Source = await withPlaybackDeadline(
                  operation,
                  budget,
                  abort,
                  "VP9 preparation timeout",
                );
              } catch (preparationError) {
                sabrVp9.result = controller.signal.aborted
                  ? "timeout"
                  : "failed";
                sabrVp9.failure = sanitizePlaybackAttemptFailures([
                  {error: String(preparationError)},
                ])[0];
              } finally {
                sourceAbortController.signal.removeEventListener(
                  "abort",
                  abort,
                );
              }
              if (!active || sourceAbortController.signal.aborted) {
                await vp9Source?.stop();
                return;
              }
              if (vp9Source) {
                sabrVp9.result = "ready";
                sabrVp9.stage = "ready";
                if (selected.track.videoRange === "SDR") {
                  parsed.vp9_hls_url = vp9Source.masterUri;
                  parsed.vp9_hls_codecs = sabrVp9.codec;
                  parsed.vp9_hls_video_range = "SDR";
                } else {
                  parsed.vp9_hdr_hls_url = vp9Source.masterUri;
                  parsed.vp9_hdr_hls_codecs = sabrVp9.codec;
                  parsed.vp9_hdr_hls_video_range = selected.track.videoRange;
                }
              }
            }
          }
        }
        if (shouldShowTvUhdFallback(manualUhd, parsed)) {
          setPlaybackNoticeKey("video.quality.avc1080Fallback");
        }
        if (client === "TV" && Platform.OS === "ios" && Platform.isTV) {
          writeVp9HlsStatus({
            code: "player_source_ready",
            requestedTier: fixedQuality,
            prepMs: Math.max(0, Date.now() - sourceResolutionStartedAt),
            tvShortsStartup,
            resumeSeconds: initialResumeSeconds,
            hasHls: !!(
              parsed.vp9_hdr_hls_url ||
              parsed.vp9_hls_url ||
              parsed.hls_manifest_url ||
              parsed.sabr_hls_url
            ),
            canGenerateHls: !!parsed.generated_hls_url,
            client: streaming.client,
            decoderAvailable: vp9Ready,
            signedIn: streaming.authenticated === true,
            attemptCodes: streaming.recoveryAttemptCodes,
            attemptFailures: streaming.recoveryAttemptFailures,
            generatedHlsFailure,
            generatedHlsIndexes: generatedHlsIndexes?.summary,
            tvFallback,
            sabrVp9,
            resolvedTvInfo: tvHighQuality
              ? summarizeTvInfo(resolvedTvInfo)
              : undefined,
            codec:
              parsed.vp9_hdr_hls_codecs ??
              parsed.vp9_hls_codecs ??
              parsed.hls_manifest_codecs,
            videoRange:
              parsed.vp9_hdr_hls_video_range ??
              parsed.vp9_hls_video_range ??
              parsed.hls_manifest_video_range ??
              "SDR",
            hdr: !!parsed.vp9_hdr_hls_url,
            adaptiveFormats: summarizeHighAdaptiveFormats(
              streaming.info.streaming_data?.adaptive_formats,
            ),
            variantCount:
              (parsed.vp9_hdr_hls_url ? 1 : 0) +
              (parsed.vp9_hls_url ? 1 : 0) +
              (parsed.hls_manifest_url ? 1 : 0) +
              (parsed.generated_hls_url ? 1 : 0) +
              (parsed.sabr_hls_url ? 1 : 0) +
              (parsed.tv_progressive_url ? 1 : 0),
          });
        }
        preparedDetails = resolvedTvInfo
          ? mergeLatePlaybackMetadata(
              parsed,
              videoDetailsFromSource(streaming, resolvedTvInfo) as YTVideoInfo,
            )
          : parsed;
        publish(preparedDetails as YTVideoInfo);
        setManualRetryPending(false);
        setLoading(false);
      }),
      VIDEO_SOURCE_TIMEOUT_MS,
      () => sourceAbortController.abort(),
      "Video playback preparation timed out",
    ).catch(reason => {
      if (active) {
        LOGGER.warn("Video source resolution failed");
        setError(reason);
        playbackAttemptRef.current.exhausted = true;
        setLadderExhausted(true);
        setManualRetryPending(false);
        setLoading(false);
      }
    });
    return () => {
      active = false;
      sourceAbortController.abort();
      vp9Source?.stop().catch(() => {});
      manualLiveStop.current = undefined;
      replaceSabrSource(undefined);
    };
  }, [
    playbackMode,
    tvLiveEnabled,
    automatic,
    allowHdrVp9,
    adaptiveSdrStartup,
    vlcEnabled,
    allowAv1,
    fixedQuality,
    manualUhd,
    videoId,
    youtube,
    tvYoutube,
    client,
    refresh,
  ]);

  // TODO: Add tracking again once reworked
  // useEffect(() => {
  //   if (appSettings.trackingEnabled) {
  //     videoRef.current?.addToWatchHistory().catch(LOGGER.warn);
  //   }
  // }, [appSettings.trackingEnabled]);

  const [httpVideoURL, setHttpVideoURL] = useState<string>();

  useEffect(() => {
    let active = true;
    setHttpVideoURL(undefined);
    if (automatic || !youtube?.actions.session.player) {
      setHttpVideoURL(undefined);
      return;
    }
    decipherProgressiveUrl(
      videoInfo?.best_format?.originalFormat,
      youtube.actions.session.player,
    ).then(url => {
      if (active) setHttpVideoURL(url);
    });
    // Keyed on the format, not the whole info: the end screen arriving later
    // replaces the info object and must not decipher the stream again.
    return () => {
      active = false;
    };
  }, [automatic, videoInfo?.best_format, youtube]);

  // The end screen and the storyboard are part of the WEB /player response
  // only: the TV response is UNPLAYABLE and the stream clients leave them out,
  // so the TV player never had the creator's end cards. They are fetched on
  // their own once the metadata is in, so they never delay the start of
  // playback. Besides TV, only the phone/tablet overlay player shows them; the
  // native controls would not use them, so they are not fetched there.
  const wantsPlayerExtras =
    client === "TV" ||
    Boolean(appSettings.ownOverlayEnabled || appSettings.vlcEnabled);
  const extrasVideoId =
    wantsPlayerExtras &&
    videoInfo &&
    (!videoInfo.endscreen || (client !== "TV" && !videoInfo.storyboard))
      ? videoInfo.id
      : undefined;

  useEffect(() => {
    if (!extrasVideoId || !youtube) {
      return;
    }
    let active = true;
    youtube
      .getBasicInfo(extrasVideoId)
      .then(info => {
        const extras = getElementDataFromVideoInfo(info);
        if (!active || (!extras.endscreen && !extras.storyboard)) {
          return;
        }
        setVideoInfo(previous =>
          previous?.id === extrasVideoId
            ? {
                ...previous,
                endscreen: previous.endscreen ?? extras.endscreen,
                storyboard: previous.storyboard ?? extras.storyboard,
              }
            : previous,
        );
      })
      .catch(LOGGER.warn);
    return () => {
      active = false;
    };
  }, [extrasVideoId, youtube]);

  /**
   * The steps available for this video (plan phase 4.1), and the one that is
   * currently playing.
   */
  const ladder = useMemo(
    () =>
      buildPlaybackLadder(
        {
          vlc: videoInfo?.vlc_source,
          sabrHlsUrl: videoInfo?.sabr_hls_url,
          generatedHlsUrl: videoInfo?.generated_hls_url,
          vp9HdrHlsUrl: videoInfo?.vp9_hdr_hls_url,
          vp9HdrRetryHlsUrl: videoInfo?.vp9_hdr_retry_hls_url,
          vp9SdrHlsUrl: videoInfo?.vp9_hls_url,
          youtubeHlsUrl: videoInfo?.hls_manifest_url,
          progressiveUrl: httpVideoURL,
          tvProgressiveUrl: videoInfo?.tv_progressive_url,
        },
        tvHighQuality && videoInfo?.sabr_hls_url ? "sabr" : playbackMode,
        vlcEnabled ? "vlc" : "native",
      ),
    [
      videoInfo?.vlc_source,
      videoInfo?.sabr_hls_url,
      videoInfo?.tv_progressive_url,
      tvHighQuality,
      videoInfo?.generated_hls_url,
      videoInfo?.vp9_hdr_hls_url,
      videoInfo?.vp9_hdr_retry_hls_url,
      videoInfo?.vp9_hls_url,
      videoInfo?.hls_manifest_url,
      httpVideoURL,
      playbackMode,
      vlcEnabled,
    ],
  );

  const [ladderIndex, setLadderIndex] = useState(0);
  const [ladderExhausted, setLadderExhausted] = useState(false);
  const [manualRetryId, setManualRetryId] = useState(0);
  const [manualRetryPending, setManualRetryPending] = useState(false);
  const ladderRef = useRef<PlaybackStep[]>([]);
  const playbackAttemptRef = useRef(new PlaybackAttemptController());
  const manualAttemptKeyRef = useRef("");
  const manualSourceIdentityRef = useRef({
    uri: undefined as string | undefined,
    id: 0,
  });

  // A new set of sources — another video, a refresh, a changed setting —
  // starts at the top again. Merely re-delivering the same steps must not
  // reset the ladder, though, or a player that just stepped down would land
  // right back on the broken step.
  useEffect(() => {
    if (!sameLadder(ladderRef.current, ladder)) {
      ladderRef.current = ladder;
      playbackAttemptRef.current.reset();
      setLadderExhausted(false);
      setLadderIndex(0);
      setManualRetryPending(false);
    }
  }, [ladder]);

  const automaticState =
    automatic &&
    autoState?.target === videoId &&
    autoState.refresh === refresh &&
    autoState.session.state.phase !== "disposed"
      ? autoState
      : undefined;
  const currentStep = automatic
    ? automaticState?.source
    : ladderExhausted || manualRetryPending
      ? undefined
      : ladder[Math.min(ladderIndex, ladder.length - 1)];
  const currentUri = currentStep?.uri;
  if (manualSourceIdentityRef.current.uri !== currentUri) {
    manualSourceIdentityRef.current = {
      uri: currentUri,
      id: manualSourceIdentityRef.current.id + 1,
    };
  }
  const manualAttemptKey = `manual:${manualRetryId}:${manualSourceIdentityRef.current.id}:${ladderIndex}`;
  manualAttemptKeyRef.current = manualAttemptKey;
  const automaticSession = automaticState?.session;
  const automaticAttemptId = automaticState?.attemptId;
  const automaticCallbacks = useMemo(
    () => ({
      current: () =>
        automaticAttemptId !== undefined &&
        automaticSession?.state.attemptId === automaticAttemptId &&
        !!automaticSession.state.source,
      fail: (_reason: string) => {
        if (automaticAttemptId !== undefined)
          automaticSession?.fail(automaticAttemptId);
      },
      active: (active: boolean) => {
        if (automaticAttemptId !== undefined)
          automaticSession?.setActive(automaticAttemptId, active);
      },
      advance: () => {
        if (automaticAttemptId !== undefined)
          automaticSession?.progress(automaticAttemptId);
      },
    }),
    [automaticSession, automaticAttemptId],
  );

  /**
   * The second playback starts at — checked against the video duration.
   *
   * Only here, because the duration comes from the metadata and is not yet
   * known when the marker is set.
   */
  const resumeSeconds =
    tvLiveEnabled && videoInfo?.livestream
      ? undefined
      : clampPlaybackResumePosition(
          startTime.seconds,
          videoInfo?.durationSeconds,
          startTime.fromPlayback,
        );

  const videoUrl = useMemo(
    () =>
      tvSystemPlayer && !tvShorts
        ? hlsResumeUri(currentUri, resumeSeconds)
        : currentUri,
    [currentUri, resumeSeconds, tvSystemPlayer, tvShorts],
  );

  useEffect(() => {
    resumeTargetRef.current =
      tvSystemPlayer && resumeSeconds !== undefined && resumeSeconds > 0
        ? resumeSeconds
        : undefined;
  }, [resumeSeconds, tvSystemPlayer, videoId]);

  useEffect(() => {
    if (startTime.seconds && resumeSeconds === undefined) {
      LOGGER.info(
        `Fortsetzungsmarke bei ${Math.floor(startTime.seconds)} s liegt am Ende des ` +
          `${videoInfo?.durationSeconds ?? "?"} s langen Videos — Start von vorn.`,
      );
    }
  }, [startTime.seconds, resumeSeconds, videoInfo?.durationSeconds]);

  const reportProgress = useCallback(
    (seconds: number) => {
      if (
        startVideoRef.current !== videoId ||
        (automatic && !automaticCallbacks.current())
      )
        return false;
      if (tvSystemPlayer) {
        const update = updatePlaybackProgress(
          positionRef.current,
          seconds,
          resumeTargetRef.current,
        );
        positionRef.current = update.position;
        if (update.resumeTargetReached) resumeTargetRef.current = undefined;
        return update.resumeTargetReached;
      } else if (Number.isFinite(seconds)) {
        positionRef.current = seconds;
        return true;
      }
      return false;
    },
    [automatic, automaticCallbacks, tvSystemPlayer, videoId],
  );

  /**
   * Reports that the current step does not work — as an error or as a stall.
   *
   * @returns whether another step was left.
   */
  const reportPlaybackFailure = useCallback(
    (reason: string, failedAttemptKey?: string) => {
      // Deliberately through refs instead of the state updater: there the logging
      // would be a side effect that React is allowed to run twice.
      const steps = ladderRef.current;
      const position = positionRef.current;
      const activeAttemptKey = manualAttemptKeyRef.current;
      if (
        failedAttemptKey !== undefined &&
        failedAttemptKey !== activeAttemptKey
      )
        return;
      const transition = playbackAttemptRef.current.fail(
        activeAttemptKey,
        steps.length,
      );
      if (transition.kind === "ignored") return;
      if (transition.kind === "exhausted") {
        manualLiveStop.current?.().catch(() => {});
        manualLiveStop.current = undefined;
        LOGGER.warn(
          `Wiedergabe gescheitert (${reason}) — keine weitere Stufe vorhanden.`,
        );
        setLadderExhausted(true);
        return;
      }

      const next = transition.index;
      LOGGER.warn(
        `Wiedergabe gescheitert (${reason}) auf Stufe ${next}/${steps.length} — ` +
          `weiter mit ${steps[next].label}${
            position !== undefined && position > 0
              ? ` ab ${Math.floor(position)} s`
              : ""
          }.`,
      );

      setLadderIndex(next);

      // The next step starts where the previous one stopped.
      if (position !== undefined) {
        setStartTime(playbackStartAt(position));
      }
    },
    [],
  );

  const reload = useCallback((continueAtSeconds?: number) => {
    positionRef.current = continueAtSeconds ?? positionRef.current;
    playbackAttemptRef.current.reset();
    setManualRetryId(previous => previous + 1);
    setManualRetryPending(true);
    setLadderIndex(0);
    setLadderExhausted(false);
    setStartTime(playbackStartAt(positionRef.current));
    setRefresh(previous => !previous);
  }, []);

  /**
   * A player that stalls or errors because the connection dropped says
   * nothing about the source. Reporting it would move on to the next source
   * type for every drop, and a longer outage would end in "unavailable".
   * Instead the failure is held back and the same source is reloaded at the
   * current position once the connection returns.
   */
  const {offline, connectionLost} = useNetworkStatus();
  const connectionLostRef = useRef(false);
  connectionLostRef.current = offline || connectionLost;
  const waitingForNetworkRef = useRef(false);
  const sourceFailure = automatic
    ? automaticCallbacks.fail
    : reportPlaybackFailure;
  const reportFailureUnlessOffline = useCallback(
    (reason: string, failedAttemptKey?: string) => {
      if (connectionLostRef.current) {
        LOGGER.info(
          `Playback stopped while offline (${reason}) — waiting for the connection.`,
        );
        waitingForNetworkRef.current = true;
        return;
      }
      const live = liveVp9.current;
      if (live && live.uri === currentUri) {
        if (
          live.failed ||
          live.signal.aborted ||
          (automatic
            ? !automaticCallbacks.current()
            : failedAttemptKey !== undefined &&
              failedAttemptKey !== manualAttemptKeyRef.current)
        )
          return;
        live.failed = true;
        reload(0);
        return;
      }
      if (automatic) sourceFailure(reason);
      else reportPlaybackFailure(reason, failedAttemptKey);
    },
    [
      automatic,
      automaticCallbacks,
      currentUri,
      reload,
      reportPlaybackFailure,
      sourceFailure,
    ],
  );
  // Follows the undebounced state too: a drop shorter than the debounce
  // never counts as a reconnect, yet the player may already be waiting.
  const networkDown = offline || connectionLost;
  useEffect(() => {
    if (networkDown || !waitingForNetworkRef.current) {
      return;
    }
    waitingForNetworkRef.current = false;
    LOGGER.info(
      `Connection is back — reloading at ${Math.floor(positionRef.current ?? 0)} s.`,
    );
    reload();
  }, [networkDown, reload]);

  const fetchNextVideoContinue = useCallback(() => {
    if (videoRef.current) {
      videoRef.current
        .getWatchNextContinuation()
        .then(info => {
          videoRef.current = info;
          const parsedData = getElementDataFromVideoInfo(info);
          parsedData.watchNextFeed &&
            setWatchNextFeed(prevData => {
              if (parsedData.watchNextFeed) {
                return [...(prevData ?? []), ...parsedData.watchNextFeed];
              }
              return prevData;
            });
        })
        .catch(LOGGER.warn);
    }
  }, []);

  /**
   * Refreshes the streaming data before it expires — plan phase 4.2.
   *
   * The segment URLs carry an `expire` of about four hours. That is enough for
   * most videos, but not for a paused one, a long one, or one that returns
   * from the background: googlevideo then answers with 403, and because a
   * stalled player reports no error, it looks like a freeze. The self-built
   * manifest is affected most — it bakes the URLs into the playlists.
   *
   * Replaces the commented-out block that used to be here: it refreshed
   * without lead time and without the position.
   */
  const expiresAt = videoInfo?.expires?.getTime();

  useEffect(() => {
    if (!expiresAt) {
      return;
    }

    // One minute of lead time, so the swap is done before the old URLs become
    // invalid.
    const delay = expiresAt - Date.now() - 60_000;

    if (delay <= 0) {
      return;
    }

    const timer = setTimeout(() => {
      LOGGER.info(
        `Streaming-Daten laufen ab — Auffrischung bei ${Math.floor(
          positionRef.current ?? 0,
        )} s.`,
      );
      setStartTime(playbackStartAt(positionRef.current));
      setRefresh(previous => !previous);
    }, delay);

    return () => clearTimeout(timer);
  }, [expiresAt]);

  // Actions:

  // const [actionVideoData, setActionVideoData] = useState<YT.VideoInfo>();
  const [actionDataOverride, setActionDataOverride] = useState<RatingOverride>(
    {},
  );
  // The override a pending request has to compare against: a later press
  // must not be rolled back by an earlier request that failed.
  const overrideRef = useRef<RatingOverride>({});

  const updateOverride = useCallback((next: RatingOverride) => {
    overrideRef.current = next;
    setActionDataOverride(next);
  }, []);

  // A rating belongs to one video.
  useEffect(() => {
    updateOverride({});
  }, [updateOverride, videoInfo?.id]);

  const actionData = useMemo(
    () =>
      videoInfo
        ? {...videoInfo, ...resolveRating(videoInfo, actionDataOverride)}
        : undefined,
    [videoInfo, actionDataOverride],
  );

  /**
   * Shows `next` right away and sends the request. When it fails, the rating
   * from before the press comes back, so the buttons never claim a rating
   * YouTube did not store. The error still reaches the caller.
   */
  const applyRating = useCallback(
    async (
      next: RatingOverride,
      request: (videoId: string) => Promise<unknown> | undefined,
    ) => {
      const id = videoInfo?.id;
      if (!id) {
        return;
      }

      const previous = overrideRef.current;
      updateOverride(next);
      try {
        const pending = request(id);
        if (!pending) {
          throw new Error("No signed-in session to rate the video with");
        }
        await pending;
      } catch (reason) {
        if (overrideRef.current === next) {
          updateOverride(previous);
        }
        throw reason;
      }
    },
    [updateOverride, videoInfo?.id],
  );

  // The TV session rates through the interaction manager, which uses the TV
  // endpoints.
  const like = useCallback(
    () => applyRating(LIKE_OVERRIDE, id => tvYoutube?.interact.like(id)),
    [applyRating, tvYoutube],
  );

  const dislike = useCallback(
    () => applyRating(DISLIKE_OVERRIDE, id => tvYoutube?.interact.dislike(id)),
    [applyRating, tvYoutube],
  );

  const removeRating = useCallback(
    () =>
      applyRating(NO_RATING_OVERRIDE, id =>
        tvYoutube?.interact.removeRating(id),
      ),
    [applyRating, tvYoutube],
  );

  // Neither the anonymous streams nor `tv.getInfo` carry tracking URLs bound to
  // the account, so the reporter fetches its own signed-in player response.
  const reportWatchHistory = useMemo(
    () =>
      createWatchHistoryReporter(() =>
        resolveWatchHistoryInfo(tvYoutube, videoId),
      ),
    [tvYoutube, videoId],
  );

  const addToWatchHistory = useCallback(
    async (seconds?: number) => {
      const sent = await reportWatchHistory(seconds);
      if (!sent) LOGGER.debug("Watch history skipped: not signed in");
    },
    [reportWatchHistory],
  );

  // A fresh tracker per video, since `addToWatchHistory` changes with it.
  const watchProgress = useMemo(
    () => createWatchProgressTracker(addToWatchHistory),
    [addToWatchHistory],
  );
  const trackingEnabled = !!appSettings.trackingEnabled;

  /** Reports player progress to the account's watch history. */
  const trackWatchProgress = useCallback(
    (currentTime: number) => {
      if (!trackingEnabled) return;
      watchProgress.progress(currentTime)?.catch(LOGGER.warn);
    },
    [trackingEnabled, watchProgress],
  );

  /** Reports the finished video to the account's watch history. */
  const trackWatchEnded = useCallback(() => {
    if (!trackingEnabled) return;
    watchProgress.ended(videoInfo?.durationSeconds)?.catch(LOGGER.warn);
  }, [trackingEnabled, watchProgress, videoInfo?.durationSeconds]);

  return {
    YTVideoInfo: videoInfo,
    loading,
    error,
    playbackNoticeKey,
    // The app's own manifest takes precedence — it carries multi-language audio
    // and, with AV1, 4K. Without it, YouTube's own (phase 2a) is the way.
    hlsManifestUrl: videoInfo?.generated_hls_url ?? videoInfo?.hls_manifest_url,
    httpVideoURL,
    /** The source currently in effect — the result of the plan phase 4.1 ladder. */
    videoUrl,
    playbackSource: currentStep,
    playbackLadderSize: automatic
      ? (automaticState?.sessionOrderSize ?? 0)
      : ladder.length,
    playbackLadderStep: automatic
      ? (automaticState?.index ?? 0) + 1
      : Math.min(ladderIndex, Math.max(ladder.length - 1, 0)) + 1,
    reportPlaybackFailure: reportFailureUnlessOffline,
    onPlaybackActive: automatic ? automaticCallbacks.active : undefined,
    onPlaybackAdvanced: automatic ? automaticCallbacks.advance : undefined,
    playbackAttemptKey: automaticState
      ? `auto:${automaticState.runId}:${automaticState.attemptId}`
      : manualAttemptKey,
    /** Why automatic playback gave up, as a message key for the screens. */
    playbackFailureKey:
      error instanceof TvLiveUnavailableError
        ? ("video.playback.liveUnavailable" as const)
        : automaticPlaybackFailureKey(automatic, automaticState),
    reportProgress,
    startTime: resumeSeconds,
    watchNextFeed,
    fetchNextVideoContinue,
    watchNextSections,
    //Actions
    actionData,
    like,
    dislike,
    removeRating,
    addToWatchHistory,
    trackWatchProgress,
    trackWatchEnded,
    refresh: reload,
  };
}
