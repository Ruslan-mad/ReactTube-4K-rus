import {useCallback, useEffect, useRef, useState} from "react";

import {createCommentReplyRequestGate} from "./commentReplyRequestGate";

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

interface ReplyState {
  sessionKey: number;
  comments: YTComment[];
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error?: unknown;
}

/** Load reply pages from the selected real YouTube comment thread. */
export function useCommentReplies(
  thread: CommentThread | undefined,
  enabled: boolean,
  sessionKey: number,
): CommentRepliesState {
  const continuationRef = useRef<ReplyPage | undefined>(undefined);
  const requestGateRef = useRef(createCommentReplyRequestGate());
  const loadingMoreRef = useRef(false);
  const [state, setState] = useState<ReplyState>({
    sessionKey: -1,
    comments: [],
    loading: false,
    loadingMore: false,
    hasMore: false,
  });
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => setAttempt(previous => previous + 1), []);

  const fetchMore = useCallback(() => {
    const current = continuationRef.current;
    if (!current?.has_continuation || loadingMoreRef.current) return;

    const currentRequest = requestGateRef.current.current();
    loadingMoreRef.current = true;
    setState(previous =>
      previous.sessionKey === sessionKey
        ? {...previous, loadingMore: true, error: undefined}
        : previous,
    );
    current
      .getContinuation()
      .then(next => {
        if (!requestGateRef.current.isCurrent(currentRequest)) return;
        continuationRef.current = next;
        const parsed = parseCommentThreads(Array.from(next.replies));
        setState(previous => {
          if (previous.sessionKey !== sessionKey) return previous;
          const known = new Set(previous.comments.map(comment => comment.id));
          return {
            ...previous,
            comments: [
              ...previous.comments,
              ...parsed.filter(comment => !known.has(comment.id)),
            ],
            hasMore: Boolean(next.has_continuation),
          };
        });
      })
      .catch(reason => {
        if (!requestGateRef.current.isCurrent(currentRequest)) return;
        LOGGER.warn("Could not load more comment replies", reason);
        setState(previous =>
          previous.sessionKey === sessionKey
            ? {...previous, error: reason}
            : previous,
        );
      })
      .finally(() => {
        if (!requestGateRef.current.isCurrent(currentRequest)) return;
        loadingMoreRef.current = false;
        setState(previous =>
          previous.sessionKey === sessionKey
            ? {...previous, loadingMore: false}
            : previous,
        );
      });
  }, [sessionKey]);

  useEffect(() => {
    if (!enabled || !thread) return;

    let active = true;
    const currentRequest = requestGateRef.current.start();
    continuationRef.current = undefined;
    loadingMoreRef.current = false;
    setState({
      sessionKey,
      comments: [],
      loading: true,
      loadingMore: false,
      hasMore: false,
    });

    thread
      .getReplies()
      .then(firstPage => {
        if (!active) return;
        continuationRef.current = firstPage;
        const parsed = parseCommentThreads(Array.from(firstPage.replies ?? []));
        setState({
          sessionKey,
          comments: parsed,
          loading: false,
          loadingMore: false,
          hasMore: Boolean(firstPage.has_continuation),
        });

        if (parsed.length === 0 && firstPage.has_continuation) {
          LOGGER.warn("Reply page carried no readable comments");
        }
      })
      .catch(reason => {
        if (!active) return;
        LOGGER.warn("Could not load comment replies", reason);
        setState({
          sessionKey,
          comments: [],
          loading: false,
          loadingMore: false,
          hasMore: false,
          error: reason,
        });
      });

    return () => {
      active = false;
      requestGateRef.current.invalidate(currentRequest);
    };
  }, [attempt, enabled, sessionKey, thread]);

  if (!enabled || !thread || state.sessionKey !== sessionKey) {
    return {
      comments: [],
      loading: Boolean(enabled && thread),
      loadingMore: false,
      hasMore: false,
      retry,
      fetchMore,
    };
  }

  return {...state, retry, fetchMore};
}
