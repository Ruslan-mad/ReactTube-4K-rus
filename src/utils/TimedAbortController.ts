export interface TimedAbortController {
  signal: AbortSignal;
  abort: () => void;
  dispose: () => void;
}

/** Creates an abort signal with a deadline and a cleanup handle. */
export function createTimedAbortController(
  timeoutMs: number,
): TimedAbortController {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    abort: () => controller.abort(),
    dispose: () => clearTimeout(timer),
  };
}
