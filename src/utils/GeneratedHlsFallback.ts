import type {Misc} from "./Youtube";

type IndexResult = {
  itag: number;
  result: "ready" | "failed";
  httpStatus?: number;
  expired?: boolean;
  redirected?: boolean;
};

export interface GeneratedHlsIndexes {
  attemptedCount: number;
  successfulCount: number;
  failedCount: number;
  hasUsableAvcAacPair: boolean;
  video: (IndexResult & {height: number})[];
  audio: (IndexResult & {locale: string})[];
}

function validRange(range?: {start: number; end: number}) {
  return (
    !!range &&
    Number.isSafeInteger(range.start) &&
    Number.isSafeInteger(range.end) &&
    range.start >= 0 &&
    range.end >= range.start
  );
}

/** Limit the optional recovery path to clear, indexed AVC and AAC tracks. */
export function isAvcAacCandidate(format: Misc.Format): boolean {
  if (
    !validRange(format.index_range) ||
    !validRange(format.init_range) ||
    !Number.isSafeInteger(format.itag) ||
    format.itag <= 0 ||
    !Number.isFinite(format.bitrate) ||
    format.bitrate <= 0 ||
    format.is_type_otf ||
    format.drm_families?.length ||
    !(format.url || format.signature_cipher || format.cipher)
  )
    return false;
  const mime = format.mime_type;
  if (format.has_video && !format.has_audio)
    return /^video\/mp4;\s*codecs="avc1\.[a-f0-9]+"/i.test(mime);
  return (
    format.has_audio &&
    !format.has_video &&
    /^audio\/mp4;\s*codecs="mp4a\.40\.(?:2|5|29)"/i.test(mime)
  );
}

/** Store only format metadata and finite result codes, never a request or an error. */
export function collectGeneratedHlsIndexes() {
  const summary: GeneratedHlsIndexes = {
    attemptedCount: 0,
    successfulCount: 0,
    failedCount: 0,
    hasUsableAvcAacPair: false,
    video: [],
    audio: [],
  };
  function record(entry: IndexResult & {height?: number; locale?: string}) {
    const {itag, result, httpStatus, expired, redirected} = entry;
    const safe: IndexResult = {
      itag,
      result,
      ...(httpStatus &&
      Number.isInteger(httpStatus) &&
      httpStatus >= 100 &&
      httpStatus <= 599
        ? {httpStatus}
        : {}),
      ...(typeof expired === "boolean" ? {expired} : {}),
      ...(typeof redirected === "boolean" ? {redirected} : {}),
    };
    if (entry.height !== undefined) {
      summary.video.push({...safe, height: entry.height});
    } else {
      const locale =
        entry.locale &&
        /^[a-z]{2,3}(?:-[a-z]{4})?(?:-[a-z]{2}|-\d{3})?$/i.test(entry.locale)
          ? entry.locale
          : "und";
      summary.audio.push({...safe, locale});
    }
    summary.attemptedCount++;
    if (result === "ready") summary.successfulCount++;
    else summary.failedCount++;
    summary.hasUsableAvcAacPair =
      summary.video.some(v => v.result === "ready") &&
      summary.audio.some(a => a.result === "ready");
  }
  return {summary, record};
}

/** One preparation may receive the same media URL with different playback nonces. */
export function createIndexRequestGate() {
  const seen = new Set<string>();
  let duplicateCount = 0;
  return {
    claim(url: string) {
      const key = new URL(url);
      key.searchParams.delete("cpn");
      const value = key.toString();
      if (seen.has(value)) {
        duplicateCount++;
        return false;
      }
      seen.add(value);
      return true;
    },
    get duplicateCount() {
      return duplicateCount;
    },
  };
}
