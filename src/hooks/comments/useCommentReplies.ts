import {useCallback, useEffect, useRef, useState} from "react";

import {parseCommentThreads} from "@/extraction/CommentExtraction";
import type {YTComment} from "@/extraction/Types";
import Logger from "@/utils/Logger";

const LOGGER = Logger.extend("COMMENT_REPLIES");

type CommentThread = NonNullable<YTComment["thread"]>;
type ReplyPage = Pick<
  CommentThread,
  "getContinuation" | "has_continuation" | "replies"
>;

export interface CommentRepliesState {
  comments: YTComment[];
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error?: unknown;
  retry: () => void;
  fetchMore: () => void;
}

/** Load reply pages from the selected real YouTube comment thread. */
export function useCommentReplies(
  thread: CommentThread | undefined,
  enabled: boolean,
): CommentRepliesState {
  const continuationRef = useRef<ReplyPage | undefined>(undefined);
  const requestId = useRef(0);
  const loadingMoreRef = useRef(false);
  const [comments, setComments] = useState<YTComment[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<unknown>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled || !thread) return;

    let active = true;
    const currentRequest = ++requestId.current;
    continuationRef.current = undefined;
    loadingMoreRef.current = false;
    setHasMore(false);
    setComments([]);
    setLoading(true);
    setError(undefined);

    thread
      .getReplies()
      .then(firstPage => {
        if (!active) return;
        continuationRef.current = firstPage;
        setHasMore(Boolean(firstPage.has_continuation));
        const parsed = parseCommentThreads(Array.from(firstPage.replies ?? []));
        setComments(parsed);
        setLoading(false);
        setError(undefined);

        if (parsed.length === 0 && firstPage.has_continuation) {
          LOGGER.warn("Reply page carried no readable comments");
        }
      })
      .catch(reason => {
        if (!active) return;
        LOGGER.warn("Could not load comment replies", reason);
        setError(reason);
        setLoading(false);
      });

    return () => {
      active = false;
      if (requestId.current === currentRequest) requestId.current += 1;
    };
  }, [attempt, enabled, thread]);

  const fetchMore = useCallback(() => {
    const current = continuationRef.current;
    if (!current?.has_continuation || loadingMoreRef.current) return;

    const currentRequest = requestId.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    current
      .getContinuation()
      .then(next => {
        if (currentRequest !== requestId.current) return;
        continuationRef.current = next;
        setHasMore(Boolean(next.has_continuation));
        const parsed = parseCommentThreads(Array.from(next.replies));
        setComments(previous => {
          const known = new Set(previous.map(comment => comment.id));
          return [
            ...previous,
            ...parsed.filter(comment => !known.has(comment.id)),
          ];
        });
      })
      .catch(reason => {
        if (currentRequest !== requestId.current) return;
        LOGGER.warn("Could not load more comment replies", reason);
        setError(reason);
      })
      .finally(() => {
        if (currentRequest !== requestId.current) return;
        loadingMoreRef.current = false;
        setLoadingMore(false);
      });
  }, []);

  const retry = useCallback(() => setAttempt(previous => previous + 1), []);

  return {comments, loading, loadingMore, hasMore, error, retry, fetchMore};
}
