/** Waits for a source operation without letting a stalled request block forever. */
export function withPlaybackDeadline<T>(
  operation: Promise<T>,
  timeoutMs: number,
  onTimeout: () => void,
  timeoutMessage = "Playback source resolution timed out",
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout();
      reject(new Error(timeoutMessage));
    }, timeoutMs);
  });
  return Promise.race([operation, deadline]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}
