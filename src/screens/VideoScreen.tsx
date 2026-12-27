import {
  useFocusEffect,
  useIsFocused,
  useNavigationState,
} from "@react-navigation/native";
import {NativeStackScreenProps} from "@react-navigation/native-stack";
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {
  Alert,
  Platform,
  Settings,
  StyleSheet,
  View,
  TVEventControl,
} from "react-native";

import VideoComponent from "../components/VideoComponent";
import EndCard from "../components/video/EndCard";
import VideoEndCard from "../components/video/VideoEndCard";
import VideoPlayerNative from "../components/video/VideoPlayerNative";
import VideoPlayerVLC from "../components/video/VideoPlayerVLC";
import {TVLiveChatOverlay} from "../components/video/tv/TVLiveChatOverlay";
import VideoPlayer, {
  VideoPlayerRefs,
} from "../components/video/videoPlayer/VideoPlayer";
import useVideoDetails from "../hooks/useVideoDetails";
import LOGGER from "../utils/Logger";

import {BottomMetadata} from "@/components/video/tv/BottomMetadata";
import {useAppData} from "@/context/AppDataContext";
import {useVideoSidePanel} from "@/context/VideoSidePanelContext";
import useChannelDetails from "@/hooks/useChannelDetails";
import {useNativeTextTrackSelection} from "@/hooks/video/useNativeTextTrackSelection";
import {useTVLiveChat} from "@/hooks/video/useTVLiveChat";
import {useTranslation} from "@/localization";
import {RootStackParamList} from "@/navigation/RootStackNavigator";
import {ErrorState} from "@/ui/components";
import {VideoDetailSkeleton, createVideoDetailViewModel} from "@/ui/patterns";
import {useTVRemoteEvent} from "@/ui/tv";
import {isVp9PlaybackSource} from "@/utils/PlaybackLadder";
import {formatResolutionLabel, qualityTierHeight} from "@/utils/PlaybackSize";
import {showMessage} from "@/utils/ShowFlashMessageHelper";
import {
  parseVideoQuality,
  selectedVideoQualityOption,
  VIDEO_QUALITY_HEIGHTS,
  videoQualityLabel,
  type VideoQuality,
} from "@/utils/VideoQuality";
import {writeVp9HlsStatus} from "@/utils/Vp9HlsStatus";
import {
  isVideoInfoPanelOverRoute,
  shouldPauseForNavigation,
} from "@/utils/navigation/videoInfoPlayback";
import {isNetworkError} from "@/utils/network/connectivity";

type Props = NativeStackScreenProps<RootStackParamList, "VideoScreen">;

interface PlaybackInformation {
  resolution: string;
}

interface NativeTransportAction {
  action: "like" | "comments" | "quality";
  videoId: string;
  nonce: string;
  quality?: string;
}

function readNativeTransportAction(
  value: unknown,
): NativeTransportAction | undefined {
  if (typeof value !== "string") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object") return undefined;
  const action = parsed as Record<string, unknown>;
  if (
    (action.action !== "like" &&
      action.action !== "comments" &&
      action.action !== "quality") ||
    typeof action.videoId !== "string" ||
    typeof action.nonce !== "string"
  ) {
    return undefined;
  }
  return {
    action: action.action,
    videoId: action.videoId,
    nonce: action.nonce,
    quality: typeof action.quality === "string" ? action.quality : undefined,
  };
}

// TODO: Fix if freeze if video does only provide audio!!
// TODO: Add TV remote input for suggestions https://github.com/react-native-tvos/react-native-tvos/blob/tvos-v0.64.2/README.md

// TODO: Add a button to video player to jump to beginning

export default function VideoScreen({route, navigation}: Props) {
  const {videoId, navEndpoint} = route.params;
  const {appSettings} = useAppData();
  const [qualityOverrideState, setQualityOverrideState] = useState<{
    videoId: string;
    quality: VideoQuality;
  } | null>(null);
  const qualityOverride =
    qualityOverrideState?.videoId === videoId
      ? qualityOverrideState.quality
      : null;
  const isFocused = useIsFocused();
  const isVideoInfoPanelOpen = useNavigationState(state =>
    isVideoInfoPanelOverRoute(state, route.key),
  );
  const shouldKeepSystemPlayerRunning = !shouldPauseForNavigation(
    isFocused,
    isVideoInfoPanelOpen,
  );
  const tvSystemPlayerResume =
    Platform.OS === "ios" &&
    Platform.isTV &&
    !appSettings.ownOverlayEnabled &&
    !appSettings.vlcEnabled;
  const {
    YTVideoInfo,
    videoUrl,
    loading,
    error,
    playbackNoticeKey,
    playbackSource,
    playbackLadderStep,
    playbackLadderSize,
    reportPlaybackFailure,
    onPlaybackActive,
    onPlaybackAdvanced,
    playbackAttemptKey,
    playbackFailureKey,
    reportProgress,
    startTime,
    watchNextFeed,
    fetchNextVideoContinue,
    like,
    dislike,
    removeRating,
    trackWatchProgress,
    trackWatchEnded,
    refresh,
    actionData,
  } = useVideoDetails(
    navEndpoint ?? videoId,
    "TV",
    route.params.startSeconds,
    qualityOverride,
    {
      allowHdrVp9: !appSettings.ownOverlayEnabled && !appSettings.vlcEnabled,
      tvSystemPlayer: tvSystemPlayerResume,
    },
  );
  const {parsedChannel} = useChannelDetails(
    appSettings.ownOverlayEnabled || appSettings.vlcEnabled
      ? (YTVideoInfo?.channel_id ?? "")
      : "",
  );
  const nativeTextTrack = useNativeTextTrackSelection(
    YTVideoInfo?.subtitles,
    playbackSource?.kind,
  );
  const [playbackInfos, setPlaybackInfos] = useState<PlaybackInformation>();
  const [showEndCard, setShowEndCard] = useState(false);
  // TODO: Workaround maybe replace with two components
  const [ended, setEnded] = useState(false);

  const {prepare: prepareSidePanel} = useVideoSidePanel();
  const {t} = useTranslation();
  const activeTVLive = Boolean(
    tvSystemPlayerResume &&
      (YTVideoInfo?.livestream ||
        YTVideoInfo?.originalData?.basic_info?.is_live) &&
      !YTVideoInfo?.originalData?.basic_info?.is_post_live_dvr &&
      !YTVideoInfo?.originalData?.basic_info?.is_upcoming,
  );
  const [liveChatVisible, setLiveChatVisible] = useState(true);
  const [liveChatRequested, setLiveChatRequested] = useState(false);
  const liveChat = useTVLiveChat(
    YTVideoInfo?.id ?? "",
    activeTVLive && liveChatVisible,
  );
  const toggleLiveChat = useCallback(() => {
    setLiveChatRequested(true);
    setLiveChatVisible(visible => !visible);
  }, []);
  useEffect(() => {
    setLiveChatVisible(true);
    setLiveChatRequested(false);
  }, [YTVideoInfo?.id, activeTVLive]);
  useEffect(() => {
    if (!liveChatRequested || liveChat.status !== "unavailable") return;
    const timeout = setTimeout(() => setLiveChatRequested(false), 2500);
    return () => clearTimeout(timeout);
  }, [liveChatRequested, liveChat.status]);
  useEffect(() => {
    if (playbackNoticeKey) {
      showMessage({type: "info", message: t(playbackNoticeKey)});
    }
  }, [playbackNoticeKey, t]);
  const requestedQuality = qualityOverride ?? parseVideoQuality(appSettings);
  const requestedHighTier =
    requestedQuality === "auto" || requestedQuality < 1440
      ? undefined
      : requestedQuality;
  const vp9FallbackAttempt = useRef(false);
  const vp9FallbackNotified = useRef(false);
  const vp9ObservedSourceKey = useRef<string | undefined>(undefined);
  const vp9HdrSelectedVideoId = useRef<string | undefined>(undefined);
  const playbackAttemptKeyRef = useRef(playbackAttemptKey);
  playbackAttemptKeyRef.current = playbackAttemptKey;
  useEffect(() => {
    vp9FallbackAttempt.current = false;
    vp9FallbackNotified.current = false;
    vp9ObservedSourceKey.current = undefined;
    vp9HdrSelectedVideoId.current = undefined;
  }, [videoId]);
  useEffect(() => {
    vp9ObservedSourceKey.current = undefined;
  }, [playbackSource?.kind, playbackSource?.uri, requestedHighTier]);
  const handlePlaybackFailure = useCallback(
    (reason: string, attemptKey?: string) => {
      if (
        attemptKey !== undefined &&
        attemptKey !== playbackAttemptKeyRef.current
      ) {
        return;
      }
      const sourceKind = playbackSource?.kind;
      if (isVp9PlaybackSource(sourceKind)) {
        vp9FallbackAttempt.current = true;
        if (sourceKind === "youtube-vp9-hdr-hls") {
          vp9HdrSelectedVideoId.current = videoId;
        }
        writeVp9HlsStatus({
          code: "vp9_start_failed",
          requestedTier: requestedHighTier,
          videoRange:
            sourceKind === "youtube-vp9-hdr-hls"
              ? (YTVideoInfo?.vp9_hdr_hls_video_range ?? "unknown")
              : "SDR",
          hdr: sourceKind === "youtube-vp9-hdr-hls",
        });
      }
      reportPlaybackFailure(reason, attemptKey);
    },
    [
      playbackSource?.kind,
      playbackAttemptKey,
      reportPlaybackFailure,
      requestedHighTier,
      videoId,
      YTVideoInfo?.vp9_hdr_hls_video_range,
    ],
  );
  const handlePlaybackInfoUpdate = useCallback(
    (infos: {width: number; height: number}) => {
      const sourceKind = playbackSource?.kind;
      if (isVp9PlaybackSource(sourceKind)) {
        const isHdr = sourceKind === "youtube-vp9-hdr-hls";
        const statusKey = `${playbackAttemptKey}:${sourceKind}:${requestedHighTier ?? "auto"}:${infos.width}x${infos.height}`;
        if (vp9ObservedSourceKey.current === statusKey) return;
        vp9ObservedSourceKey.current = statusKey;
        writeVp9HlsStatus({
          code: "vp9_playback_size",
          requestedTier: requestedHighTier,
          selectedTier: qualityTierHeight(infos),
          width: infos.width,
          height: infos.height,
          codec: isHdr
            ? YTVideoInfo?.vp9_hdr_hls_codecs
            : YTVideoInfo?.vp9_hls_codecs,
          videoRange: isHdr
            ? (YTVideoInfo?.vp9_hdr_hls_video_range ?? "unknown")
            : (YTVideoInfo?.vp9_hls_video_range ?? "SDR"),
          hdr: isHdr,
        });
      } else if (
        vp9FallbackAttempt.current &&
        playbackSource?.kind === "youtube-hls"
      ) {
        const statusKey = `${playbackAttemptKey}:fallback:${requestedHighTier ?? "auto"}:${infos.width}x${infos.height}`;
        if (vp9ObservedSourceKey.current === statusKey) return;
        vp9ObservedSourceKey.current = statusKey;
        writeVp9HlsStatus({
          code: "avc_fallback_selected",
          requestedTier: requestedHighTier,
          selectedTier: qualityTierHeight(infos),
          width: infos.width,
          height: infos.height,
          videoRange: "SDR",
          hdr: false,
        });
        const actualTier = qualityTierHeight(infos);
        if (
          requestedHighTier &&
          actualTier !== undefined &&
          actualTier < requestedHighTier &&
          !vp9FallbackNotified.current
        ) {
          vp9FallbackNotified.current = true;
          showMessage({type: "info", message: t("video.quality.vp9Fallback")});
        }
        vp9FallbackAttempt.current = false;
      }
    },
    [
      playbackSource?.kind,
      playbackAttemptKey,
      requestedHighTier,
      videoId,
      YTVideoInfo?.vp9_hls_codecs,
      YTVideoInfo?.vp9_hdr_hls_codecs,
      YTVideoInfo?.vp9_hdr_hls_video_range,
      YTVideoInfo?.vp9_hls_video_range,
      t,
    ],
  );
  const detailModel = useMemo(
    () =>
      YTVideoInfo
        ? createVideoDetailViewModel(YTVideoInfo, {
            translate: t,
            canOpenComments: true,
          })
        : undefined,
    [YTVideoInfo, t],
  );
  const videoPlayerRef = useRef<VideoPlayerRefs>(undefined);
  const lastTransportActionNonce = useRef<string | undefined>(undefined);
  const nativeResolutionVideoId = useRef<string | undefined>(undefined);
  const nativeTransportEnabled =
    !appSettings.ownOverlayEnabled && !appSettings.vlcEnabled;
  const nativeTransportContext = useRef({
    currentVideoId: YTVideoInfo?.id,
    liked: Boolean(actionData?.liked),
    like,
    removeRating,
    detailModel,
    queueEntries: YTVideoInfo?.playlist?.content ?? [],
    prepareSidePanel,
    navigation,
    t,
    liveChatActive: activeTVLive,
    liveChatVisible,
    toggleLiveChat,
  });
  nativeTransportContext.current = {
    currentVideoId: YTVideoInfo?.id,
    liked: Boolean(actionData?.liked),
    like,
    removeRating,
    detailModel,
    queueEntries: YTVideoInfo?.playlist?.content ?? [],
    prepareSidePanel,
    navigation,
    t,
    liveChatActive: activeTVLive,
    liveChatVisible,
    toggleLiveChat,
  };

  useFocusEffect(
    useCallback(() => {
      const currentVideoId = YTVideoInfo?.id;
      if (!nativeTransportEnabled || !videoUrl || !currentVideoId) return;

      if (nativeResolutionVideoId.current !== currentVideoId) {
        nativeResolutionVideoId.current = currentVideoId;
        Settings.set({ReactTubeTransportResolution: ""});
      }
      Settings.set({
        ReactTubeActivePlayerVideoID: currentVideoId,
        ReactTubeTransportLikeTitle: t("video.action.like"),
        ReactTubeTransportCommentsTitle: activeTVLive
          ? t(liveChatVisible ? "video.liveChat.hide" : "video.liveChat.show")
          : t("video.action.comments"),
        ReactTubeTransportLiked: Boolean(actionData?.liked),
        ReactTubeTransportQualityMenu: JSON.stringify({
          title: t("settings.videoQuality"),
          options: [
            "auto" as const,
            ...VIDEO_QUALITY_HEIGHTS.filter(tier =>
              YTVideoInfo?.quality_tiers?.includes(tier),
            ),
          ].map(value => {
            const quality = value === "auto" ? "auto" : value;
            const label = videoQualityLabel(quality as VideoQuality);
            const selectedQuality = selectedVideoQualityOption(
              qualityOverride ?? parseVideoQuality(appSettings),
              [
                "auto",
                ...VIDEO_QUALITY_HEIGHTS.filter(tier =>
                  YTVideoInfo?.quality_tiers?.includes(tier),
                ),
              ],
            );
            return {
              value: String(quality),
              title: t(label.key, label.values),
              selected: quality === selectedQuality,
            };
          }),
        }),
      });
      return () => {
        if (Settings.get("ReactTubeActivePlayerVideoID") === currentVideoId) {
          Settings.set({ReactTubeActivePlayerVideoID: ""});
        }
      };
    }, [
      nativeTransportEnabled,
      activeTVLive,
      liveChatVisible,
      videoUrl,
      YTVideoInfo?.id,
      actionData?.liked,
      YTVideoInfo?.quality_tiers,
      qualityOverride,
      appSettings.videoQuality,
      t,
    ]),
  );

  useFocusEffect(
    useCallback(() => {
      const currentVideoId = YTVideoInfo?.id;
      if (!nativeTransportEnabled || !videoUrl || !currentVideoId) return;

      lastTransportActionNonce.current = readNativeTransportAction(
        Settings.get("ReactTubeNativeTransportAction"),
      )?.nonce;

      const watchId = Settings.watchKeys(
        "ReactTubeNativeTransportAction",
        () => {
          const action = readNativeTransportAction(
            Settings.get("ReactTubeNativeTransportAction"),
          );
          if (
            !action ||
            action.videoId !== currentVideoId ||
            action.videoId !== nativeTransportContext.current.currentVideoId ||
            action.nonce === lastTransportActionNonce.current
          ) {
            return;
          }
          lastTransportActionNonce.current = action.nonce;
          const context = nativeTransportContext.current;

          if (action.action === "like") {
            (context.liked ? context.removeRating : context.like)().catch(
              likeError => {
                LOGGER.warn(likeError);
                const message =
                  likeError instanceof Error
                    ? likeError.message
                    : String(likeError);
                const needsLogin = message.includes("No signed-in session");
                Alert.alert(
                  context.t("video.action.likeError"),
                  needsLogin
                    ? context.t("video.action.likeNeedsLogin")
                    : message,
                );
              },
            );
            return;
          }
          if (action.action === "quality") {
            if (action.quality === "auto") {
              setQualityOverrideState({
                videoId: currentVideoId,
                quality: "auto",
              });
              return;
            }
            const tier = Number(action.quality);
            if (
              Number.isInteger(tier) &&
              VIDEO_QUALITY_HEIGHTS.includes(
                tier as (typeof VIDEO_QUALITY_HEIGHTS)[number],
              ) &&
              (YTVideoInfo?.quality_tiers?.includes(tier) ?? false)
            ) {
              setQualityOverrideState({
                videoId: currentVideoId,
                quality: tier as Exclude<VideoQuality, "auto">,
              });
            }
            return;
          }
          if (context.liveChatActive) {
            context.toggleLiveChat();
            return;
          }
          if (!context.detailModel) return;
          context.prepareSidePanel({
            videoId: currentVideoId,
            model: context.detailModel,
            queueEntries: context.queueEntries,
            initialTab: "comments",
          });
          context.navigation.navigate("VideoPlayerInfo");
        },
      );

      return () => Settings.clearWatch(watchId);
    }, [nativeTransportEnabled, videoUrl, YTVideoInfo?.id]),
  );

  useEffect(() => {
    return navigation.addListener("blur", () => {
      setShowEndCard(false);
      const state = navigation.getState();
      if (!isVideoInfoPanelOverRoute(state, route.key)) {
        videoPlayerRef.current?.pause();
      }
    });
  }, [navigation, route.key]);

  // TODO: Add Endcard as additional Modal on top of VideoPlayer?

  const longClickCount = useRef(0);
  useTVRemoteEvent(event => {
    // LOGGER.debug("TV Event: ", event.eventType);
    // Skip on own overlay enabled!
    if (appSettings.ownOverlayEnabled) {
      return;
    }
    if (event.eventType === "longDown" || event.eventType === "longSelect") {
      longClickCount.current = longClickCount.current + 1;
      // Workaround as Modal Close Events are not correctly reported by RN TVOS
      if (longClickCount.current % 2 === 0) {
        longClickCount.current = 0;
        if (showEndCard) {
          setShowEndCard(false);
        } else {
          setEnded(false);
          setShowEndCard(true);
        }
      }
    }
  });

  useFocusEffect(() => {
    // Enable TV Menu Key to fix issue if video not loading
    TVEventControl.enableTVMenuKey();
  });

  if (!YTVideoInfo) {
    if (error) {
      return (
        <ErrorState
          error={error}
          message={
            isNetworkError(error)
              ? undefined
              : t(playbackFailureKey ?? "video.unavailable.message")
          }
          onRetry={() => refresh()}
          title={
            isNetworkError(error) ? undefined : t("video.unavailable.title")
          }
        />
      );
    }

    return <VideoDetailSkeleton />;
  }

  if (!videoUrl && loading) return <VideoDetailSkeleton />;

  if (!videoUrl) {
    return (
      <ErrorState
        message={
          playbackFailureKey
            ? t(playbackFailureKey)
            : (YTVideoInfo.originalData.playability_status?.reason ??
              t("video.unavailable.message"))
        }
        onRetry={() => refresh()}
        title={t("video.unavailable.title")}
      />
    );
  }

  const isHdrVp9Source = playbackSource?.kind === "youtube-vp9-hdr-hls";
  const hdrWasSelectedForVideo =
    isHdrVp9Source || vp9HdrSelectedVideoId.current === videoId;

  const endscreen = YTVideoInfo.endscreen;

  return (
    <View style={styles.playerRoot}>
      {appSettings.ownOverlayEnabled || appSettings.vlcEnabled ? (
        <VideoPlayer
          // @ts-ignore Ignore mutable ref issue
          ref={videoPlayerRef}
          // @ts-ignore
          VideoComponent={
            appSettings.vlcEnabled ? VideoPlayerVLC : VideoPlayerNative
          }
          VideoComponentProps={{
            url: videoUrl,
            audioUrl: playbackSource?.audioUri,
            startPosition: startTime ? startTime * 1000 : undefined,
            videoInfo: YTVideoInfo.originalData,
            onPlaybackFailure: handlePlaybackFailure,
            onPlaybackActive,
            onPlaybackAdvanced,
            playbackAttemptKey,
            onPlaybackInfoUpdate: infos => {
              handlePlaybackInfoUpdate(infos);
              setPlaybackInfos({
                // Phase 4.3: expose the active source, fallback step, and
                // resolution so playback issues are visible without Xcode.
                resolution:
                  formatResolutionLabel(infos) +
                  (playbackSource
                    ? ` · ${playbackSource.label}` +
                      (playbackLadderSize > 1
                        ? ` (${playbackLadderStep}/${playbackLadderSize})`
                        : "")
                    : ""),
              });
            },
          }}
          metadata={{
            title: YTVideoInfo.title,
            author: YTVideoInfo.author?.name ?? "Unknown",
            authorID: YTVideoInfo.channel_id ?? "",
            // `channel.url` is the channel page, not an image — it was the
            // first choice here, so the avatar was never anything an Image
            // could load. The channel request carries the only thumbnail.
            authorThumbnailUrl: parsedChannel?.thumbnail?.url,
            onAuthorPress: () =>
              YTVideoInfo.channel_id &&
              navigation.navigate("ChannelScreen", {
                channelId: YTVideoInfo.channel_id,
              }),
            views: YTVideoInfo.short_views ?? "Unknown views",
            videoDate: YTVideoInfo.publishDate ?? "Unknown",
            liked: actionData?.liked,
            disliked: actionData?.disliked,
            onLike: () => {
              (actionData?.liked ? removeRating : like)().catch(LOGGER.warn);
            },
            onDislike: () => {
              (actionData?.disliked ? removeRating : dislike)().catch(
                LOGGER.warn,
              );
            },
            onSaveVideo: () => {
              YTVideoInfo?.id &&
                navigation.navigate("PlaylistManagerContextMenu", {
                  videoId: YTVideoInfo.id,
                });
            },
            onRefresh: async () => {
              refresh(
                await videoPlayerRef.current?.getCurrentPositionSeconds?.(),
              );
            },
            onShowDetails: () => {
              if (!detailModel) {
                return;
              }

              prepareSidePanel({
                videoId,
                model: detailModel,
                queueEntries: YTVideoInfo.playlist?.content ?? [],
              });
              navigation.navigate("VideoPlayerInfo");
            },
          }}
          videoID={YTVideoInfo.id}
          // The end card is a native modal above the player.
          remoteEnabled={!showEndCard}
          onProgress={data => {
            if (reportProgress(data.currentTime)) {
              trackWatchProgress(data.currentTime);
            }
          }}
          onEnd={() => {
            setEnded(true);
            setShowEndCard(true);
            trackWatchEnded();
          }}
          bottomContainer={
            <BottomMetadata
              YTVideoInfo={YTVideoInfo}
              watchNextFeed={watchNextFeed}
              fetchMoreNextFeed={fetchNextVideoContinue}
              seek={seconds => videoPlayerRef.current?.seek(seconds)}
            />
          }
          renderEndscreen={
            endscreen
              ? ({currentTime, forced, browsing, onElementOpened}) => (
                  <VideoEndCard
                    browsing={browsing}
                    currentTime={currentTime}
                    endcard={endscreen}
                    ignoreTiming={forced}
                    onElementOpened={onElementOpened}
                  />
                )
              : undefined
          }
          endCardStartSeconds={YTVideoInfo.endscreen?.startDuration}
          subtitles={YTVideoInfo.subtitles}
          qualityTiers={YTVideoInfo.quality_tiers}
        />
      ) : (
        <VideoComponent
          key={playbackAttemptKey}
          url={videoUrl}
          startPositionSeconds={startTime}
          startPositionAtSource={tvSystemPlayerResume}
          activeTvLive={activeTVLive}
          onPlaybackFailure={handlePlaybackFailure}
          onPlaybackActive={onPlaybackActive}
          onPlaybackAdvanced={onPlaybackAdvanced}
          playbackAttemptKey={playbackAttemptKey}
          startupTimeoutMs={
            isVp9PlaybackSource(playbackSource?.kind) ? 15_000 : undefined
          }
          appliesPreferredDisplayCriteriaAutomatically={
            Platform.OS === "ios" &&
            Platform.isTV &&
            !appSettings.ownOverlayEnabled &&
            !appSettings.vlcEnabled &&
            hdrWasSelectedForVideo
          }
          paused={!shouldKeepSystemPlayerRunning}
          videoInfo={YTVideoInfo}
          selectedTextTrack={nativeTextTrack}
          onProgress={data => {
            if (reportProgress(data.currentTime)) {
              trackWatchProgress(data.currentTime);
            }
          }}
          onEndReached={() => {
            setEnded(true);
            setShowEndCard(true);
            trackWatchEnded();
          }}
          onPlaybackInfoUpdate={infos => {
            handlePlaybackInfoUpdate(infos);
            setPlaybackInfos({resolution: formatResolutionLabel(infos)});
          }}
        />
      )}
      {activeTVLive ? (
        <TVLiveChatOverlay
          chat={liveChat}
          visible={liveChatVisible && !showEndCard}
          showUnavailable={liveChatRequested}
          t={t}
        />
      ) : null}
      <EndCard
        video={YTVideoInfo}
        visible={showEndCard}
        onCloseRequest={() => setShowEndCard(false)}
        endCard={ended}
        currentResolution={playbackInfos?.resolution}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // Letterboxing for non-16:9 videos must be black, not the theme surface
  // that would otherwise show through around the contained video.
  playerRoot: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "black",
  },
});
