/**
 * Playback that only the signed-in account can get: the user's private videos,
 * age-restricted videos, and videos behind the account's channel memberships.
 *
 * Kept free of React Native imports so the Node test runner can load it.
 *
 * Measured on 2026-10-04 with the TV OAuth session:
 *
 * - Anonymous clients answer a private video with `LOGIN_REQUIRED (This video
 *   is private)` and an age-restricted one with `LOGIN_REQUIRED (Sign in to
 *   confirm your age)` (`IOS`: "This video may be inappropriate for some
 *   users.").
 * - Signed in, `TV` stays `UNPLAYABLE (The page needs to be reloaded.)` with or
 *   without a PoToken, and `WEB`/`MWEB` reject the TV token with HTTP 400.
 *   Only `TV_DOWNGRADED` returns the formats, with URLs and uncapped byte ranges
 *   across the whole file (16 s and 82 min private videos, an age-restricted
 *   video; 206 at every offset). No YouTube HLS and no SABR URL come with it,
 *   so the app's own HLS generator plays it.
 * - The account matters: a brand account has no age, so age-restricted videos
 *   need the primary Google account; the brand channel's private videos then
 *   need `onBehalfOfUser` set to that channel (see `accountChannels.ts`).
 *
 * Members-only videos: the anonymous chain answers them with `UNPLAYABLE`
 * (measured on every client, 2026-12-09) and a channel-membership reason
 * ("Join this channel to get access to members-only content and other
 * exclusive perks." / "This video is available to this channel's members on
 * level: …"). They are the same kind of account-gated playback as private
 * videos, so they route into the signed-in `TV_DOWNGRADED` fallback as well.
 *
 * The reason is localized: the session is created with the YouTube content
 * language (`useYoutube.ts`), and the player response carries no
 * language-independent marker for these gates (`errorScreen` is a generic
 * interstitial, no offer renderer; measured 2026-12-10). The patterns
 * therefore cover every content language in `YTLanguages.ts` (en, de); a new
 * content language needs its phrasings added here.
 */

// German wording not measured (no private test video at hand); kept narrow to
// "privat" / "privates" / "private" so it cannot match "Privatsphäre".
const PRIVATE_VIDEO_REASON = /\bprivat(?:e|es)?\b/i;

// German (measured 2026-12-10): "Melde dich an, um dein Alter zu bestätigen",
// IOS: "Dieses Video ist eventuell für einige Nutzer unangemessen."
const AGE_RESTRICTED_REASON =
  /confirm your age|inappropriate for some users|age[- ]restricted|dein alter zu bestätigen|für einige nutzer unangemessen/i;

// Anchored on the measured phrasings only (2026-12-09 en, 2026-12-10 de):
// "… channel's members on level: …" / "… members-only content …" and
// "Dieses Video ist nur für Kanalmitglieder mit der Mitgliedschaftsstufe …".
const MEMBERS_ONLY_REASON =
  /members-only content|channel.?s members on level|nur für kanalmitglieder|mitgliedschaftsstufe/i;

/** Whether a playability reason says the video is private. */
export function isPrivateVideoReason(reason?: string | null): boolean {
  return !!reason && PRIVATE_VIDEO_REASON.test(reason);
}

/** Whether a playability reason is YouTube's age gate. */
export function isAgeRestrictedReason(reason?: string | null): boolean {
  return !!reason && AGE_RESTRICTED_REASON.test(reason);
}

/** Whether a playability reason is a channel-membership gate. */
export function isMembersOnlyReason(reason?: string | null): boolean {
  return !!reason && MEMBERS_ONLY_REASON.test(reason);
}

type PlaybackAttemptLike = {status?: string; reason?: string};

export type PlaybackDiagnosticCode =
  | "LOGIN_REQUIRED"
  | "UNPLAYABLE"
  | "ERROR"
  | "OK"
  | "other";

export interface PlaybackAttemptDiagnostic {
  code: PlaybackDiagnosticCode;
  category: "http" | "network" | "timeout" | "aborted" | "other";
  httpStatus?: number;
  reasonKind?: "bot_check" | "age" | "private" | "membership" | "other";
}

/** Diagnostic classification only. It never affects session or access decisions. */
function diagnosticReasonKind(
  reason: string,
): PlaybackAttemptDiagnostic["reasonKind"] {
  if (/not a bot|kein (?:roboter|bot)|не (?:робот|бот)/i.test(reason))
    return "bot_check";
  if (
    isAgeRestrictedReason(reason) ||
    /подтверд.{0,18}возраст|возрастн.{0,10}ограничен|неподходящ.{0,18}пользовател/i.test(
      reason,
    )
  )
    return "age";
  if (
    isPrivateVideoReason(reason) ||
    /доступ к (?:этому )?видео ограничен|приватное видео|видео с ограниченным доступом|закрытое видео/i.test(
      reason,
    )
  )
    return "private";
  if (
    isMembersOnlyReason(reason) ||
    /спонсор(?:ам|ом|ов|ы|ство).{0,30}канал|только для спонсоров/i.test(reason)
  )
    return "membership";
  return "other";
}

/** Reduce request failures to safe categories; never persist messages or URLs. */
export function sanitizePlaybackAttemptFailures(
  attempts:
    | readonly {status?: string; error?: string; reason?: string}[]
    | undefined,
): PlaybackAttemptDiagnostic[] {
  return (attempts ?? []).map(attempt => {
    const error = attempt.error ?? "";
    const statusMatch = error.match(
      /(?:HTTP\s*|status(?:\s+code)?\s*[:=]?\s*)([1-5]\d\d)\b|\b([1-5]\d\d)\s+(?:Bad Request|Unauthorized|Forbidden|Not Found|Too Many Requests|Server Error)/i,
    );
    const httpStatus = Number(statusMatch?.[1] ?? statusMatch?.[2]);
    const category: PlaybackAttemptDiagnostic["category"] = httpStatus
      ? "http"
      : /timeout|timed out|deadline/i.test(error)
        ? "timeout"
        : /abort|cancel/i.test(error)
          ? "aborted"
          : /network|fetch|socket|connection|dns/i.test(error)
            ? "network"
            : "other";

    return {
      code:
        attempt.status === "LOGIN_REQUIRED" ||
        attempt.status === "UNPLAYABLE" ||
        attempt.status === "OK"
          ? attempt.status
          : error
            ? "ERROR"
            : "other",
      category,
      ...(httpStatus ? {httpStatus} : {}),
      ...(attempt.reason
        ? {reasonKind: diagnosticReasonKind(attempt.reason)}
        : {}),
    };
  });
}

export function sanitizePlaybackAttemptCodes(
  attempts: readonly {status?: string; error?: string}[] | undefined,
): PlaybackDiagnosticCode[] {
  return (attempts ?? []).map(attempt => {
    if (
      attempt.status === "LOGIN_REQUIRED" ||
      attempt.status === "UNPLAYABLE" ||
      attempt.status === "OK"
    )
      return attempt.status;
    if (attempt.error) return "ERROR";
    return "other";
  });
}

/**
 * Whether the anonymous chain failed on a channel-membership gate.
 *
 * Members-only videos arrive as `UNPLAYABLE` on every client (measured
 * 2026-12-09). `UNPLAYABLE` is also YouTube's status for ordinary unavailable
 * content, and a positive answer stops the remaining playback modes with an
 * access error. So every client that answered must name the membership gate;
 * requests that failed outright carry no status and say nothing about the
 * video.
 */
export function isMembersOnlyFailure(
  attempts: PlaybackAttemptLike[] | undefined,
): boolean {
  if (
    attempts?.some(
      attempt =>
        attempt.status === "LOGIN_REQUIRED" &&
        isMembersOnlyReason(attempt.reason),
    )
  ) {
    return true;
  }

  const answered = attempts?.filter(attempt => attempt.status) ?? [];
  return (
    answered.length > 0 &&
    answered.every(
      attempt =>
        (attempt.status === "UNPLAYABLE" ||
          attempt.status === "LOGIN_REQUIRED") &&
        isMembersOnlyReason(attempt.reason),
    )
  );
}

/**
 * Whether the anonymous chain failed because only a signed-in account may
 * watch the video — then the failure says nothing about the session, and a
 * signed-in attempt makes sense.
 */
export function needsSignedInPlayback(
  attempts: PlaybackAttemptLike[] | undefined,
): boolean {
  // Private and age-restricted videos: one `LOGIN_REQUIRED` with that reason
  // is enough (private videos come back `UNPLAYABLE` on some clients).
  return (
    !!attempts?.some(
      attempt =>
        attempt.status === "LOGIN_REQUIRED" &&
        (isPrivateVideoReason(attempt.reason) ||
          isAgeRestrictedReason(attempt.reason)),
    ) || isMembersOnlyFailure(attempts)
  );
}

/**
 * Whether an existing signed-in session is worth one playback attempt.
 * An exhausted source list is included only for callers that explicitly opt
 * in, so other platforms keep their previous behavior.
 */
export function shouldTrySignedInPlayback(
  attempts: PlaybackAttemptLike[] | undefined,
  allowGenericLoginRequired = false,
): boolean {
  return (
    needsSignedInPlayback(attempts) ||
    (allowGenericLoginRequired && !!attempts?.length)
  );
}

/** One authenticated retry for one resolver/effect run. */
export function createSignedInRetryGate(): () => boolean {
  let claimed = false;
  return () => {
    if (claimed) return false;
    claimed = true;
    return true;
  };
}
