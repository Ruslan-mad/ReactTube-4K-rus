/** A VOD seek has one position, but AAC and VP9 segment boundaries differ. */
export interface SabrResumeDiagnostic {
  requestedSeconds: number;
  initialMs: number;
  videoSequence?: number;
  videoStartMs?: number;
  audioSequence?: number;
  audioStartMs?: number;
  openMs?: number;
  preflightMs?: number;
}

export function sabrResume(
  seconds: number | undefined,
): SabrResumeDiagnostic | undefined {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  return {
    requestedSeconds: seconds,
    // Keep a small margin for a timestamp rounded onto a segment boundary.
    initialMs: Math.max(0, Math.floor(seconds * 1000) - 250),
  };
}

export function segmentStartsMs(durations: readonly number[]) {
  let time = 0;
  return durations.map(duration => {
    const start = time;
    time += duration * 1000;
    return Math.round(start);
  });
}

export function sequenceAt(starts: readonly number[], targetMs: number) {
  let low = 0;
  let high = starts.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (starts[middle] <= targetMs) low = middle + 1;
    else high = middle;
  }
  return Math.max(1, low);
}

type Source = {
  seek: (timeMs: number) => void;
  getSegment: (key: string, sequence: number) => Promise<Uint8Array>;
};

/**
 * Both tracks share one SABR iterator. Never reset that iterator while another
 * request is pulling from it. Nearby requests still run together so the source
 * can cache both tracks from a single response.
 */
export function createResumeReader(source: Source, initialMs: number) {
  const pending = new Map<string, Promise<Uint8Array>>();
  let cursor = initialMs;
  const read = async (key: string, sequence: number, startMs: number) => {
    const id = key + "/" + sequence;
    for (;;) {
      const existing = pending.get(id);
      if (existing) return existing;
      if (Math.abs(startMs - cursor) <= 30000) break;
      if (!pending.size) {
        source.seek(Math.max(0, startMs - 1500));
        cursor = startMs;
        break;
      }
      await Promise.allSettled([...pending.values()]);
    }
    cursor = Math.max(cursor, startMs);
    const operation = source.getSegment(key, sequence);
    pending.set(id, operation);
    try {
      return await operation;
    } finally {
      pending.delete(id);
    }
  };
  return read;
}
