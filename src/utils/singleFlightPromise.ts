/** Share one pending operation, then allow the next caller to start a new one. */
export function createSingleFlightPromise<T>(
  request: () => Promise<T>,
): () => Promise<T> {
  let inFlight: Promise<T> | undefined;

  return () => {
    if (inFlight) return inFlight;

    const promise = Promise.resolve().then(request);
    inFlight = promise;
    const clear = () => {
      if (inFlight === promise) inFlight = undefined;
    };
    promise.then(clear, clear);
    return promise;
  };
}
