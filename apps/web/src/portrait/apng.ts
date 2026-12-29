/**
 * A small clean-room APNG reader, for the clip rig's
 * frames under the ASCII pass. A WebGL texture upload of an animated `<img>`
 * takes only its default (first) frame, so the pass would show one still per
 * state; this reader splits an APNG into its frames, each a standalone PNG the
 * browser decodes (createImageBitmap), with the frame's rectangle, delay and
 * dispose/blend ops for the compositor in clipFrames.ts.
 *
 * Written from the APNG specification (the acTL / fcTL / fdAT chunks over
 * PNG's chunk layout); no code is copied. It reads chunk headers and copies
 * compressed bytes: nothing is inflated here, and pixels are never touched.
 *
 * Refusals (an `ApngError`): not a PNG, a truncated chunk, a bad CRC on a
 * chunk this reader rewrites, frames that leave the canvas, more frames than
 * `MAX_FRAMES`, or a canvas over `MAX_SIDE` pixels on a side.
 */

export const PNG_SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
/** A clip with more frames than this is refused (vulpi v2's longest has 120). */
const MAX_FRAMES = 2000;
/** A canvas wider or taller than this is refused (vulpi v2 is 320). */
const MAX_SIDE = 4096;
const MAX_CHUNK_LENGTH = 0x7fffffff;
const MAX_SHARED_CHUNKS = 64;
const CHUNK_TYPE_RE = /^[A-Za-z]{4}$/;

/** fcTL dispose_op: what happens to the frame's region before the next frame. */
export type ApngDispose = 'none' | 'background' | 'previous';
/** fcTL blend_op: the frame replaces its region (source) or draws over it (over). */
export type ApngBlend = 'source' | 'over';

export type ApngFrame = {
  x: number;
  y: number;
  width: number;
  height: number;
  /** The frame's display time (ms); a 0 denominator reads as 1/100 s per the spec. */
  delayMs: number;
  dispose: ApngDispose;
  blend: ApngBlend;
  /** The frame as a standalone PNG (its own IHDR size, the shared palette/ancillary chunks, its image data). */
  png: Uint8Array;
};

export type Apng = {
  width: number;
  height: number;
  /** acTL num_plays: 0 loops forever. */
  plays: number;
  frames: ApngFrame[];
  /** The sum of the frame delays (ms). */
  durationMs: number;
};

export class ApngError extends Error {
  override name = 'ApngError';
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 (the PNG polynomial) over `bytes`. */
export function crc32(bytes: Uint8Array, seed = 0xffffffff): number {
  let c = seed;
  for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** One PNG chunk: a 4-letter type over its data, length and CRC added. */
export function pngChunk(type: string, data: Uint8Array): Uint8Array {
  if (typeof type !== 'string' || !CHUNK_TYPE_RE.test(type)) fail('bad chunk type');
  if (!(data instanceof Uint8Array) || data.length > MAX_CHUNK_LENGTH) fail('bad chunk data');
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const DISPOSE: readonly ApngDispose[] = ['none', 'background', 'previous'];
const BLEND: readonly ApngBlend[] = ['source', 'over'];
/** Chunks before the image data that every frame's standalone PNG keeps (the palette, transparency, color space). */
const SHARED = new Set(['PLTE', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'pHYs', 'cICP']);

type Control = Omit<ApngFrame, 'png'> & { data: Uint8Array[] };
type Chunk = { type: string; data: Uint8Array };
type CanvasSize = { width: number; height: number };

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

function readChunkAt(bytes: Uint8Array, v: DataView, pos: number): { chunk: Chunk; nextPos: number } {
  if (pos + 12 > bytes.length) fail('truncated chunk');
  const length = v.getUint32(pos);
  if (length > MAX_CHUNK_LENGTH) fail('oversized chunk');
  const type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
  const dataEnd = pos + 8 + length;
  if (dataEnd + 4 > bytes.length) fail(`truncated ${type}`);
  if (v.getUint32(dataEnd) !== crc32(bytes.subarray(pos + 4, dataEnd))) fail(`bad CRC on ${type}`);
  return { chunk: { type, data: bytes.subarray(pos + 8, dataEnd) }, nextPos: dataEnd + 4 };
}

/** The chunks after the signature, each CRC-checked; stops after IEND. */
function* chunksOf(bytes: Uint8Array): Generator<Chunk> {
  const v = view(bytes);
  for (let pos = 8; pos < bytes.length;) {
    const { chunk, nextPos } = readChunkAt(bytes, v, pos);
    yield chunk;
    if (chunk.type === 'IEND') return;
    pos = nextPos;
  }
  fail('truncated PNG: missing IEND');
}

function parseDispose(code: number): ApngDispose {
  return DISPOSE[code] ?? fail('bad fcTL dispose_op');
}

function parseBlend(code: number): ApngBlend {
  return BLEND[code] ?? fail('bad fcTL blend_op');
}

/** One fcTL as a frame's rectangle, delay and ops (a 0 delay denominator reads as 1/100 s). */
function frameControl(data: Uint8Array): Control {
  if (data.length !== 26) fail('bad fcTL');
  const d = view(data);
  const width = d.getUint32(4);
  const height = d.getUint32(8);
  if (!width || !height) fail('bad fcTL dimensions');
  return {
    width,
    height,
    x: d.getUint32(12),
    y: d.getUint32(16),
    delayMs: (d.getUint16(20) / (d.getUint16(22) || 100)) * 1000,
    dispose: parseDispose(data[24]!),
    blend: parseBlend(data[25]!),
    data: [],
  };
}

/** What the chunk walk gathers. */
class Gathered {
  ihdr: Uint8Array | null = null;
  plays = 0;
  animated = false;
  defaultIsFirst = false;
  private nextSeq = 0;
  private fdatSeen = false;
  readonly shared: Uint8Array[] = [];
  readonly controls: Control[] = [];
  readonly idat: Uint8Array[] = [];

  take(chunk: Chunk): void {
    if (!this.ihdr && chunk.type !== 'IHDR') fail('IHDR must come first');
    const handler = CHUNK_HANDLERS.get(chunk.type);
    if (handler) handler(this, chunk.data);
    else this.sharedChunk(chunk);
  }

  ihdrChunk(data: Uint8Array): void {
    if (this.ihdr || data.length !== 13) fail('bad IHDR');
    this.ihdr = data;
  }

  actl(data: Uint8Array): void {
    if (data.length !== 8 || this.animated || this.idat.length > 0) fail('bad acTL');
    const numFrames = view(data).getUint32(0);
    if (!numFrames || numFrames > MAX_FRAMES) fail('bad acTL frame count');
    this.animated = true;
    this.plays = view(data).getUint32(4);
  }

  private expectSeq(data: Uint8Array, label: string): void {
    if (view(data).getUint32(0) !== this.nextSeq) fail(`out-of-order ${label} sequence`);
    this.nextSeq += 1;
  }

  fctl(data: Uint8Array): void {
    if (data.length !== 26) fail('bad fcTL');
    this.expectSeq(data, 'fcTL');
    if (this.controls.length === 0 && this.idat.length === 0) this.defaultIsFirst = true;
    this.controls.push(frameControl(data));
    if (this.controls.length > MAX_FRAMES) fail(`more than ${MAX_FRAMES} frames`);
  }

  idatChunk(data: Uint8Array): void {
    this.idat.push(data);
    // the default image is the first frame only when an fcTL came before any IDAT
    if (this.defaultIsFirst && this.controls.length === 1) this.controls[0]!.data.push(data);
  }

  fdatChunk(data: Uint8Array): void {
    const current = this.controls.at(-1);
    if (!current || data.length < 4) fail('fdAT without a frame');
    if (this.defaultIsFirst && this.controls.length === 1 && this.idat.length > 0) fail('fdAT mixed with IDAT frame');
    this.expectSeq(data, 'fdAT');
    this.fdatSeen = true;
    current.data.push(data.subarray(4));
  }

  private sharedChunk({ type, data }: Chunk): void {
    if (!SHARED.has(type) || this.idat.length > 0 || this.fdatSeen) return;
    if (this.shared.length >= MAX_SHARED_CHUNKS) fail(`more than ${MAX_SHARED_CHUNKS} shared chunks`);
    this.shared.push(pngChunk(type, data));
  }
}

const CHUNK_HANDLERS: ReadonlyMap<string, (g: Gathered, data: Uint8Array) => void> = new Map([
  ['IHDR', (g, d) => g.ihdrChunk(d)],
  ['acTL', (g, d) => g.actl(d)],
  ['fcTL', (g, d) => g.fctl(d)],
  ['IDAT', (g, d) => g.idatChunk(d)],
  ['fdAT', (g, d) => g.fdatChunk(d)],
]);

function fail(message: string): never {
  throw new ApngError(message);
}

function frameFitsCanvas(rect: { x: number; y: number; width: number; height: number }, canvas: CanvasSize): boolean {
  return rect.width > 0 && rect.height > 0 && rect.x + rect.width <= canvas.width && rect.y + rect.height <= canvas.height;
}

function frameCoversCanvas(rect: { x: number; y: number; width: number; height: number }, canvas: CanvasSize): boolean {
  return rect.x === 0 && rect.y === 0 && rect.width === canvas.width && rect.height === canvas.height;
}

/** A frame as a standalone PNG: the IHDR with the frame's size, the shared chunks, its data as IDAT. */
function framePng(ihdr: Uint8Array, shared: Uint8Array[], frame: Control, canvas: CanvasSize): ApngFrame {
  const { data, ...rect } = frame;
  if (!frameFitsCanvas(rect, canvas)) fail('a frame leaves the canvas');
  const head = ihdr.slice();
  view(head).setUint32(0, rect.width);
  view(head).setUint32(4, rect.height);
  const png = concat([PNG_SIGNATURE, pngChunk('IHDR', head), ...shared, ...data.map((d) => pngChunk('IDAT', d)), pngChunk('IEND', new Uint8Array(0))]);
  return { ...rect, png };
}

function verifyPngSignature(bytes: unknown): asserts bytes is Uint8Array {
  if (!(bytes instanceof Uint8Array) || bytes.length < 8 || PNG_SIGNATURE.some((b, i) => bytes[i] !== b)) {
    fail('not a PNG');
  }
}

function readCanvasSize(ihdr: Uint8Array): CanvasSize {
  const width = view(ihdr).getUint32(0);
  const height = view(ihdr).getUint32(4);
  if (!width || !height || width > MAX_SIDE || height > MAX_SIDE) fail(`canvas ${width}x${height} refused`);
  return { width, height };
}

function validateDefaultFrameRect(got: Gathered, canvas: CanvasSize): void {
  const first = got.defaultIsFirst ? got.controls[0] : undefined;
  if (!first || first.data.length === 0) return;
  if (!frameFitsCanvas(first, canvas)) fail('a frame leaves the canvas');
  if (!frameCoversCanvas(first, canvas)) fail('default frame must cover canvas');
}

function resolveControls(got: Gathered, canvas: CanvasSize): Control[] {
  if (got.animated && got.controls.length) {
    validateDefaultFrameRect(got, canvas);
    const active = got.controls.filter((c) => c.data.length > 0);
    return active.length ? active : fail('no frames');
  }
  if (!got.idat.length) fail('no frames');
  return [{ x: 0, y: 0, width: canvas.width, height: canvas.height, delayMs: 0, dispose: 'none', blend: 'source', data: got.idat }];
}

/** Read an APNG (or a plain PNG, as one frame) into its frames. */
export function parseApng(bytes: Uint8Array): Apng {
  verifyPngSignature(bytes);
  const got = new Gathered();
  for (const chunk of chunksOf(bytes)) got.take(chunk);
  const ihdr = got.ihdr ?? fail('no IHDR');
  const canvas = readCanvasSize(ihdr);
  const frames = resolveControls(got, canvas).map((c) => framePng(ihdr, got.shared, c, canvas));
  return { ...canvas, plays: got.plays, frames, durationMs: frames.reduce((n, f) => n + f.delayMs, 0) };
}

function safeDelay(d: number): number {
  return Number.isFinite(d) && d > 0 ? d : 0;
}

function totalDuration(delaysMs: readonly number[]): number {
  let total = 0;
  for (let i = 0; i < delaysMs.length; i += 1) total += safeDelay(delaysMs[i]!);
  return total;
}

function resolvePlaybackOffset(elapsedMs: number, total: number, loop: boolean): number | 'last' {
  if (!Number.isFinite(elapsedMs)) return elapsedMs === Number.POSITIVE_INFINITY && !loop ? 'last' : 0;
  const clamped = Math.max(0, elapsedMs);
  if (clamped < total) return clamped;
  return loop ? clamped % total : 'last';
}

function findFrameByOffset(delaysMs: readonly number[], offsetMs: number): number {
  let remaining = offsetMs;
  for (let i = 0; i < delaysMs.length; i += 1) {
    remaining -= safeDelay(delaysMs[i]!);
    if (remaining < 0) return i;
  }
  return delaysMs.length - 1;
}

/**
 * The frame shown `elapsedMs` into a play: a looping clip wraps, a play-once
 * clip holds its last frame. Pure (the delays, not the frames).
 */
export function frameIndexAt(delaysMs: readonly number[], elapsedMs: number, loop: boolean): number {
  if (!Array.isArray(delaysMs) || delaysMs.length <= 1) return 0;
  const total = totalDuration(delaysMs);
  if (!(total > 0) || !Number.isFinite(total)) return 0;
  const offset = resolvePlaybackOffset(elapsedMs, total, loop);
  return offset === 'last' ? delaysMs.length - 1 : findFrameByOffset(delaysMs, offset);
}
