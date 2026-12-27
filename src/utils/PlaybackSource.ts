/**
 * Resolves streaming data through a client chain — plan phases 1.4/1.8.
 *
 * The app used to fetch its streams from exactly one client (`TV` for the TV
 * UI, `IOS` for HLS). Both are brittle: `TV` has answered `UNPLAYABLE` for
 * every video for a while, and individual clients fail without warning. Here a
 * measured order is tried instead until a client delivers playable formats —
 * the same approach as SmartTube's `VideoInfoService#firstPlayable`.
 *
 * The order comes from `YouTube.js/docs/playback-matrix.md`
 * (`npm run matrix` in the fork refreshes it).
 */
import {PlaybackAccessError} from "@/utils/AutomaticPlayback";
import Logger from "@/utils/Logger";
import {
  PLAYBACK_CLIENTS_DEFAULT,
  PLAYBACK_CLIENTS_FULL_BYTE_RANGE,
  PLAYBACK_CLIENTS_PREFER_HLS,
  PLAYBACK_CLIENTS_SIGNED_IN,
  resolvePlaybackInfo,
  sabrPlaybackClients,
} from "@/utils/PlaybackResolver";
import {parsePlayerResolution} from "@/utils/PlayerResolution";
import type {LiveAcceptance} from "@/utils/TvLivePlayback";
import {writeVp9HlsStatus} from "@/utils/Vp9HlsStatus";
import {Innertube, YT, YTNodes} from "@/utils/Youtube";
import {poTokenForClient, poTokenMinter} from "@/utils/potoken/PoTokenProvider";
import {
  isMembersOnlyFailure,
  needsSignedInPlayback,
  sanitizePlaybackAttemptCodes,
  sanitizePlaybackAttemptFailures,
  shouldTrySignedInPlayback,
  type PlaybackDiagnosticCode,
} from "@/utils/signedInPlayback";
import {hasPlaybackTracking} from "@/utils/watchHistory";

const LOGGER = Logger.extend("PLAYBACK");

/**
 * Which delivery form playback aims for.
 *
 * - `generated`: the app's own manifest from the adaptive formats (plan phase
 *   2c) — 2160p in av01 and separate audio tracks; needs an uncapped client.
 * - `youtube-hls`: YouTube's own manifest (phase 2a) — reliable, but on
 *   AVPlayer only avc1 up to 1080p with muxed audio.
 * - `progressive`: the old single-file URL path. Breaks off after a few
 *   seconds on capped clients and only remains for comparison.
 * - `sabr`: segments via `server_abr_streaming_url` (phase 6). Independent of
 *   individual clients' byte-range behaviour; the segments are served to
 *   AVPlayer by the local media server (phase 6.5). `WEB` joins the chain
 *   only where a PoToken can be minted (phase 5).
 */
export type PlaybackMode = "generated" | "youtube-hls" | "progressive" | "sabr";

export interface StreamingSource {
  info: YT.VideoInfo;
  client: string;
  /** `fallback` when no client met the primary condition. */
  satisfied: "primary" | "fallback";
  /** Whether the source carries a YouTube HLS manifest. */
  hasHlsManifest: boolean;
  /**
   * Whether the app's own manifest can be built from this source: an uncapped
   * client **and** indexed mp4 formats.
   */
  canGenerateHls: boolean;
  /**
   * Whether the source carries both SABR inputs and comes from a client the
   * SABR endpoint serves. It does not guarantee that the stream starts.
   */
  canUseSabr: boolean;
  /**
   * The streams came through the signed-in session — a private or
   * age-restricted video, or a signed-in fallback for TV playback.
   */
  authenticated?: boolean;
  /** Safe failure summary from a TV HLS recovery attempt, for final diagnostics. */
  recoveryAttemptCodes?: PlaybackDiagnosticCode[];
  recoveryAttemptFailures?: ReturnType<typeof sanitizePlaybackAttemptFailures>;
}

/**
 * The two inputs SABR cannot start without — both come from the same
 * `/player` response. If that response is missing, so are they; which is why
 * SABR does nothing against `LOGIN_REQUIRED` (plan §0c).
 */
function hasSabrInputs(info: YT.VideoInfo): boolean {
  const ustreamer = (info as any).player_config?.media_common_config
    ?.media_ustreamer_request_config?.video_playback_ustreamer_config;

  return !!info.streaming_data?.server_abr_streaming_url && !!ustreamer;
}

/**
 * Indexed mp4 formats are the prerequisite for the app's own generator: only
 * mp4 carries a `sidx` box (VP9 lives in WebM and indexes via cues), and
 * without `index_range` there is no segment list.
 */
function hasIndexedMp4Formats(info: YT.VideoInfo): boolean {
  const formats = info.streaming_data?.adaptive_formats ?? [];

  const usable = (has_video: boolean) =>
    formats.some(
      f =>
        f.has_video === has_video &&
        f.mime_type.includes("mp4") &&
        !!f.index_range &&
        !!f.init_range &&
        (f.url || f.signature_cipher),
    );

  return usable(true) && usable(false);
}

/**
 * Fetches the streaming data through the client chain.
 *
 * @param youtube - **Anonymous** instance. A signed-in session answers
 *   requests for non-TV clients with HTTP 400 because it sends its
 *   credentials along.
 * @param target - Video id or navigation endpoint.
 * @param options.mode - Which delivery form to aim for. The first pass only
 *   accepts clients that can serve it; only if none does, the second pass
 *   falls back to anything playable.
 * @param options.signedInYoutube - The signed-in TV instance. When the
 *   anonymous chain fails because the video is private, age-restricted or
 *   members-only, it is asked through {@link resolveSignedInSource}.
 */
export async function resolveStreamingSource(
  youtube: Innertube,
  target: string | YTNodes.NavigationEndpoint,
  options?: {
    mode?: PlaybackMode;
    signedInYoutube?: Innertube;
    signal?: AbortSignal;
    throwOnAccessDenied?: boolean;
    /** TV-only retry through the already authenticated TV session after no source was found. */
    useSignedInOnSourceFailure?: boolean;
    diagnosticTier?: number;
    diagnosticEnabled?: boolean;
    onSignedInFallbackStart?: () => boolean;
    /** Try the already authenticated TV session before the anonymous chain. */
    preferSignedIn?: boolean;
    /** Fetch only /player when a caller has a separate source for metadata. */
    playerOnly?: boolean;
    /** Retry a small HLS-capable client set before using a non-HLS TV source. */
    retryHlsOnly?: boolean;
    /** tvOS live HLS can be playable with no indexed VOD formats. */
    acceptLive?: LiveAcceptance;
  },
): Promise<StreamingSource | undefined> {
  const mode = options?.mode ?? "generated";
  const sabrClients = sabrPlaybackClients(poTokenMinter.isSupported);
  const videoId =
    typeof target === "string"
      ? target
      : (target.payload?.videoId as string | undefined);

  let signedInOnly = false;
  let shouldTrySignedIn = false;
  let membersOnly = false;
  let accessDenied = false;
  let anonymousAttemptCodes: PlaybackDiagnosticCode[] = [];
  let anonymousAttemptFailures: ReturnType<
    typeof sanitizePlaybackAttemptFailures
  > = [];
  let anonymousAttempts: {status?: string; error?: string}[] = [];
  let recoveryAttemptCodes: PlaybackDiagnosticCode[] | undefined;
  let recoveryAttemptFailures:
    | ReturnType<typeof sanitizePlaybackAttemptFailures>
    | undefined;
  let signedInAttempted = false;
  const diagnostic = (status: Parameters<typeof writeVp9HlsStatus>[0]) => {
    if (options?.diagnosticEnabled && !options.signal?.aborted)
      writeVp9HlsStatus(status);
  };
  diagnostic({
    code: "source_resolution_started",
    requestedTier: options?.diagnosticTier,
  });

  if (
    options?.preferSignedIn &&
    options.signedInYoutube?.session.logged_in &&
    (options.onSignedInFallbackStart?.() ?? true)
  ) {
    signedInAttempted = true;
    diagnostic({
      code: "signed_in_fallback_started",
      requestedTier: options?.diagnosticTier,
      attemptCodes: [],
    });
    let signedInAttemptCodes: PlaybackDiagnosticCode[] = [];
    let signedInAttemptFailures = [] as ReturnType<
      typeof sanitizePlaybackAttemptFailures
    >;
    let authenticated: StreamingSource | undefined;
    try {
      authenticated = await resolveSignedInSource(
        options.signedInYoutube,
        target,
        options.signal,
        (codes, failures) => {
          signedInAttemptCodes = codes;
          signedInAttemptFailures = failures;
        },
        options.acceptLive,
      );
    } catch {
      if (options.signal?.aborted) return undefined;
      LOGGER.warn("Preferred signed-in source failed; trying reserve clients");
    }
    if (options.signal?.aborted) return undefined;
    diagnostic({
      code: authenticated
        ? "signed_in_fallback_ready"
        : "signed_in_fallback_failed",
      requestedTier: options?.diagnosticTier,
      hasHls: authenticated?.hasHlsManifest,
      canGenerateHls: authenticated?.canGenerateHls,
      attemptCodes: [],
      signedInAttemptCodes,
      signedInAttemptFailures,
    });
    if (authenticated) return authenticated;
  }

  let resolved = await resolvePlaybackInfo(youtube, target, {
    signal: options?.signal,
    profile: mode,
    playerOnly: options?.playerOnly,
    onFailure: attempts => {
      signedInOnly = needsSignedInPlayback(attempts);
      shouldTrySignedIn =
        !signedInAttempted &&
        shouldTrySignedInPlayback(
          attempts,
          options?.useSignedInOnSourceFailure === true,
        );
      anonymousAttemptCodes = sanitizePlaybackAttemptCodes(attempts);
      anonymousAttemptFailures = sanitizePlaybackAttemptFailures(attempts);
      anonymousAttempts = attempts;
      membersOnly = isMembersOnlyFailure(attempts);
      accessDenied =
        attempts.length > 0 &&
        attempts.every(attempt => attempt.status === "LOGIN_REQUIRED");
      const failureClass = accessDenied
        ? "login_required"
        : attempts.some(attempt => attempt.status)
          ? "other"
          : attempts.some(attempt =>
                /network|timeout|connection|fetch|socket/i.test(
                  attempt.error ?? "",
                ),
              )
            ? "network"
            : "other";
      diagnostic({
        code: "source_resolution_failed",
        requestedTier: options?.diagnosticTier,
        variantCount: attempts.length,
        failureClass,
        attemptCodes: anonymousAttemptCodes,
        attemptFailures: sanitizePlaybackAttemptFailures(attempts),
      });
    },
    poTokenFor: videoId ? poTokenForClient(videoId) : undefined,
    clients:
      mode === "sabr"
        ? sabrClients
        : mode === "generated"
          ? PLAYBACK_CLIENTS_FULL_BYTE_RANGE
          : mode === "youtube-hls"
            ? PLAYBACK_CLIENTS_PREFER_HLS
            : PLAYBACK_CLIENTS_DEFAULT,
    accept: info => {
      const live = options?.acceptLive?.(info);
      if (live !== undefined) return live;
      if (info.playability_status?.status !== "OK") return false;
      if (mode === "sabr") return hasSabrInputs(info);
      if (mode === "generated") return hasIndexedMp4Formats(info);
      if (mode === "youtube-hls")
        return !!info.streaming_data?.hls_manifest_url;
      return [
        ...(info.streaming_data?.formats ?? []),
        ...(info.streaming_data?.adaptive_formats ?? []),
      ].some(
        format =>
          format.has_video &&
          (format.url || format.signature_cipher || format.cipher),
      );
    },
    // If the app's own generator fails on the source, YouTube's manifest is
    // the next best stage — so the whole HLS chain stands by as a reserve. The
    // same holds for SABR: if no SABR client delivers, the phase 2 path stays.
    clientsFallback:
      mode === "generated" || mode === "sabr"
        ? PLAYBACK_CLIENTS_PREFER_HLS
        : undefined,
    // Second pass: any client with usable formats.
    acceptFallback: info =>
      options?.acceptLive?.(info) ??
      (info.playability_status?.status === "OK" &&
        !!info.streaming_data &&
        [
          ...(info.streaming_data.formats ?? []),
          ...(info.streaming_data.adaptive_formats ?? []),
        ].some(f => f.has_video && (f.url || f.signature_cipher))),
  });

  const resolvedCanGenerateHls =
    !!resolved &&
    PLAYBACK_CLIENTS_FULL_BYTE_RANGE.includes(resolved.client as any) &&
    hasIndexedMp4Formats(resolved.info);
  const needsHlsRecovery =
    !!resolved &&
    !resolved.info.streaming_data?.hls_manifest_url &&
    !resolvedCanGenerateHls;
  const hasOnlyTransientFailures =
    !resolved &&
    anonymousAttempts.length > 0 &&
    anonymousAttempts.every(
      attempt =>
        !attempt.status &&
        (/network|fetch|socket|connection|dns|timeout|timed out/i.test(
          attempt.error ?? "",
        ) ||
          /\b5\d\d\b/.test(attempt.error ?? "")),
    );
  // Retry a bounded HLS client set once after a non-HLS reserve response or a
  // transient chain failure. Access denials and unavailable responses do not.
  if (
    options?.retryHlsOnly &&
    (needsHlsRecovery || hasOnlyTransientFailures) &&
    !options.signal?.aborted
  ) {
    diagnostic({
      code: "source_resolution_started",
      recoveryStage: "hls_retry",
      requestedTier: options.diagnosticTier,
      client: resolved?.client,
      attemptCodes: [],
    });
    const recovery = await resolvePlaybackInfo(youtube, target, {
      signal: options.signal,
      profile: mode,
      playerOnly: true,
      poTokenFor: videoId ? poTokenForClient(videoId) : undefined,
      clients: ["VISIONOS", "IOS", "TV_SIMPLY", "ANDROID_VR"],
      accept: info =>
        options.acceptLive?.(info) ??
        (info.playability_status?.status === "OK" &&
          !!info.streaming_data?.hls_manifest_url),
      acceptFallback: null,
      onFailure: attempts => {
        anonymousAttemptCodes = sanitizePlaybackAttemptCodes(attempts);
        anonymousAttemptFailures = sanitizePlaybackAttemptFailures(attempts);
        diagnostic({
          code: "source_resolution_failed",
          recoveryStage: "hls_retry",
          requestedTier: options.diagnosticTier,
          variantCount: attempts.length,
          failureClass: attempts.some(attempt => attempt.status)
            ? "other"
            : "network",
          attemptCodes: anonymousAttemptCodes,
          attemptFailures: anonymousAttemptFailures,
        });
      },
    });
    if (recovery?.info.streaming_data?.hls_manifest_url) {
      resolved = recovery;
      diagnostic({
        code: "source_resolution_ready",
        recoveryStage: "hls_retry",
        requestedTier: options.diagnosticTier,
        client: recovery.client,
        hasHls: true,
        attemptCodes: [],
      });
    } else {
      if (resolved) {
        recoveryAttemptCodes = anonymousAttemptCodes;
        recoveryAttemptFailures = anonymousAttemptFailures;
      }
    }
  }

  if (!resolved) {
    if (options?.signal?.aborted) return undefined;
    if (
      shouldTrySignedIn &&
      options?.signedInYoutube?.session.logged_in &&
      (options.onSignedInFallbackStart?.() ?? true)
    ) {
      diagnostic({
        code: "signed_in_fallback_started",
        requestedTier: options?.diagnosticTier,
        attemptCodes: anonymousAttemptCodes,
      });
      let signedInAttemptCodes: PlaybackDiagnosticCode[] = [];
      let signedInAttemptFailures = [] as ReturnType<
        typeof sanitizePlaybackAttemptFailures
      >;
      const authenticated = await resolveSignedInSource(
        options.signedInYoutube,
        target,
        options.signal,
        (codes, failures) => {
          signedInAttemptCodes = codes;
          signedInAttemptFailures = failures;
        },
        options.acceptLive,
      );
      if (options.signal?.aborted) return undefined;
      if (authenticated || options.signal?.aborted) {
        diagnostic({
          code: authenticated
            ? "signed_in_fallback_ready"
            : "signed_in_fallback_failed",
          requestedTier: options?.diagnosticTier,
          hasHls: authenticated?.hasHlsManifest,
          canGenerateHls: authenticated?.canGenerateHls,
          attemptCodes: anonymousAttemptCodes,
          signedInAttemptCodes,
          signedInAttemptFailures,
        });
        if (authenticated) {
          authenticated.recoveryAttemptCodes = anonymousAttemptCodes;
          authenticated.recoveryAttemptFailures = anonymousAttemptFailures;
        }
        return authenticated;
      }
      diagnostic({
        code: "signed_in_fallback_failed",
        requestedTier: options?.diagnosticTier,
        attemptCodes: anonymousAttemptCodes,
        signedInAttemptCodes,
        signedInAttemptFailures,
      });
    }
    if (options?.throwOnAccessDenied && (signedInOnly || accessDenied)) {
      throw new PlaybackAccessError(
        membersOnly
          ? "Video is restricted to channel members"
          : "No account access to this video",
        {membersOnly},
      );
    }
    return undefined;
  }

  if (
    options?.retryHlsOnly &&
    !resolved.info.streaming_data?.hls_manifest_url &&
    !resolvedCanGenerateHls &&
    options.useSignedInOnSourceFailure &&
    options.signedInYoutube?.session.logged_in &&
    (options.onSignedInFallbackStart?.() ?? true)
  ) {
    let signedInAttemptCodes: PlaybackDiagnosticCode[] = [];
    let signedInAttemptFailures = [] as ReturnType<
      typeof sanitizePlaybackAttemptFailures
    >;
    const authenticated = await resolveSignedInSource(
      options.signedInYoutube,
      target,
      options.signal,
      (codes, failures) => {
        signedInAttemptCodes = codes;
        signedInAttemptFailures = failures;
      },
      options.acceptLive,
    );
    if (
      authenticated &&
      (authenticated.canGenerateHls || options.acceptLive?.(authenticated.info))
    ) {
      authenticated.recoveryAttemptCodes = anonymousAttemptCodes;
      authenticated.recoveryAttemptFailures = [
        ...anonymousAttemptFailures,
        ...signedInAttemptFailures,
      ];
      diagnostic({
        code: "signed_in_fallback_ready",
        requestedTier: options.diagnosticTier,
        hasHls: authenticated.hasHlsManifest,
        canGenerateHls: authenticated.canGenerateHls,
        attemptCodes: anonymousAttemptCodes,
        attemptFailures: anonymousAttemptFailures,
        signedInAttemptCodes,
        signedInAttemptFailures,
      });
      return authenticated;
    }
    diagnostic({
      code: "signed_in_fallback_failed",
      requestedTier: options.diagnosticTier,
      attemptCodes: anonymousAttemptCodes,
      attemptFailures: anonymousAttemptFailures,
      signedInAttemptCodes,
      signedInAttemptFailures,
    });
    recoveryAttemptCodes = anonymousAttemptCodes;
    recoveryAttemptFailures = [
      ...anonymousAttemptFailures,
      ...signedInAttemptFailures,
    ];
  }

  const hasHlsManifest = !!resolved.info.streaming_data?.hls_manifest_url;
  const canGenerateHls =
    PLAYBACK_CLIENTS_FULL_BYTE_RANGE.some(
      client => client === resolved.client,
    ) && hasIndexedMp4Formats(resolved.info);
  const canUseSabr =
    sabrClients.some(client => client === resolved.client) &&
    hasSabrInputs(resolved.info);

  const form = canGenerateHls
    ? "own HLS possible"
    : hasHlsManifest
      ? "YT-HLS"
      : "progressive (stops early on capped clients)";

  LOGGER.info(
    `Streams from ${resolved.client}${resolved.satisfied === "fallback" ? " (fallback)" : ""} · ` +
      `${form} · ${resolved.attempts} attempt(s)`,
  );
  diagnostic({
    code: "source_resolution_ready",
    requestedTier: options?.diagnosticTier,
    hasHls: hasHlsManifest,
    canGenerateHls,
  });

  if (mode !== "progressive" && !canGenerateHls && !hasHlsManifest) {
    LOGGER.warn(
      "Neither own nor YouTube HLS possible — playback will stop after a few " +
        "seconds. See YouTube.js/docs/byte-range-cap.md",
    );
  }

  if (mode === "sabr" && !canUseSabr) {
    LOGGER.info(
      `SABR not possible via ${resolved.client} — missing ` +
        `${
          hasSabrInputs(resolved.info)
            ? "a client the SABR endpoint serves"
            : "server_abr_streaming_url or the ustreamer config"
        }. Staying on the phase 2 path.`,
    );
  }

  return {
    info: resolved.info,
    client: resolved.client,
    satisfied: resolved.satisfied,
    hasHlsManifest,
    canGenerateHls,
    canUseSabr,
    recoveryAttemptCodes,
    recoveryAttemptFailures,
  };
}

/**
 * Fetches a video only the signed-in user may watch through `TV_DOWNGRADED`, the
 * only client that returns it (see `signedInPlayback.ts`). Also used for
 * age-restricted videos, which need the signed-in (primary) account, and for
 * members-only videos, which need an account holding the channel membership.
 *
 * VOD normally provides uncapped byte ranges for the app's manifest.
 * A live broadcast may instead supply only a remote HLS playlist.
 */
export async function resolveSignedInSource(
  signedInYoutube: Innertube,
  target: string | YTNodes.NavigationEndpoint,
  signal?: AbortSignal,
  onFailure?: (
    codes: PlaybackDiagnosticCode[],
    failures: ReturnType<typeof sanitizePlaybackAttemptFailures>,
  ) => void,
  acceptLive?: LiveAcceptance,
): Promise<StreamingSource | undefined> {
  const resolved = await resolvePlaybackInfo(signedInYoutube, target, {
    signal,
    profile: "signed-in",
    clients: PLAYBACK_CLIENTS_SIGNED_IN,
    // Credentials are the point here; `TV_DOWNGRADED` accepts the TV token.
    skipAuth: false,
    // It answers `/next` with HTTP 400 when signed in; the metadata comes from
    // elsewhere (`tv.getInfo` on TV, the player response on phones).
    playerOnly: true,
    accept: info =>
      acceptLive?.(info) ??
      (info.playability_status?.status === "OK" && hasIndexedMp4Formats(info)),
    acceptFallback: info =>
      acceptLive?.(info) ??
      (info.playability_status?.status === "OK" &&
        [
          ...(info.streaming_data?.formats ?? []),
          ...(info.streaming_data?.adaptive_formats ?? []),
        ].some(f => f.has_video && (f.url || f.signature_cipher))),
    onFailure: attempts => {
      onFailure?.(
        sanitizePlaybackAttemptCodes(attempts),
        sanitizePlaybackAttemptFailures(attempts),
      );
    },
  });

  if (!resolved) {
    LOGGER.warn(
      "Private/age-restricted/members-only video: the signed-in session got no streams either",
    );
    return undefined;
  }

  const canGenerateHls = hasIndexedMp4Formats(resolved.info);

  LOGGER.info(
    `Private/age-restricted/members-only video via signed-in ${resolved.client} · ` +
      `${canGenerateHls ? "own HLS possible" : "progressive only"}`,
  );

  return {
    info: resolved.info,
    client: resolved.client,
    satisfied: resolved.satisfied,
    hasHlsManifest: !!resolved.info.streaming_data?.hls_manifest_url,
    canGenerateHls,
    canUseSabr: false,
    authenticated: true,
  };
}

/**
 * Fetches a signed-in player response whose stats URLs record the video in the
 * account's watch history (see `watchHistory.ts`). `TV_DOWNGRADED` is the
 * client that accepts the TV token for `/player`; it answers `/next` with HTTP
 * 400, so only `/player` is requested.
 *
 * Resolves to `undefined` when nobody is signed in — anonymous pings land in no
 * history.
 */
export async function resolveWatchHistoryInfo(
  signedInYoutube: Innertube | undefined,
  target: string | YTNodes.NavigationEndpoint,
): Promise<YT.VideoInfo | undefined> {
  if (!signedInYoutube?.session.logged_in) return undefined;
  const resolved = await signedInYoutube.getPlayableInfo(target, {
    clients: PLAYBACK_CLIENTS_SIGNED_IN,
    skip_auth: false,
    player_only: true,
    accept: hasPlaybackTracking,
    accept_fallback: null,
  });
  return resolved.info;
}

/**
 * Derives from the app settings which path is taken.
 *
 * Legacy keys (plan phase 2.5): `localHlsEnabled` used to stand for a local
 * server that was never built and now carries the app's own generator.
 * `hlsEnabled: false` remains the emergency exit to the progressive path.
 */
export function playbackModeFromSettings(
  settings: Parameters<typeof parsePlayerResolution>[0],
): PlaybackMode {
  const type = parsePlayerResolution(settings).key;
  if (type === "sabr") return "sabr";
  if (type === "http") return "progressive";
  return type === "hlsLocal" || type === "hlsLocalAv1"
    ? "generated"
    : "youtube-hls";
}
