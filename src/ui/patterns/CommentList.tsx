import {MaterialIcons} from "@expo/vector-icons";
import {BottomSheetFlatList} from "@gorhom/bottom-sheet";
import {Image} from "expo-image";
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TVFocusGuideView,
  View,
  type ListRenderItem,
} from "react-native";

import {createCommentViewModel} from "./commentModel";

import type {YTComment} from "@/extraction/Types";
import {useCommentReplies} from "@/hooks/comments/useCommentReplies";
import {useTranslation} from "@/localization";
import {
  AppIconButton,
  AppText,
  EmptyState,
  ErrorState,
  Skeleton,
} from "@/ui/components";
import {useAppTheme} from "@/ui/theme";
import {useTVOverscanInsets} from "@/ui/tv";

const avatarSize = 36;
const skeletonCount = 4;

interface CommentListProps {
  comments: YTComment[];
  loading: boolean;
  loadingMore: boolean;
  error?: unknown;
  onRetry: () => void;
  onEndReached: () => void;
  /** Inside a bottom sheet the list has to be the sheet's own scrollable. */
  inSheet?: boolean;
  onClosePanel?: () => void;
}

/**
 * Comments with their own loading, empty, and error states. Shared by the
 * phone sheet and the TV side panel so both show the same entry and the same
 * failure text.
 */
export function CommentList({
  comments,
  loading,
  loadingMore,
  error,
  onRetry,
  onEndReached,
  onClosePanel,
  inSheet = false,
}: CommentListProps) {
  const {theme} = useAppTheme();
  const {t} = useTranslation();
  const renderItem = useCallback<ListRenderItem<YTComment>>(
    ({item}) => <CommentRow comment={item} />,
    [],
  );

  if (Platform.isTV) {
    return (
      <TVCommentList
        {...{
          comments,
          error,
          loading,
          loadingMore,
          onEndReached,
          onClosePanel,
          onRetry,
        }}
      />
    );
  }

  if (loading) {
    return (
      <View
        accessibilityLabel={t("video.comments.loading")}
        accessibilityRole={"progressbar"}
        style={[
          styles.loading,
          {padding: theme.spacing.lg, gap: theme.spacing.lg},
        ]}>
        {Array.from({length: skeletonCount}).map((_, index) => (
          <View key={index} style={{gap: theme.spacing.sm}}>
            <Skeleton height={16} width={"40%"} />
            <Skeleton height={14} />
            <Skeleton height={14} width={"70%"} />
          </View>
        ))}
      </View>
    );
  }

  if (error) {
    return (
      <ErrorState
        message={t("video.comments.error.message")}
        onRetry={onRetry}
        title={t("video.comments.error.title")}
      />
    );
  }

  if (comments.length === 0) {
    return (
      <View style={styles.empty} testID={"comment-list-empty"}>
        <EmptyState
          message={t("video.comments.empty.message")}
          title={t("video.comments.empty.title")}
        />
      </View>
    );
  }

  const List = inSheet ? BottomSheetFlatList : FlatList;

  return (
    <List
      ListFooterComponent={
        loadingMore ? (
          <ActivityIndicator
            accessibilityLabel={t("video.comments.loading")}
            color={theme.colors.textSecondary}
            style={{padding: theme.spacing.lg}}
          />
        ) : undefined
      }
      contentContainerStyle={{
        padding: theme.spacing.lg,
        gap: theme.spacing.lg,
        flexGrow: 1,
      }}
      data={comments}
      keyExtractor={(item: YTComment, index: number) =>
        // An id is expected, but a page that arrives without one must not
        // collapse every row onto the same key.
        item.id || `comment-${index}`
      }
      onEndReached={onEndReached}
      onEndReachedThreshold={0.6}
      renderItem={renderItem}
      style={styles.list}
      testID={"comment-list"}
    />
  );
}

function TVCommentList({
  comments,
  loading,
  loadingMore,
  error,
  onRetry,
  onEndReached,
  onClosePanel,
}: CommentListProps) {
  const {theme} = useAppTheme();
  const overscan = useTVOverscanInsets();
  const {t} = useTranslation();
  const [replyParent, setReplyParent] = useState<YTComment>();
  const focusReturnRef = useRef<React.ElementRef<typeof Pressable> | null>(
    null,
  );
  const dismissRequestedRef = useRef(false);
  const closePanelAfterRepliesRef = useRef(false);
  const replies = useCommentReplies(replyParent?.thread, Boolean(replyParent));

  const closeReplies = useCallback(() => {
    if (dismissRequestedRef.current) return;
    dismissRequestedRef.current = true;
    setReplyParent(undefined);
  }, []);

  const restoreCommentFocus = useCallback(() => {
    closeReplies();
    if (closePanelAfterRepliesRef.current) {
      closePanelAfterRepliesRef.current = false;
      onClosePanel?.();
      return;
    }
    requestAnimationFrame(() => {
      focusReturnRef.current?.requestTVFocus();
      dismissRequestedRef.current = false;
    });
  }, [closeReplies, onClosePanel]);

  const closePanelFromReplies = useCallback(() => {
    closePanelAfterRepliesRef.current = true;
    closeReplies();
  }, [closeReplies]);

  return (
    <View style={styles.tvRoot}>
      <View style={styles.tvPage}>
        {loading ? (
          <CommentLoadingState />
        ) : error ? (
          <ErrorState
            message={t("video.comments.error.message")}
            onRetry={onRetry}
            title={t("video.comments.error.title")}
          />
        ) : comments.length === 0 ? (
          <View style={styles.empty} testID={"comment-list-empty"}>
            <EmptyState
              message={t("video.comments.empty.message")}
              title={t("video.comments.empty.title")}
            />
          </View>
        ) : (
          <ScrollView
            contentContainerStyle={{
              padding: theme.spacing.lg,
              gap: theme.spacing.lg,
            }}
            onScroll={event => {
              const {contentOffset, contentSize, layoutMeasurement} =
                event.nativeEvent;
              const remaining =
                contentSize.height - contentOffset.y - layoutMeasurement.height;
              if (remaining < layoutMeasurement.height) onEndReached();
            }}
            scrollEventThrottle={64}
            style={styles.list}
            testID={"comment-list"}>
            {comments.map((comment, index) => (
              <CommentRow
                comment={comment}
                key={comment.id || `comment-${index}`}
                onOpenReplies={(selected, control) => {
                  focusReturnRef.current = control;
                  dismissRequestedRef.current = false;
                  setReplyParent(selected);
                }}
              />
            ))}
            {loadingMore ? <CommentLoadingMore /> : null}
          </ScrollView>
        )}
      </View>
      <Modal
        animationType={"none"}
        onDismiss={restoreCommentFocus}
        onRequestClose={closeReplies}
        presentationStyle={"overFullScreen"}
        transparent
        visible={Boolean(replyParent)}>
        {replyParent ? (
          <View
            style={[
              styles.replyModalSurface,
              {
                backgroundColor: theme.colors.surface,
                paddingTop: theme.spacing.lg + overscan.top,
                paddingBottom: theme.spacing.lg + overscan.bottom,
                paddingStart: theme.spacing.lg,
                paddingEnd: theme.spacing.lg + overscan.right,
              },
            ]}>
            <CommentRepliesPage
              comments={replies.comments}
              count={replyParent.replyCount}
              error={replies.error}
              hasMore={replies.hasMore}
              loading={replies.loading}
              loadingMore={replies.loadingMore}
              onBack={closeReplies}
              onClosePanel={closePanelFromReplies}
              onEndReached={replies.fetchMore}
              onRetry={replies.retry}
              parent={replyParent}
            />
          </View>
        ) : null}
      </Modal>
    </View>
  );
}

function CommentLoadingState() {
  const {theme} = useAppTheme();
  const {t} = useTranslation();

  return (
    <View
      accessibilityLabel={t("video.comments.loading")}
      accessibilityRole={"progressbar"}
      style={[
        styles.loading,
        {padding: theme.spacing.lg, gap: theme.spacing.lg},
      ]}
      testID={"comment-replies-loading"}>
      {Array.from({length: skeletonCount}).map((_, index) => (
        <View key={index} style={{gap: theme.spacing.sm}}>
          <Skeleton height={16} width={"40%"} />
          <Skeleton height={14} />
          <Skeleton height={14} width={"70%"} />
        </View>
      ))}
    </View>
  );
}

function CommentLoadingMore() {
  const {theme} = useAppTheme();
  const {t} = useTranslation();
  return (
    <ActivityIndicator
      accessibilityLabel={t("video.comments.loading")}
      color={theme.colors.textSecondary}
      style={{padding: theme.spacing.lg}}
    />
  );
}

interface CommentRepliesPageProps {
  parent: YTComment;
  count?: string;
  comments: YTComment[];
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error?: unknown;
  onBack: () => void;
  onClosePanel?: () => void;
  onRetry: () => void;
  onEndReached: () => void;
}

function CommentRepliesPage({
  parent,
  count,
  comments,
  loading,
  loadingMore,
  hasMore,
  error,
  onBack,
  onClosePanel,
  onRetry,
  onEndReached,
}: CommentRepliesPageProps) {
  const {theme} = useAppTheme();
  const {t} = useTranslation();
  const [contentHeight, setContentHeight] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const autoPageCount = useRef(0);

  useEffect(() => {
    if (
      loading ||
      loadingMore ||
      error ||
      !hasMore ||
      comments.length === 0 ||
      viewportHeight === 0 ||
      contentHeight > viewportHeight + 1 ||
      autoPageCount.current >= 3
    ) {
      return;
    }

    autoPageCount.current += 1;
    onEndReached();
  }, [
    comments.length,
    contentHeight,
    error,
    hasMore,
    loading,
    loadingMore,
    onEndReached,
    viewportHeight,
  ]);

  return (
    <TVFocusGuideView
      autoFocus
      style={[styles.tvRepliesPage, {gap: theme.spacing.md}]}
      testID={"comment-replies"}>
      <View style={[styles.replyHeader, {gap: theme.spacing.sm}]}>
        <AppIconButton
          accessibilityLabel={t("common.back")}
          hasTVPreferredFocus
          icon={"arrow-back"}
          onPress={onBack}
        />
        <AppText numberOfLines={1} variant={"titleSmall"}>
          {t("video.comments.replies", {count: count ?? "1"})}
        </AppText>
        <AppIconButton
          accessibilityLabel={t("video.panel.close")}
          icon={"close"}
          onPress={onClosePanel}
        />
      </View>
      <View style={{gap: theme.spacing.xs}}>
        <AppText
          color={"textSecondary"}
          numberOfLines={1}
          variant={"labelSmall"}>
          {parent.author?.name ?? ""}
        </AppText>
        <AppText numberOfLines={3} variant={"bodySmall"}>
          {parent.text}
        </AppText>
      </View>
      <View
        onLayout={event => setViewportHeight(event.nativeEvent.layout.height)}
        style={styles.replyContent}>
        {loading ? (
          <CommentLoadingState />
        ) : error ? (
          <ErrorState
            message={t("video.comments.replies.error.message")}
            onRetry={onRetry}
            title={t("video.comments.replies.error.title")}
          />
        ) : comments.length === 0 ? (
          <View style={styles.empty} testID={"comment-replies-empty"}>
            <EmptyState
              message={t("video.comments.replies.empty.message")}
              title={t("video.comments.replies.empty.title")}
            />
          </View>
        ) : (
          <ScrollView
            contentContainerStyle={{
              padding: theme.spacing.lg,
              gap: theme.spacing.lg,
            }}
            onContentSizeChange={(_, height) => setContentHeight(height)}
            onScroll={event => {
              const {contentOffset, contentSize, layoutMeasurement} =
                event.nativeEvent;
              const remaining =
                contentSize.height - contentOffset.y - layoutMeasurement.height;
              if (remaining < layoutMeasurement.height) onEndReached();
            }}
            scrollEventThrottle={64}
            style={styles.list}
            testID={"comment-replies-list"}>
            {comments.map((comment, index) => (
              <CommentRow
                comment={comment}
                key={comment.id || `reply-${index}`}
              />
            ))}
            {loadingMore ? <CommentLoadingMore /> : null}
          </ScrollView>
        )}
      </View>
    </TVFocusGuideView>
  );
}

interface CommentRowProps {
  comment: YTComment;
  onOpenReplies?: (
    comment: YTComment,
    control: React.ElementRef<typeof Pressable> | null,
  ) => void;
}

function CommentRow({comment, onOpenReplies}: CommentRowProps) {
  const {theme} = useAppTheme();
  const {t} = useTranslation();
  const [focused, setFocused] = useState(false);
  const rowRef = useRef<React.ElementRef<typeof Pressable> | null>(null);
  const canOpenReplies = Boolean(
    Platform.isTV && onOpenReplies && comment.hasReplies && comment.thread,
  );
  const openRepliesLabel = t("video.comments.showReplies", {
    count: comment.replyCount ?? "1",
  });
  const model = useMemo(
    () => createCommentViewModel(comment, {translate: t}),
    [comment, t],
  );

  return (
    <Pressable
      ref={rowRef}
      accessibilityLabel={model.accessibilityLabel}
      accessibilityRole={canOpenReplies ? "button" : "text"}
      collapsable={false}
      focusable={Platform.isTV}
      onBlur={() => setFocused(false)}
      onFocus={() => setFocused(true)}
      onPress={
        canOpenReplies
          ? () => onOpenReplies?.(comment, rowRef.current)
          : undefined
      }
      style={[
        styles.row,
        {
          backgroundColor: focused
            ? theme.colors.surfacePressed
            : theme.colors.focusResting,
          borderColor: focused ? theme.colors.focus : theme.colors.focusResting,
          borderRadius: theme.radii.card,
          gap: theme.spacing.md,
          padding: Platform.isTV ? theme.spacing.sm : 0,
        },
      ]}>
      <Image
        accessibilityIgnoresInvertColors
        contentFit={"cover"}
        source={model.avatarUrl ? {uri: model.avatarUrl} : undefined}
        style={[styles.avatar, {backgroundColor: theme.colors.surfaceRaised}]}
      />
      <View style={[styles.content, {gap: theme.spacing.xs}]}>
        <View style={[styles.identity, {gap: theme.spacing.sm}]}>
          {model.pinned ? (
            <MaterialIcons
              color={theme.colors.textSecondary}
              name={"push-pin"}
              size={14}
            />
          ) : null}
          <AppText
            color={model.channelOwner ? "textPrimary" : "textSecondary"}
            numberOfLines={1}
            variant={"labelSmall"}>
            {model.authorName ?? ""}
          </AppText>
        </View>
        <AppText numberOfLines={12} variant={"bodySmall"}>
          {model.text}
        </AppText>
        {model.metadataLine ? (
          <AppText color={"textSecondary"} variant={"labelSmall"}>
            {model.metadataLine}
          </AppText>
        ) : null}
        {canOpenReplies ? (
          <AppText color={"brand"} variant={"labelSmall"}>
            {openRepliesLabel}
          </AppText>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  empty: {
    flex: 1,
    justifyContent: "center",
  },
  loading: {
    flex: 1,
  },
  list: {
    flex: 1,
  },
  tvRoot: {
    flex: 1,
    minHeight: 0,
  },
  tvPage: {
    flex: 1,
    minHeight: 0,
  },
  replyModalSurface: {
    position: "absolute",
    top: 0,
    end: 0,
    bottom: 0,
    width: "36%",
  },
  tvRepliesPage: {
    flex: 1,
    minHeight: 0,
  },
  replyHeader: {
    alignItems: "center",
    flexDirection: "row",
  },
  replyContent: {
    flex: 1,
    minHeight: 0,
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    borderWidth: Platform.isTV ? 3 : 0,
  },
  content: {
    flex: 1,
  },
  identity: {
    flexDirection: "row",
    alignItems: "center",
  },
  avatar: {
    width: avatarSize,
    height: avatarSize,
    borderRadius: avatarSize / 2,
  },
});
