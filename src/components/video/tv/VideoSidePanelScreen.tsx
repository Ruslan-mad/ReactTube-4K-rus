import {useFocusEffect} from "@react-navigation/native";
import type {NativeStackScreenProps} from "@react-navigation/native-stack";
import React, {useCallback, useEffect, useRef, useState} from "react";
import {StyleSheet, View, type Pressable} from "react-native";

import {
  VideoPanelSurface,
  VideoSidePanel,
  type VideoSidePanelTab,
} from "./VideoSidePanel";

import {useVideoSidePanel} from "@/context/VideoSidePanelContext";
import {useCommentReplies} from "@/hooks/comments/useCommentReplies";
import useVideoComments from "@/hooks/comments/useVideoComments";
import type {RootStackParamList} from "@/navigation/RootStackNavigator";
import {
  CommentRepliesPage,
  type OpenCommentReplies,
} from "@/ui/patterns/CommentList";

type Props = NativeStackScreenProps<RootStackParamList, "VideoPlayerInfo">;

/** Keep the list and its scroll position mounted underneath the replies route. */
export function VideoSidePanelScreen({navigation, route}: Props) {
  const {data, clear, replySelection} = useVideoSidePanel();
  const [tab, setTab] = useState<VideoSidePanelTab>(
    data?.initialTab ?? "details",
  );
  const focusReturnRef = useRef<React.ElementRef<typeof Pressable> | null>(
    null,
  );
  const comments = useVideoComments(
    data?.videoId ?? "",
    Boolean(data) && tab === "comments",
  );

  useEffect(() => {
    setTab(data?.initialTab ?? "details");
  }, [data]);

  useEffect(() => {
    if (!data && navigation.isFocused()) navigation.goBack();
  }, [data, navigation]);

  useEffect(() => {
    if (!data) return;
    return () => clear(data);
  }, [clear, data]);

  useFocusEffect(
    useCallback(() => {
      if (!focusReturnRef.current) return;
      const frame = requestAnimationFrame(() => {
        if (!navigation.isFocused()) return;
        focusReturnRef.current?.requestTVFocus();
        focusReturnRef.current = null;
      });
      return () => cancelAnimationFrame(frame);
    }, [navigation]),
  );

  const openReplies = useCallback<OpenCommentReplies>(
    (parent, control) => {
      if (!navigation.isFocused()) return;
      focusReturnRef.current = control;
      navigation.navigate("VideoCommentReplies", {
        sessionKey: replySelection.select(parent),
        panelKey: route.key,
      });
    },
    [navigation, replySelection, route.key],
  );

  if (!data) return null;
  return (
    <View style={styles.screen}>
      <VideoSidePanel
        comments={comments}
        model={data.model}
        onClose={() => {
          if (navigation.isFocused()) navigation.goBack();
        }}
        onOpenReplies={openReplies}
        onTabChange={setTab}
        queueEntries={data.queueEntries}
        tab={tab}
        visible
      />
    </View>
  );
}

type ReplyProps = NativeStackScreenProps<
  RootStackParamList,
  "VideoCommentReplies"
>;

/**
 * UIKit can dismiss a presented controller before JS receives Menu. Giving
 * replies their own controller makes native dismissal and JS Back agree.
 */
export function VideoCommentRepliesScreen({navigation, route}: ReplyProps) {
  const {replySelection} = useVideoSidePanel();
  const {sessionKey, panelKey} = route.params;
  const [parent] = useState(() => replySelection.read(sessionKey));
  const replies = useCommentReplies(
    parent?.thread,
    Boolean(parent),
    sessionKey,
  );

  useEffect(() => {
    if (!parent && navigation.isFocused()) navigation.goBack();
    return () => replySelection.release(sessionKey);
  }, [navigation, parent, replySelection, sessionKey]);

  if (!parent) return null;
  return (
    <View style={styles.screen}>
      <VideoPanelSurface>
        <CommentRepliesPage
          comments={replies.comments}
          count={parent.replyCount}
          error={replies.error}
          hasMore={replies.hasMore}
          loading={replies.loading}
          loadingMore={replies.loadingMore}
          onBack={() => {
            if (navigation.isFocused()) navigation.goBack();
          }}
          onClosePanel={() => {
            if (!navigation.isFocused()) return;
            const state = navigation.getState();
            navigation.pop(
              state.routes[state.index - 1]?.key === panelKey ? 2 : 1,
            );
          }}
          onEndReached={replies.fetchMore}
          onRetry={replies.retry}
          parent={parent}
        />
      </VideoPanelSurface>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
});
