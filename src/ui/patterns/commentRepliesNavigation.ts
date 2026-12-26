/** Keep the YouTube thread out of route params and isolate rapid reopens. */
export function createCommentReplySelection<T>() {
  let nextKey = 0;
  let current: {key: number; parent: T} | undefined;
  return {
    select(parent: T) {
      current = {key: ++nextKey, parent};
      return current.key;
    },
    read(key: number) {
      return current?.key === key ? current.parent : undefined;
    },
    release(key: number) {
      if (current?.key === key) current = undefined;
    },
  };
}

export function shouldLoadCommentRepliesPage({
  loading,
  loadingMore,
  hasMore,
  hasError,
  contentHeight,
  viewportHeight,
  loadedPageCount,
  maxAutomaticPages,
}: {
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  hasError: boolean;
  contentHeight: number;
  viewportHeight: number;
  loadedPageCount: number;
  maxAutomaticPages: number;
}): boolean {
  return Boolean(
    !loading &&
      !loadingMore &&
      !hasError &&
      hasMore &&
      viewportHeight > 0 &&
      contentHeight <= viewportHeight + 1 &&
      loadedPageCount < maxAutomaticPages,
  );
}

export function shouldShowCommentRepliesLoading({
  loading,
  loadingMore,
  hasMore,
  commentCount,
  automaticPageLimitReached,
  hasError,
}: {
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  commentCount: number;
  automaticPageLimitReached: boolean;
  hasError: boolean;
}): boolean {
  return Boolean(
    !hasError &&
      (loading ||
        (loadingMore && commentCount === 0) ||
        (hasMore && commentCount === 0 && !automaticPageLimitReached)),
  );
}
