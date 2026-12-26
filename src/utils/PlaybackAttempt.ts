export type PlaybackFailureTransition =
  | {kind: "advanced"; index: number}
  | {kind: "exhausted"}
  | {kind: "ignored"};

/** Synchronously guards one playback attempt from duplicate or late failures. */
export class PlaybackAttemptController {
  index = 0;
  exhausted = false;
  private failedAttemptKey?: string;

  fail(attemptKey: string, ladderLength: number): PlaybackFailureTransition {
    if (this.exhausted || attemptKey === this.failedAttemptKey) {
      return {kind: "ignored"};
    }
    this.failedAttemptKey = attemptKey;
    if (this.index + 1 >= ladderLength) {
      this.exhausted = true;
      return {kind: "exhausted"};
    }
    this.index += 1;
    return {kind: "advanced", index: this.index};
  }

  reset() {
    this.index = 0;
    this.exhausted = false;
    this.failedAttemptKey = undefined;
  }
}
