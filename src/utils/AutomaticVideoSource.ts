import type {AutomaticPlaybackType} from "./AutomaticPlayback.ts";
import type {PlaybackStep} from "./PlaybackLadder.ts";
import type {PlaybackMode, StreamingSource} from "./PlaybackSource.ts";
import type {TvLiveSource} from "./TvLivePlayback.ts";

export interface AutomaticVideoSource extends PlaybackStep {
  streaming: StreamingSource | TvLiveSource;
  dispose?: () => void | Promise<void>;
}

interface SourcePreparation {
  resolve: (
    mode: PlaybackMode,
    signal: AbortSignal,
  ) => Promise<StreamingSource | TvLiveSource | undefined>;
  generate: (
    source: StreamingSource,
    allowAv1: boolean,
    signal: AbortSignal,
  ) => Promise<{uri: string; dispose?: () => void} | undefined>;
  sabr: (
    source: StreamingSource,
    signal: AbortSignal,
  ) => Promise<{masterUri: string; stop: () => Promise<void>} | undefined>;
  progressive: (source: StreamingSource) => Promise<string | undefined>;
  /**
   * Replaces YouTube's HLS URL, e.g. with a manifest pinned to a fixed
   * quality. `undefined` keeps the original URL.
   */
  youtubeHls?: (
    source: StreamingSource,
    signal: AbortSignal,
  ) => Promise<string | undefined>;
  /** Do not use the unfiltered remote manifest when a safe replacement fails. */
  requireYoutubeHlsReplacement?: boolean;
}

const modes: Record<AutomaticPlaybackType, PlaybackMode> = {
  hls: "youtube-hls",
  hlsLocal: "generated",
  hlsLocalAv1: "generated",
  sabr: "sabr",
  http: "progressive",
};

function supportsType(source: StreamingSource, type: AutomaticPlaybackType) {
  if (type === "hls") return source.hasHlsManifest;
  if (type === "hlsLocal" || type === "hlsLocalAv1")
    return source.canGenerateHls;
  if (type === "sabr") return !source.authenticated && source.canUseSabr;
  return !!source.info.streaming_data?.formats?.some(
    format => format.has_video && format.has_audio,
  );
}

/** Cache player responses for one chain, without caching a failed preparation. */
export function createAutomaticVideoPreparer(operations: SourcePreparation) {
  const sources: StreamingSource[] = [];
  let authenticated: StreamingSource | undefined;
  let liveSelected = false;

  return async (
    type: AutomaticPlaybackType,
    signal: AbortSignal,
  ): Promise<AutomaticVideoSource | undefined> => {
    if (signal.aborted || liveSelected) return undefined;
    let streaming = sources.find(source => supportsType(source, type));
    if (!streaming && !authenticated) {
      const resolved = await operations.resolve(modes[type], signal);
      if (signal.aborted) return undefined;
      if (resolved && "live" in resolved) {
        liveSelected = true;
        return {
          uri: resolved.uri,
          kind: "youtube-hls",
          label: "YouTube-HLS",
          streaming: resolved,
        };
      }
      streaming = resolved;
      if (streaming) {
        sources.push(streaming);
        if (streaming.authenticated) authenticated = streaming;
      }
    }
    if (!streaming || !supportsType(streaming, type)) return undefined;

    if (type === "hls") {
      const replaced = await operations.youtubeHls?.(streaming, signal);
      if (signal.aborted) return undefined;
      if (operations.requireYoutubeHlsReplacement && !replaced)
        return undefined;
      return {
        uri: replaced ?? streaming.info.streaming_data!.hls_manifest_url!,
        kind: "youtube-hls",
        label: "YouTube-HLS",
        streaming,
      };
    }
    if (type === "hlsLocal" || type === "hlsLocalAv1") {
      const source = await operations.generate(
        streaming,
        type === "hlsLocalAv1",
        signal,
      );
      if (signal.aborted) {
        source?.dispose?.();
        return undefined;
      }
      return source
        ? {
            ...source,
            kind: "generated-hls",
            label: type === "hlsLocalAv1" ? "HLS + AV1" : "HLS",
            streaming,
          }
        : undefined;
    }
    if (type === "sabr") {
      const source = await operations.sabr(streaming, signal);
      if (signal.aborted) {
        await source?.stop();
        return undefined;
      }
      return source
        ? {
            uri: source.masterUri,
            kind: "sabr-hls",
            label: "SABR",
            streaming,
            dispose: source.stop,
          }
        : undefined;
    }
    const uri = await operations.progressive(streaming);
    return !signal.aborted && uri
      ? {uri, kind: "progressive", label: "Progressive", streaming}
      : undefined;
  };
}
