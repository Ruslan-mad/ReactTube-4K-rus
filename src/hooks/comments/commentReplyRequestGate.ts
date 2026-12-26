export interface CommentReplyRequestGate {
  start: () => number;
  current: () => number;
  invalidate: (requestId: number) => void;
  isCurrent: (requestId: number) => boolean;
}

export function createCommentReplyRequestGate(): CommentReplyRequestGate {
  let currentRequest = 0;
  return {
    start: () => ++currentRequest,
    current: () => currentRequest,
    invalidate: requestId => {
      if (currentRequest === requestId) currentRequest += 1;
    },
    isCurrent: requestId => currentRequest === requestId,
  };
}
