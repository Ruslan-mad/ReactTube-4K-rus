import {isAvcAacCandidate} from "./GeneratedHlsFallback.ts";
import {shouldExcludeVideoFormatForShorts} from "./VideoQuality.ts";
import type {Misc} from "./Youtube";
import {pickSabrAudioFormats} from "./sabrAudioTracks.ts";

/** The HLS reader tries lower SDR video tiers only if the preferred index fails. */
export function tvShortsHlsFormats(formats: readonly Misc.Format[]) {
  const candidates = formats.filter(
    format =>
      isAvcAacCandidate(format) &&
      !shouldExcludeVideoFormatForShorts(format, 1080, true),
  );
  const audio = candidates.filter(format => format.has_audio);
  const tracks = audio.some(format => format.audio_track)
    ? audio.filter(format => format.audio_track)
    : audio;
  const [preferred] = pickSabrAudioFormats(tracks);
  if (!preferred) return new Set<Misc.Format>();
  // Keep alternative bitrates on the same track. Never substitute a different dub.
  return new Set(
    candidates.filter(
      format =>
        format.has_video ||
        (format.audio_track?.id === preferred.audio_track?.id &&
          format.language === preferred.language &&
          !!format.is_drc === !!preferred.is_drc &&
          !!format.is_vb === !!preferred.is_vb),
    ),
  );
}

export interface TvShortsStartup {
  timestampMs: number;
  sourceMs: number;
  hlsMs: number;
  videoIndexes: number;
  audioIndexes: number;
}
