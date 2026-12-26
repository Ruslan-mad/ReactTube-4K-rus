export interface SingleFlightGate {
  start: () => number | undefined;
  isCurrent: (requestId: number) => boolean;
  finish: (requestId: number) => void;
  reset: () => void;
}

export function createSingleFlightGate(): SingleFlightGate {
  let nextRequestId = 0;
  let activeRequestId: number | undefined;

  return {
    start() {
      if (activeRequestId !== undefined) return undefined;
      activeRequestId = ++nextRequestId;
      return activeRequestId;
    },
    isCurrent(requestId) {
      return activeRequestId === requestId;
    },
    finish(requestId) {
      if (activeRequestId === requestId) activeRequestId = undefined;
    },
    reset() {
      activeRequestId = undefined;
    },
  };
}
