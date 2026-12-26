import {
  useFocusEffect,
  useIsFocused,
  useNavigation,
  useNavigationState,
} from "@react-navigation/native";
import {NativeStackScreenProps} from "@react-navigation/native-stack";
import React, {useCallback, useEffect, useState} from "react";
import {Platform, StyleSheet, TVEventControl, View} from "react-native";

import {
  type ShortEntrance,
  type ShortFocusSlot,
  TVShortItem,
} from "@/components/shorts/tv/TVShortItem";
import {
  getShortsWindow,
  interpretShortsRemoteEvent,
  shouldHandleShortsIntent,
  shouldPrefetchShorts,
  stepShortIndex,
} from "@/components/shorts/tv/shortsQueueModel";
import {useShortsQueue} from "@/hooks/video/useShortsQueue";
import {useTranslation} from "@/localization";
import {
  RootStackParamList,
  type RootNavProp,
} from "@/navigation/RootStackNavigator";
import {shortsStartSelector} from "@/screens/tv/shortsFeedModel";
import {AppText, EmptyState} from "@/ui/components";
import {useAppTheme} from "@/ui/theme";
import {useTVRemoteEvent} from "@/ui/tv";
import {isVideoInfoPanelOverRoute} from "@/utils/navigation/videoInfoPlayback";

type Props = NativeStackScreenProps<RootStackParamList, "VideoScreen">;

const remotePlatform = Platform.OS === "android" ? "android" : "ios";

/**
 * Full-screen shorts player for TV. Up and down on the remote move through
 * YouTube's shorts sequence, select on the video pauses it, and the actions
 * beside it stay reachable with left and right.
 */
export default function ShortsScreen({route}: Props) {
  const {videoId} = route.params;
  const {
    videoIds,
    hasMore,
    fetchMore,
    retry,
    authenticated,
    waitingForAuthentication,
  } = useShortsQueue(videoId, {personalizedOnly: true});
  const navigation = useNavigation<RootNavProp>();
  const {t} = useTranslation();
  const {theme} = useAppTheme();
  const isFocused = useIsFocused();
  const isVideoInfoPanelOpen = useNavigationState(state =>
    isVideoInfoPanelOverRoute(state, route.key),
  );

  const [index, setIndex] = useState(0);
  // Give the first visible Short exclusive access to playback preparation.
  // The queue itself stays navigable while the first frame is loading.
  const [preloadNext, setPreloadNext] = useState(
    !(Platform.OS === "ios" && Platform.isTV),
  );
  const allowPreload = useCallback(() => setPreloadNext(true), []);
  const [entrance, setEntrance] = useState<ShortEntrance>(0);
  const [paused, setPaused] = useState(false);
  const [focusSlot, setFocusSlot] = useState<ShortFocusSlot>("video");
  const activeVideoId = videoIds[index];

  useEffect(() => {
    if (authenticated && activeVideoId) {
      shortsStartSelector.markSeen(activeVideoId);
    }
  }, [activeVideoId, authenticated]);

  useEffect(() => {
    if (preloadNext && shouldPrefetchShorts(index, videoIds.length)) {
      fetchMore();
    }
  }, [fetchMore, index, preloadNext, videoIds.length]);

  const step = useCallback(
    (intent: "next" | "previous") => {
      const next = stepShortIndex(index, intent, videoIds.length);
      if (next === index) {
        return;
      }
      // Moving back keeps the item we just left mounted as the next one.
      if (intent === "previous") allowPreload();
      setEntrance(intent === "next" ? 1 : -1);
      setPaused(false);
      setIndex(next);
    },
    [allowPreload, index, videoIds.length],
  );

  // Only while this screen is on top: the comments panel is a modal above it
  // and needs up and down for its own list.
  useTVRemoteEvent(event => {
    const intent = interpretShortsRemoteEvent(event, remotePlatform);
    if (!shouldHandleShortsIntent(intent, isFocused, isVideoInfoPanelOpen)) {
      return;
    }
    if (intent === "togglePlay") {
      setPaused(previous => !previous);
    } else if (intent && isFocused) {
      step(intent);
    }
  }, isFocused || isVideoInfoPanelOpen);

  useFocusEffect(
    useCallback(() => {
      // The menu key has to leave the player even while a short is loading.
      TVEventControl.enableTVMenuKey();
    }, []),
  );

  if (!authenticated) {
    return (
      <View style={[styles.gate, {backgroundColor: theme.colors.background}]}>
        {waitingForAuthentication ? (
          <AppText color={"textSecondary"} variant={"body"}>
            {t("common.loading")}
          </AppText>
        ) : (
          <EmptyState
            actionLabel={t("navigation.login")}
            message={t("shorts.login.message")}
            onAction={() => navigation.navigate("LoginScreen")}
            title={t("shorts.login.title")}
          />
        )}
      </View>
    );
  }

  const shortsWindow = getShortsWindow(videoIds, index, preloadNext);

  return (
    <View style={styles.root}>
      {/* Keyed by video id: a short keeps its instance, and with it its
          loaded streams and buffered player, while its role changes. */}
      {shortsWindow.map(({videoId: id, role}) => (
        <TVShortItem
          key={id}
          entrance={entrance}
          focusSlot={focusSlot}
          hasNext={index < videoIds.length - 1 || hasMore}
          canRetryQueue={index === videoIds.length - 1 && !hasMore}
          hasPrevious={index > 0}
          onFocusSlot={setFocusSlot}
          onFirstPlayback={
            !preloadNext && role === "active" ? allowPreload : undefined
          }
          onRetryQueue={retry}
          onTogglePause={() => setPaused(previous => !previous)}
          paused={paused}
          role={role}
          videoId={id}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  gate: {
    flex: 1,
    justifyContent: "center",
    padding: 48,
  },
  root: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "black",
  },
});
