import {useIsFocused} from "@react-navigation/native";
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {
  ActivityIndicator,
  Platform,
  StyleProp,
  StyleSheet,
  ViewStyle,
} from "react-native";
import Video, {
  Chapters,
  OnProgressData,
  ResizeMode,
  SelectedTrack,
  VideoRef,
} from "react-native-video";

import Logger from "../utils/Logger";

import {YTChapter, YTVideoInfo} from "@/extraction/Types";
import {
  usePlaybackWatchdog,
  withPlaybackWatchdog,
} from "@/hooks/video/usePlaybackWatchdog";
import {PlaybackSize, toPlaybackSize} from "@/utils/PlaybackSize";

const LOGGER = Logger.extend("VIDEO");

interface Props {
  /**
   * The source that currently applies.
   *
   * The ladder in `useVideoDetails` (plan phase 4.1) decides which one that
   * is — this player only plays it and reports back when it does not work.
   * Until phase 2c a second source (`hlsUrl ?? url`) lived here and displaced
   * the chosen one; that bug cost a whole device run.
   */
  url: string;
  /** Start position — carries the playback position across a ladder step. */
  startPositionSeconds?: number;
  /** tvOS system playback starts at the position in its source item. */
  startPositionAtSource?: boolean;
  /** Active Apple TV broadcasts need a larger AVPlayer forward buffer. */
  activeTvLive?: boolean;
  /**
   * Reports that this source does not work, as an error or a stall.
   * The ladder decides what follows from it.
   */
  onPlaybackFailure?: (reason: string, attemptKey?: string) => void;
  onPlaybackActive?: (active: boolean) => void;
  onPlaybackAdvanced?: () => void;
  playbackAttemptKey?: string;
  /** Shorter startup deadline for manually selected VP9 4K/1440p. */
  startupTimeoutMs?: number;
  style?: StyleProp<ViewStyle>;
  videoInfo?: YTVideoInfo;
  chapters?: YTChapter[];
  fullscreen?: boolean;
  onEndReached?: () => void;
  /**
   * Called on load and whenever the rendered size changes, e.g. when HLS
   * switches to another variant.
   */
  onPlaybackInfoUpdate?: (playbackInfos: PlaybackSize) => void;
  // Reels controls
  paused?: boolean;
  controls?: boolean;
  repeat?: boolean;
  resizeMode?: ResizeMode;
  /** Shorts stay in the foreground and do not own system playback controls. */
  backgroundPlayback?: boolean;
  onReadyForDisplay?: () => void;
  appliesPreferredDisplayCriteriaAutomatically?: boolean;
  onProgress?: (data: OnProgressData) => void;
  /**
   * Subtitle track to start with; the user can still change it in the native
   * controls. Left out, the system decides.
   */
  selectedTextTrack?: SelectedTrack;
  /**
   * Position to jump to. A new object seeks again, even to the same second,
   * so a caller can repeat a seek without the player owning that state.
   */
  seekTo?: {seconds: number};
}

export default function VideoComponent({
  url,
  startPositionSeconds,
  startPositionAtSource = false,
  activeTvLive = false,
  onPlaybackFailure,
  onPlaybackActive,
  onPlaybackAdvanced,
  playbackAttemptKey,
  startupTimeoutMs,
  videoInfo,
  fullscreen,
  style,
  paused,
  controls,
  repeat,
  resizeMode,
  backgroundPlayback = true,
  appliesPreferredDisplayCriteriaAutomatically,
  selectedTextTrack,
  seekTo,
  ...callbacks
}: Props) {
  const playerRef = useRef<VideoRef>(undefined);
  const [loading, setLoading] = useState(true);
  // Metadata is fixed for this keyed source so late detail updates cannot
  // replace the active native item or reset its resume position.
  const sourceMetadataRef = useRef({
    uri: url,
    metadata: {
      title: videoInfo?.title,
      subtitle: videoInfo?.author?.name,
      description: videoInfo?.description,
      imageUri: videoInfo?.thumbnailImage?.url,
    },
  });
  if (sourceMetadataRef.current.uri !== url) {
    sourceMetadataRef.current = {
      uri: url,
      metadata: {
        title: videoInfo?.title,
        subtitle: videoInfo?.author?.name,
        description: videoInfo?.description,
        imageUri: videoInfo?.thumbnailImage?.url,
      },
    };
  }
  const sourceMetadata = sourceMetadataRef.current.metadata;
  const sourceKey = useMemo(
    () =>
      JSON.stringify([
        playbackAttemptKey ?? url,
        startPositionAtSource ? startPositionSeconds : undefined,
      ]),
    [playbackAttemptKey, startPositionAtSource, startPositionSeconds, url],
  );
  const source = useMemo(
    () => ({
      uri: url,
      metadata: sourceMetadata,
      ...(startPositionAtSource &&
      startPositionSeconds !== undefined &&
      startPositionSeconds > 0
        ? {startPosition: startPositionSeconds * 1000}
        : {}),
    }),
    [startPositionAtSource, startPositionSeconds, sourceMetadata, url],
  );

  useEffect(() => {
    setLoading(true);
  }, [sourceKey]);

  useEffect(() => {
    if (seekTo) {
      playerRef.current?.seek(seekTo.seconds);
    }
  }, [seekTo]);
  const isFocused = useIsFocused();
  const reportFailure = useCallback(
    (reason: string) => onPlaybackFailure?.(reason, playbackAttemptKey),
    [onPlaybackFailure, playbackAttemptKey],
  );

  const watchdog = usePlaybackWatchdog({
    sourceKey,
    paused: paused ?? !isFocused,
    onFailure: reportFailure,
    onActive: onPlaybackActive,
    onAdvance: onPlaybackAdvanced,
    timeoutMs: startupTimeoutMs,
    preserveNativePause: startPositionAtSource,
  });

  const parsedChapters = useMemo(() => {
    return videoInfo?.chapters?.map(mapChapters) ?? [];
  }, [videoInfo?.chapters]);

  useEffect(() => {
    if (fullscreen) {
      playerRef.current?.presentFullscreenPlayer();
    } else {
      playerRef.current?.dismissFullscreenPlayer();
    }
  }, [fullscreen]);

  const videoURL = url;

  const reportPlaybackSize = (data?: {width?: number; height?: number}) => {
    const size = toPlaybackSize(data);
    if (size) {
      callbacks.onPlaybackInfoUpdate?.(size);
    }
  };

  return (
    <>
      <Video
        key={sourceKey}
        // @ts-ignore
        ref={playerRef}
        source={source}
        preferredForwardBufferDuration={
          Platform.OS === "ios" && Platform.isTV && activeTvLive
            ? 12
            : undefined
        }
        style={(style as any) ?? [styles.fullScreen, StyleSheet.absoluteFill]}
        controls={controls !== undefined ? controls : true}
        appliesPreferredDisplayCriteriaAutomatically={
          appliesPreferredDisplayCriteriaAutomatically
        }
        paused={paused !== undefined ? paused : !isFocused}
        // On Apple TV, keep AVPlayerViewController embedded in this full-screen
        // view. Its native controls still work, and transparent React Native
        // panels can open above it without being hidden by a presented modal.
        fullscreen={
          Platform.OS === "ios" && Platform.isTV ? false : (fullscreen ?? true)
        }
        fullscreenOrientation={"landscape"}
        repeat={repeat}
        resizeMode={resizeMode ?? ResizeMode.CONTAIN}
        chapters={parsedChapters}
        selectedTextTrack={selectedTextTrack}
        playInBackground={Platform.isTV ? undefined : backgroundPlayback}
        pictureInPicture={backgroundPlayback}
        // @ts-ignore type error?
        ignoreSilentSwitch={"ignore"}
        showNotificationControls={backgroundPlayback}
        // Android only emits bandwidth events when asked to; iOS emits them
        // whenever a handler is set.
        reportBandwidth
        onReadyForDisplay={() => {
          setLoading(false);
          callbacks.onReadyForDisplay?.();
        }}
        // Event listener
        onLoad={(data: any) => {
          LOGGER.debug(
            `Video geladen (${describeSource(videoURL)}): ` +
              `${data?.naturalSize?.width}x${data?.naturalSize?.height}, ` +
              `${data?.audioTracks?.length ?? 0} Tonspur(en)`,
          );
          setLoading(false);
          reportPlaybackSize(data?.naturalSize);

          // Non-tvOS callers keep the existing post-load seek behavior.
          if (
            !startPositionAtSource &&
            startPositionSeconds &&
            startPositionSeconds > 0
          ) {
            playerRef.current?.seek?.(startPositionSeconds);
          }
        }}
        // The load event only knows the first HLS variant; adaptive switches
        // afterwards arrive here with the newly rendered size.
        onBandwidthUpdate={data => reportPlaybackSize(data)}
        {...withPlaybackWatchdog(watchdog, {
          onProgress: callbacks.onProgress,
          onError: error => {
            setLoading(false);
            LOGGER.warn(
              `Player error (${describeSource(videoURL)}): ${error?.error?.errorCode ?? "unknown"}`,
            );
          },
          onEnd: () => {
            LOGGER.debug("End reached");
            callbacks.onEndReached?.();
          },
        })}
        onLoadStart={() => {
          setLoading(true);
          LOGGER.debug(`Video lädt… (${describeSource(videoURL)})`);
        }}
      />
      {loading ? (
        <ActivityIndicator style={styles.activityIndicator} size={"large"} />
      ) : null}
    </>
  );
}

/** Short source name for the log, so it is clear what actually played. */
function describeSource(uri?: string) {
  if (!uri) return "keine Quelle";
  // The self-built master arrives as a `data:` URI — AVPlayer does not accept
  // it via `file://` (see GeneratedHls.ts).
  if (uri.startsWith("data:")) return "eigenes HLS";
  if (uri.includes(".m3u8")) return "YouTube-HLS";
  return "progressiv";
}

const styles = StyleSheet.create({
  fullScreen: {
    position: "absolute",
    top: 0,
    left: 0,
    bottom: 0,
    right: 0,
  },
  activityIndicator: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
  },
});

function mapChapters(chapter: YTChapter) {
  return {
    title: chapter.title,
    startTime: chapter.startDuration,
    endTime: chapter.endDuration,
    // Artwork for the chapter list of the native tvOS player. The patched
    // library loads it after playback has started.
    uri: chapter.thumbnailImage?.url,
  } as Chapters;
}
