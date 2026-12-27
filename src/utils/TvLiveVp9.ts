import type {LiveTrack} from "./TvLiveHls";
import {
  liveWebmClusters,
  parseVp9WebmInit,
  remuxVp9Cluster,
  vp9Mp4Init,
  type Vp9Track,
} from "./Vp9Webm.ts";

function containsVp9Entry(data: Uint8Array) {
  for (let i = 4; i + 4 <= Math.min(data.length, 65536); i++) {
    if (
      data[i] === 118 &&
      data[i + 1] === 112 &&
      data[i + 2] === 48 &&
      data[i + 3] === 57
    )
      return true;
  }
  return false;
}

/** Keep the absolute WebM clock even after an out-of-order DVR request. */
export async function prepareLiveVp9(
  input: LiveTrack,
  track: Vp9Track,
  seq: number,
  first: Uint8Array,
  kind: string | undefined,
) {
  if (kind === "combined" || kind === "media") {
    const init = kind === "combined" ? first : await input.getInit();
    if (!containsVp9Entry(init))
      throw new Error("Missing live VP9 sample entry");
    return {
      video: {...input, videoRange: track.videoRange},
      transport: "fmp4" as const,
    };
  }
  if (kind !== "webm") throw new Error("Unknown live VP9 container");
  const header = first[0] === 0x1a ? first : await input.getInit();
  const webm = parseVp9WebmInit(header, track);
  const init = vp9Mp4Init(track);
  const remux = (bytes: Uint8Array, sequence: number) =>
    remuxVp9Cluster(liveWebmClusters(bytes), webm, sequence, track.fps).data;
  const primed = remux(first, seq);
  const video: LiveTrack = {
    ...input,
    videoRange: track.videoRange,
    getInit: async () => init,
    getSegment: async sequence =>
      sequence === seq
        ? primed
        : remux(await input.getSegment(sequence), sequence),
  };
  return {video, transport: "remux" as const};
}
