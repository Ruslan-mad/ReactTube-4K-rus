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
  segmentStatus?: (
    key: string,
    sequence: number,
  ) => {
    cached?: Uint8Array;
    highest?: number;
    buffered_until_ms?: number;
  };
};

type Request = {
  id: string;
  key: string;
  sequence: number;
  start: number;
  end?: number;
  resolve: (bytes: Uint8Array) => void;
  reject: (error: unknown) => void;
};

/**
 * Both tracks share one forward-only iterator. Never reset it mid-pull. A
 * cached reread must leave the transport position intact, while an evicted
 * segment behind it needs a real jump (WebM has no sidx for the SDK to use).
 */
export function createResumeReader(source: Source, initialMs: number) {
  const pending = new Map<string, Promise<Uint8Array>>();
  const queued = new Map<string, Request>();
  let active = 0;
  let cursor = initialMs;
  let anchor = initialMs;

  function needsJump(
    {sequence, start, end}: Request,
    status?: ReturnType<NonNullable<Source["segmentStatus"]>>,
  ) {
    const highest = status?.highest;
    if (highest !== undefined && sequence <= highest) return true;
    // The other track may start earlier but still cover the same seek point.
    if (end !== undefined && end <= anchor) return true;
    if (start < (status?.buffered_until_ms ?? 0)) return false;
    // One intervening segment is cheaper than resetting both tracks.
    if (highest !== undefined) {
      if (sequence === highest + 1) return false;
      return sequence > highest + 2 || start > cursor + 10000;
    }
    return (
      start > cursor + 10000 || (end === undefined && start < cursor - 10000)
    );
  }

  function dispatch(request: Request, deferJump = false) {
    const {id, key, sequence, start, end, resolve, reject} = request;
    const status = source.segmentStatus?.(key, sequence);
    const cached = status?.cached;
    const jump = !cached && needsJump(request, status);
    if (jump && active) return;
    if (jump && deferJump) {
      // Pair simultaneous video/audio misses without a wall-clock debounce.
      if (queued.size === 1) Promise.resolve().then(flush);
      return;
    }
    queued.delete(id);
    if (cached) {
      pending.delete(id);
      resolve(cached);
      return;
    }
    active++;
    const run = async () => {
      try {
        if (jump) {
          // Aim just inside an indexed segment, avoiding a full preceding
          // 4K segment. Estimated timelines still need a safety margin.
          anchor =
            start === 0
              ? 0
              : end && end > start
                ? start + Math.min(1, Math.floor((end - start) / 2))
                : Math.max(0, start - 1500);
          source.seek(anchor);
          cursor = start;
        } else {
          cursor = Math.max(cursor, start);
        }
        resolve(await source.getSegment(key, sequence));
      } catch (error) {
        reject(error);
      } finally {
        pending.delete(id);
        active--;
        if (!active && queued.size) flush();
      }
    };
    run();
  }

  function flush() {
    // Serve the latest destination first, keeping a matching A/V pair together.
    // Older requests still need valid replies: a 404 would fail the whole item.
    const waiting = [...queued.values()];
    const latest = waiting[waiting.length - 1];
    if (!latest) return;
    // Seek inside the overlap, so an AAC request arriving first cannot
    // cause a preceding video fragment to be downloaded unnecessarily.
    const partner = waiting.find(
      item =>
        item.key !== latest.key &&
        (item.end !== undefined && latest.end !== undefined
          ? item.start < latest.end && latest.start < item.end
          : Math.abs(item.start - latest.start) <= 10000),
    );
    dispatch(partner && partner.start >= latest.start ? partner : latest);
    for (const item of waiting) {
      if (queued.has(item.id)) dispatch(item);
    }
  }

  return (key: string, sequence: number, start: number, end?: number) => {
    const id = key + "/" + sequence;
    const existing = pending.get(id);
    if (existing) return existing;
    let request!: Request;
    const result = new Promise<Uint8Array>((resolve, reject) => {
      request = {id, key, sequence, start, end, resolve, reject};
    });
    pending.set(id, result);
    queued.set(id, request);
    if (active || queued.size === 1) dispatch(request, true);
    return result;
  };
}
