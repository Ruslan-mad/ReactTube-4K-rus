/** A single unencrypted VP9 WebM track, repackaged without decoding frames. */
export interface Vp9Track {
  width: number;
  height: number;
  fps: number;
  videoRange: "SDR" | "PQ" | "HLG";
}

interface Element {
  id: number;
  start: number;
  end: number;
}

const SEGMENT = 0x18538067;
const CLUSTER = 0x1f43b675;

function requireValid(value: unknown): asserts value {
  if (!value) throw new Error("Invalid WebM VP9 segment");
}

function vint(data: Uint8Array, offset: number, end: number, id = false) {
  const byte = data[offset];
  requireValid(byte && offset < end);
  let length = 1;
  let mask = 128;
  while (!(byte & mask)) {
    mask >>= 1;
    length++;
  }
  requireValid((!id || length <= 4) && offset + length <= end);
  let value = id ? byte : byte & (mask - 1);
  let unknown = !id && value === mask - 1;
  for (let i = 1; i < length; i++) {
    value = value * 256 + data[offset + i];
    unknown = unknown && data[offset + i] === 255;
  }
  requireValid(unknown || Number.isSafeInteger(value));
  return {value: unknown ? Infinity : value, next: offset + length};
}

/** SABR delivers the Segment header and its children in separate buffers. */
function elements(data: Uint8Array, parent?: Element) {
  const result: Element[] = [];
  let pos = parent?.start ?? 0;
  const limit = parent?.end ?? data.length;
  while (pos < limit) {
    const {value: id, next} = vint(data, pos, limit, true);
    const {value: size, next: start} = vint(data, next, limit);
    const end =
      id === SEGMENT || (id === CLUSTER && size === Infinity)
        ? Math.min(start + size, limit)
        : start + size;
    requireValid(end <= limit && result.length < 100000);
    result.push({id, start, end});
    pos = end;
  }
  return result;
}

function uint(data: Uint8Array, field?: Element) {
  requireValid(
    field && field.end > field.start && field.end - field.start <= 8,
  );
  let value = 0;
  for (let p = field.start; p < field.end; p++) value = value * 256 + data[p];
  requireValid(Number.isSafeInteger(value));
  return value;
}

function ascii(value: string) {
  return Uint8Array.from(value.split("").map(c => c.charCodeAt(0)));
}

function concat(parts: Uint8Array[]) {
  const result = new Uint8Array(
    parts.reduce((sum, part) => sum + part.length, 0),
  );
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function words(...values: number[]) {
  const output = new Uint8Array(values.length * 4);
  const view = new DataView(output.buffer);
  values.forEach((value, i) => view.setUint32(4 * i, value));
  return output;
}

function shorts(...values: number[]) {
  const output = new Uint8Array(values.length * 2);
  const view = new DataView(output.buffer);
  values.forEach((value, i) => view.setUint16(2 * i, value));
  return output;
}

function box(type: string, ...parts: Uint8Array[]) {
  const size = parts.reduce((sum, part) => sum + part.length, 8);
  return concat([words(size), ascii(type), ...parts]);
}

export function vp9Codec(track: Vp9Track) {
  const level = track.fps > 30 ? 51 : 50;
  if (track.videoRange === "SDR") return `vp09.00.${level}.08`;
  return `vp09.02.${level}.10.01.09.${track.videoRange === "PQ" ? 16 : 18}.09.00`;
}

/** Empty sample tables and an mvex describe a fragmented, video-only movie. */
export function vp9Mp4Init(track: Vp9Track) {
  const {width, height, videoRange} = track;
  requireValid(width > 0 && height > 0 && width <= 8192 && height <= 8192);
  const hdr = videoRange !== "SDR";
  const primaries = hdr ? 9 : 1;
  const transfer = hdr ? (videoRange === "PQ" ? 16 : 18) : 1;
  const matrix = words(65536, 0, 0, 0, 65536, 0, 0, 0, 0x40000000);
  const mvhd = box(
    "mvhd",
    words(0, 0, 0, 1000, 0, 65536, 0x01000000, 0, 0),
    matrix,
    new Uint8Array(24),
    words(2),
  );
  const tkhd = box(
    "tkhd",
    words(7, 0, 0, 1, 0, 0, 0, 0, 0, 0),
    matrix,
    words(width * 65536, height * 65536),
  );
  const mdhd = box("mdhd", words(0, 0, 0, 1000, 0, 0x55c40000));
  const hdlr = box(
    "hdlr",
    words(0, 0),
    ascii("vide"),
    words(0, 0, 0),
    ascii("VideoHandler\0"),
  );
  const vpcC = box(
    "vpcC",
    words(0x01000000),
    new Uint8Array([
      hdr ? 2 : 0,
      track.fps > 30 ? 51 : 50,
      hdr ? 0xa2 : 0x82,
      primaries,
      transfer,
      primaries,
      0,
      0,
    ]),
  );
  const colr = box(
    "colr",
    ascii("nclx"),
    shorts(primaries, transfer, primaries),
    new Uint8Array(1),
  );
  const visual = box(
    "vp09",
    words(0, 1, 0, 0, 0, 0),
    shorts(width, height),
    words(0x480000, 0x480000, 0),
    shorts(1),
    new Uint8Array(32),
    shorts(24, 65535),
    vpcC,
    colr,
  );
  const stbl = box(
    "stbl",
    box("stsd", words(0, 1), visual),
    box("stts", words(0, 0)),
    box("stsc", words(0, 0)),
    box("stsz", words(0, 0, 0)),
    box("stco", words(0, 0)),
  );
  const dinf = box("dinf", box("dref", words(0, 1), box("url ", words(1))));
  const minf = box("minf", box("vmhd", words(1, 0, 0)), dinf, stbl);
  const trak = box("trak", tkhd, box("mdia", mdhd, hdlr, minf));
  const mvex = box("mvex", box("trex", words(0, 1, 1, 0, 0, 0)));
  return concat([
    box("ftyp", ascii("iso6"), words(1), ascii("iso6mp41dash")),
    box("moov", mvhd, trak, mvex),
  ]);
}

export function parseVp9WebmInit(data: Uint8Array, track: Vp9Track) {
  const segment = elements(data).find(el => el.id === SEGMENT);
  requireValid(segment);
  const children = elements(data, segment);
  const tracks = children.find(el => el.id === 0x1654ae6b);
  const info = children.find(el => el.id === 0x1549a966);
  requireValid(tracks && info);
  const entries = elements(data, tracks).filter(el => el.id === 0xae);
  requireValid(entries.length === 1);
  const fields = elements(data, entries[0]);
  const codec = fields.find(el => el.id === 0x86);
  const video = fields.find(el => el.id === 0xe0);
  requireValid(
    codec &&
      video &&
      codec.end - codec.start === 5 &&
      ascii("V_VP9").every((byte, pos) => data[codec.start + pos] === byte) &&
      !fields.some(el => el.id === 0x6d80),
  );
  const dims = elements(data, video);
  requireValid(
    uint(
      data,
      dims.find(el => el.id === 0xb0),
    ) === track.width &&
      uint(
        data,
        dims.find(el => el.id === 0xba),
      ) === track.height,
  );
  const number = uint(
    data,
    fields.find(el => el.id === 0xd7),
  );
  const scale = elements(data, info).find(el => el.id === 0x2ad7b1);
  const tickMs = scale ? uint(data, scale) / 1000000 : 1;
  requireValid(tickMs > 0 && tickMs <= 1000);
  const cues = children.find(el => el.id === 0x1c53bb6b);
  const starts = cues
    ? elements(data, cues)
        .filter(el => el.id === 0xbb)
        .map(point =>
          Math.round(
            uint(
              data,
              elements(data, point).find(el => el.id === 0xb3),
            ) * tickMs,
          ),
        )
    : [];
  return {number, tickMs, starts};
}

type Sample = {time: number; key: boolean; bytes: Uint8Array};

function parseFrames(
  data: Uint8Array,
  webm: ReturnType<typeof parseVp9WebmInit>,
) {
  const frames: Sample[] = [];
  for (const cluster of elements(data)) {
    if (cluster.id !== CLUSTER) continue;
    const children = elements(data, cluster);
    const base = uint(
      data,
      children.find(el => el.id === 0xe7),
    );
    for (const child of children) {
      if (child.id !== 0xa3 && child.id !== 0xa0) continue;
      const group = child.id === 0xa0 ? elements(data, child) : undefined;
      const block = group ? group.find(el => el.id === 0xa1) : child;
      requireValid(block);
      const {value: number, next} = vint(data, block.start, block.end);
      requireValid(number === webm.number && next + 3 < block.end);
      const relative = ((data[next] << 24) | (data[next + 1] << 16)) >> 16;
      const flags = data[next + 2];
      requireValid(!(flags & 6));
      const key = group ? !group.some(e => e.id === 0xfb) : !!(flags & 128);
      const time = Math.round((base + relative) * webm.tickMs);
      requireValid(
        time >= 0 && (!frames.length || frames[frames.length - 1].time < time),
      );
      frames.push({time, key, bytes: data.subarray(next + 3, block.end)});
    }
  }
  requireValid(frames.length > 0 && frames[0].key);
  return frames;
}

/** Preserve absolute timestamps, including out-of-order AVPlayer seek requests. */
export function remuxVp9Cluster(
  data: Uint8Array,
  webm: ReturnType<typeof parseVp9WebmInit>,
  sequence: number,
  fps: number,
  endMs?: number,
) {
  const frames = parseFrames(data, webm);
  const start = frames[0].time;
  const last = frames[frames.length - 1].time;
  const end = endMs ?? last + Math.max(1, Math.round(1000 / fps));
  requireValid(end > last && end - last <= 1000 && sequence >= 1);
  const table = new Uint8Array(frames.length * 12);
  const view = new DataView(table.buffer);
  let payload = 0;
  frames.forEach((frame, i) => {
    const duration = (frames[i + 1]?.time ?? end) - frame.time;
    view.setUint32(i * 12, duration);
    view.setUint32(i * 12 + 4, frame.bytes.length);
    view.setUint32(i * 12 + 8, frame.key ? 0x02000000 : 0x01010000);
    payload += frame.bytes.length;
  });
  const tfhd = box("tfhd", words(0x020000, 1));
  const tfdt = box(
    "tfdt",
    words(0x01000000, Math.floor(start / 4294967296), start),
  );
  const trun = box("trun", words(0x701, frames.length, 0), table);
  const moof = box(
    "moof",
    box("mfhd", words(0, sequence)),
    box("traf", tfhd, tfdt, trun),
  );
  new DataView(moof.buffer).setUint32(
    moof.length - table.length - 4,
    moof.length + 8,
  );
  const result = new Uint8Array(moof.length + 8 + payload);
  result.set(moof);
  result.set(words(payload + 8), moof.length);
  result.set(ascii("mdat"), moof.length + 4);
  let offset = moof.length + 8;
  for (const frame of frames) {
    result.set(frame.bytes, offset);
    offset += frame.bytes.length;
  }
  return {data: result, start, end, frameCount: frames.length};
}

/** Live fragments can bundle the WebM header and Clusters in one Segment. */
export function liveWebmClusters(data: Uint8Array) {
  const segment = elements(data).find(el => el.id === SEGMENT);
  return segment ? data.subarray(segment.start, segment.end) : data;
}
