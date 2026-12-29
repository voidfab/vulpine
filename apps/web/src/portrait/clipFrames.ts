/**
 * A clip's frames as a texture source the ASCII
 * pass can read every animation frame, and the bounded caches behind the clip
 * rig's lazy load.
 *
 * Two decoders, one shape (`ClipFrameSource.frameAt(elapsedMs, loop)`):
 *
 * - `image-decoder`: WebCodecs `ImageDecoder` where the page has it (Chromium):
 *   the browser decodes the frame asked for, on demand, fully composed; the
 *   source returns the newest decoded `VideoFrame` and asks for the next one.
 *   No frame is held beyond the one shown.
 * - `atlas`: everywhere else (WebKit has no `ImageDecoder` today): the APNG is
 *   split once by apng.ts, each frame decoded once (`createImageBitmap`), and a
 *   2D canvas composes them forward in order with each frame's dispose and
 *   blend ops. A loop or a seek backwards clears and starts again.
 *
 * - `snapshots`: where the page can resize a bitmap
 *   (`createImageBitmap(source, {resizeWidth, resizeHeight})`), the atlas
 *   compositor runs once at decode, each composed frame is kept as one
 *   bitmap at `frameScale` of the canvas, and the frame bitmaps are closed as
 *   it goes. The pass samples a mip level that spans one ASCII cell (about
 *   10 px), so half the canvas is drawn the same; the frames hold a quarter
 *   of the full canvas's bytes and each upload is a quarter the size, and
 *   the frame's bitmap is its own upload key (no compose per frame).
 *   A frame that reads nothing from the canvas and leaves
 *   nothing the next frame reads (`resizeAtDecode`) skips the compositor: its
 *   PNG is decoded straight to the snapshot's size
 *   (`createImageBitmap(blob, {resizeWidth, resizeHeight})`), the same pixels
 *   with no full-size bitmap and no canvas copy. `composeAtScale` (the
 *   bench's third way) decodes every frame at the scale and composes on a
 *   canvas that size. It is the default where the page can resize at decode
 *   (CLIP_COMPOSE_AT_SCALE): measured a 35 percent lower decode peak at
 *   0.25 and 10 percent at 0.5, and a frame edge that lands between scaled
 *   pixels is not seen under 10 px ASCII cells. Vigil's Look → Effect →
 *   "Decode at the cell's scale" (`vigil.decode.v1`, `?composeAtScale=0`)
 *   turns it off.
 *
 * All are decoded only while the ASCII pass runs over a clip rig; the `<img>`
 * the browser animates itself stays the picture otherwise.
 */
import { ApngError, frameIndexAt, parseApng, type Apng, type ApngFrame } from './apng';
import { safeMonoNowMs } from '../safeClock';

export type ClipDecoderKind = 'image-decoder' | 'atlas' | 'snapshots';

/** The scale the `snapshots` decoder keeps frames at (half the canvas on a side). */
export const CLIP_FRAME_SCALE = 0.5;
/**
 * The snapshot scales a portrait may ask for, smallest
 * first. Quantized, so a small resize does not decode the clip again; the
 * ceiling is CLIP_FRAME_SCALE, the half size measured.
 */
export const CLIP_FRAME_SCALES: readonly number[] = [0.25, CLIP_FRAME_SCALE];
/** Source pixels each ASCII cell keeps across at the derived scale (the pass samples the mip level spanning one cell; two keep its box filter honest). */
const SOURCE_PX_PER_CELL = 2;

/**
 * The snapshots' scale from the pass's cell (CSS px), the
 * portrait's drawn width (CSS px) and the clip's canvas width (px): the
 * smallest of CLIP_FRAME_SCALES that keeps SOURCE_PX_PER_CELL source pixels
 * a cell, so a 300 px portrait at the default 10 px cell keeps v4's 320 px
 * frames at a quarter (80 px a side) and thinking's 192 frames hold about
 * 4.9 MB instead of 19.7. A reading it cannot use (zero, NaN) keeps
 * CLIP_FRAME_SCALE. Pure.
 */
export function clipFrameScale(cellPx: number, portraitPx: number, canvasPx: number): number {
  if (!(Number.isFinite(cellPx) && cellPx > 0) || !(Number.isFinite(portraitPx) && portraitPx > 0) || !(Number.isFinite(canvasPx) && canvasPx > 0)) return CLIP_FRAME_SCALE;
  const need = (SOURCE_PX_PER_CELL * portraitPx) / (cellPx * canvasPx);
  return CLIP_FRAME_SCALES.find((scale) => scale >= need) ?? CLIP_FRAME_SCALE;
}

/** The snapshots compose at their scale unless a caller says otherwise (see the header). */
export const CLIP_COMPOSE_AT_SCALE = true;

/** Frame PNGs decoded at once (bounds peak bytes and non-abortable work on retirement). */
const FRAME_DECODE_BATCH = 8;

export type ClipFrameSource = {
  readonly kind: ClipDecoderKind;
  readonly width: number;
  readonly height: number;
  readonly frameCount: number;
  readonly durationMs: number;
  /** Wall time of the decode, from the bytes to the first frame ready (ms). */
  readonly decodeMs: number;
  /** The APNG's own play count (0 loops forever, as the `<img>` does). */
  readonly plays: number;
  /** The bytes the decoded frames hold (width x height x 4 per kept bitmap; 0 when frames are decoded on demand). */
  readonly heldBytes: number;
  /** The index of the frame `frameAt` returned last (-1 before any), the pass's upload key. */
  readonly shown: number;
  /** The frame `elapsedMs` into the play (a play-once clip holds its last frame); null before the first frame is ready. */
  frameAt(elapsedMs: number, loop: boolean): TexImageSource | null;
  close(): void;
  /** Stop queued on-demand work when the final reader retires, retaining reusable settled frames. */
  pause?(): void;
  /** Frames decoded straight to the snapshot size, skipping the compositor (snapshots only). */
  readonly resizedAtDecode?: number;
  /** The most bytes the decode held at once (the canvas, one batch of frame bitmaps, the snapshots); snapshots only. */
  readonly decodePeakBytes?: number;
};

/** The few parts of a 2D context the compositor uses. */
export type Compose2D = {
  clearRect(x: number, y: number, w: number, h: number): void;
  drawImage(image: CanvasImageSource, x: number, y: number): void;
  getImageData(x: number, y: number, w: number, h: number): ImageData;
  putImageData(data: ImageData, x: number, y: number): void;
};

export type ComposeCanvas = { width: number; height: number; context: Compose2D; source: TexImageSource };

type Bitmap = CanvasImageSource & TexImageSource & { close?: () => void };

function safeClose(resource: { close?: () => void } | null | undefined): void {
  try {
    resource?.close?.();
  } catch {
    // REASON: best-effort disposal guarantees remaining bitmaps and decoders still close cleanly.
  }
}

/** Own partial batches as well as their late results (bitmap APIs have no abort).
 * Disposal is immediate for known images; every already-started promise closes
 * its own result if it settles after abort, failure or source eviction. */
class BitmapOwner {
  private readonly images = new Set<Bitmap>();
  private retired = false;
  private readonly abort = () => this.close();

  constructor(private readonly signal?: AbortSignal) {
    if (signal?.aborted) this.close();
    else signal?.addEventListener('abort', this.abort, { once: true });
  }

  get closed(): boolean { return this.retired; }

  own(promise: Promise<Bitmap>): Promise<Bitmap> {
    return promise.then((image) => {
      if (this.retired) safeClose(image);
      else this.images.add(image);
      return image;
    });
  }

  release(image: Bitmap): void {
    if (this.images.delete(image)) safeClose(image);
  }

  close(): void {
    if (this.retired) return;
    this.retired = true;
    this.signal?.removeEventListener('abort', this.abort);
    const held = [...this.images];
    this.images.clear();
    for (const image of held) safeClose(image);
  }
}

type DecodedImage = { image: VideoFrame };
type WebImageDecoder = {
  tracks: { ready: Promise<void>; selectedTrack: { frameCount: number } | null };
  decode(options: { frameIndex: number; completeFramesOnly?: boolean }): Promise<DecodedImage>;
  /** ImageDecoder.reset aborts queued decode promises without closing the decoder or its tracks. */
  reset?(): void;
  close(): void;
};
export type ImageDecoderClass = {
  new (init: { data: ArrayBuffer | Uint8Array; type: string }): WebImageDecoder;
  isTypeSupported(type: string): Promise<boolean>;
};

/** What a decode needs from the page; tests hand in fakes, and a field not given is the page's own. */
export type ClipDecodeEnv = {
  /** The shared load's lifetime, not an individual view's. Settled cache entries stay reusable. */
  signal?: AbortSignal;
  ImageDecoder?: ImageDecoderClass | null;
  createImageBitmap?: ((blob: Blob) => Promise<Bitmap>) | null;
  makeCanvas?: ((width: number, height: number) => ComposeCanvas | null) | null;
  now?: () => number;
  /** A composed canvas as a bitmap of `width` x `height` (absent: no `snapshots` decoder). */
  snapshot?: ((source: TexImageSource, width: number, height: number) => Promise<Bitmap>) | null;
  /** The snapshots' scale (0..1]; default CLIP_FRAME_SCALE. */
  frameScale?: number;
  /** A frame PNG decoded straight to `width` x `height` (absent: every frame goes through the compositor). */
  decodeResized?: ((blob: Blob, width: number, height: number) => Promise<Bitmap>) | null;
  /**
   * Compose every frame at the snapshot's scale (decoded resized, drawn on a canvas that size); a
   * frame's edges land between the scaled pixels. Absent is CLIP_COMPOSE_AT_SCALE (on); false
   * composes full size, then scales (a frame that stands alone still decodes straight to its snapshot).
   */
  composeAtScale?: boolean;
  /** The clip's frames from its bytes (default parseApng; the effects bench hands in its animated-WebP splitter). */
  parse?: ((bytes: Uint8Array) => Apng) | null;
};

function pageCanvas(width: number, height: number): ComposeCanvas | null {
  const canvas: (OffscreenCanvas | HTMLCanvasElement) | null = typeof OffscreenCanvas === 'function'
    ? new OffscreenCanvas(width, height)
    : typeof document === 'object' ? Object.assign(document.createElement('canvas'), { width, height }) : null;
  // SAFETY: 2D rendering context provides clearRect/drawImage/getImageData/putImageData
  const context = canvas?.getContext('2d') as Compose2D | null | undefined;
  return canvas && context ? { width, height, context, source: canvas } : null;
}

type ResizeBitmap = (source: unknown, options?: { resizeWidth?: number; resizeHeight?: number; resizeQuality?: string }) => Promise<Bitmap>;

/** The page's own decode environment. */
function pageDecodeEnv(): ClipDecodeEnv {
  // SAFETY: feature-detect optional browser WebCodecs and bitmap globals
  const scope = globalThis as { ImageDecoder?: ImageDecoderClass; createImageBitmap?: ResizeBitmap };
  const make = typeof scope.createImageBitmap === 'function' ? scope.createImageBitmap.bind(scope) : null;
  return {
    ImageDecoder: typeof scope.ImageDecoder === 'function' ? scope.ImageDecoder : null,
    createImageBitmap: make ? (blob) => make(blob) : null,
    makeCanvas: pageCanvas,
    now: safeMonoNowMs,
    snapshot: make ? (source, width, height) => make(source, { resizeWidth: width, resizeHeight: height, resizeQuality: 'medium' }) : null,
    decodeResized: make ? (blob, width, height) => make(blob, { resizeWidth: width, resizeHeight: height, resizeQuality: 'medium' }) : null,
  };
}

/** A frame's standalone image as a Blob: a PNG, or (the bench's WebP splitter) a still WebP when it starts `RIFF`. */
export function frameBlob(image: Uint8Array): Blob {
  const riff = image[0] === 0x52 && image[1] === 0x49 && image[2] === 0x46 && image[3] === 0x46;
  // SAFETY: Uint8Array bytes are a valid BlobPart for browser Blob construction
  return new Blob([image as BlobPart], { type: riff ? 'image/webp' : 'image/png' });
}

/** A bitmap's bytes as the GPU or the heap holds it (RGBA). */
function bitmapBytes(width: number, height: number): number {
  const w = Number.isFinite(width) && width > 0 ? width : 0;
  const h = Number.isFinite(height) && height > 0 ? height : 0;
  const bytes = w * h * 4;
  return Number.isFinite(bytes) ? bytes : 0;
}

function elapsedSince(now: () => number, started: number): number {
  const dt = now() - started;
  return Number.isFinite(dt) && dt >= 0 ? dt : 0;
}

function safeNonNeg(value: number): number {
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

function parseValidApng(bytes: Uint8Array, parse?: ((bytes: Uint8Array) => Apng) | null): Apng | null {
  const apng = (parse ?? parseApng)(bytes);
  const validDims = Number.isFinite(apng.width) && apng.width > 0 && Number.isFinite(apng.height) && apng.height > 0;
  if (!validDims || !Array.isArray(apng.frames) || apng.frames.length === 0) return null;
  return apng;
}

function hasValidRect(rect: FrameRect): boolean {
  return Number.isFinite(rect.x) && Number.isFinite(rect.y)
    && Number.isFinite(rect.width) && rect.width > 0
    && Number.isFinite(rect.height) && rect.height > 0;
}

/** The type ImageDecoder takes for an APNG, or null when it takes neither spelling. */
async function decoderType(ImageDecoder: ImageDecoderClass, signal?: AbortSignal): Promise<string | null> {
  for (const type of ['image/apng', 'image/png']) {
    signal?.throwIfAborted();
    const supported = await ImageDecoder.isTypeSupported(type).catch(() => {
      // REASON: unsupported MIME probe rejection means this decoder type is unavailable
      return false;
    });
    signal?.throwIfAborted();
    if (supported) return type;
  }
  return null;
}

/**
 * The compositor: frames applied forward in order onto one canvas, with the
 * APNG ops (dispose of the frame before, then blend this one). Exported for
 * the tests; `atlasSource` drives it.
 */
export class ApngCompositor {
  private at = -1;
  private saved: ImageData | null = null;

  /** `scale`: the canvas is the APNG's canvas at that scale, and each bitmap its frame's `scaledRect`. */
  constructor(private readonly apng: Apng, private readonly bitmaps: readonly Bitmap[], private readonly canvas: ComposeCanvas, private readonly scale = 1) {}

  /** The canvas showing frame `index` (composing forward from the frame shown, or from a clear canvas). */
  seek(index: number): TexImageSource {
    if (this.apng.frames.length === 0) return this.canvas.source;
    const idx = Number.isFinite(index) ? Math.trunc(index) : 0;
    const target = Math.max(0, Math.min(idx, this.apng.frames.length - 1));
    if (target === this.at) return this.canvas.source;
    if (target < this.at) this.reset();
    for (let i = this.at + 1; i <= target; i += 1) this.apply(i);
    return this.canvas.source;
  }

  get shown(): number {
    return this.at;
  }

  /**
   * Start again from a clear canvas at frame `index`, which
   * must be `standsAlone` (it reads nothing from the canvas), after frames the
   * compositor never painted (they were decoded straight to their snapshots).
   */
  restartAt(index: number): void {
    this.reset();
    if (this.apng.frames.length === 0) return;
    const idx = Number.isFinite(index) ? Math.trunc(index) : 0;
    this.at = Math.max(-1, Math.min(idx, this.apng.frames.length) - 1);
  }

  private reset(): void {
    this.canvas.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.at = -1;
    this.saved = null;
  }

  private disposePrevious(ctx: Compose2D): void {
    const prevRaw = this.at >= 0 ? this.apng.frames[this.at] : undefined;
    const before = prevRaw ? scaledRect(prevRaw, this.scale) : null;
    if (!before || !hasValidRect(before)) return;
    if (before.dispose === 'background') {
      ctx.clearRect(before.x, before.y, before.width, before.height);
    } else if (before.dispose === 'previous') {
      if (this.saved) ctx.putImageData(this.saved, before.x, before.y);
      else ctx.clearRect(before.x, before.y, before.width, before.height);
    }
  }

  private apply(i: number): void {
    const ctx = this.canvas.context;
    this.disposePrevious(ctx);
    const raw = this.apng.frames[i];
    const bitmap = this.bitmaps[i];
    if (!raw || !bitmap) {
      this.saved = null;
      this.at = i;
      return;
    }
    const frame = scaledRect(raw, this.scale);
    if (!hasValidRect(frame)) {
      this.saved = null;
      this.at = i;
      return;
    }
    this.saved = frame.dispose === 'previous' && i > 0 ? ctx.getImageData(frame.x, frame.y, frame.width, frame.height) : null;
    if (frame.blend === 'source') ctx.clearRect(frame.x, frame.y, frame.width, frame.height);
    ctx.drawImage(bitmap, frame.x, frame.y);
    this.at = i;
  }
}

type FrameRect = Pick<ApngFrame, 'x' | 'y' | 'width' | 'height' | 'dispose' | 'blend'>;

/**
 * A frame's rectangle on a canvas at `scale` (edges rounded, so frames
 * that meet still meet; at least a pixel a side). Scale 1 is the frame.
 */
export function scaledRect<F extends FrameRect>(frame: F, scale: number): F {
  if (!Number.isFinite(scale) || scale <= 0 || scale === 1) return frame;
  const x = Math.round(frame.x * scale);
  const y = Math.round(frame.y * scale);
  const right = Math.round((frame.x + frame.width) * scale);
  const bottom = Math.round((frame.y + frame.height) * scale);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(right) || !Number.isFinite(bottom)) return frame;
  return {
    ...frame, x, y,
    width: Math.max(1, right - x),
    height: Math.max(1, bottom - y),
  };
}

function coversCanvas(frame: FrameRect, width: number, height: number): boolean {
  return frame.x === 0 && frame.y === 0 && frame.width === width && frame.height === height;
}

/**
 * Frame `i` composes to its own pixels whatever the canvas
 * held: it covers the canvas, does not restore it afterwards (dispose
 * previous saves what was under it), and replaces it (blend source) or draws
 * on a clear one (the first frame, or after a full-canvas dispose background).
 */
export function standsAlone(apng: Apng, i: number): boolean {
  if (!(Number.isFinite(apng.width) && apng.width > 0 && Number.isFinite(apng.height) && apng.height > 0)) return false;
  const frame = apng.frames[i];
  if (!frame || !coversCanvas(frame, apng.width, apng.height) || frame.dispose === 'previous') return false;
  if (frame.blend === 'source' || i === 0) return true;
  const before = apng.frames[i - 1];
  return Boolean(before && coversCanvas(before, apng.width, apng.height) && before.dispose === 'background');
}

/**
 * The frames that need no compositor: frame `i` stands
 * alone and so does the frame after it (the next frame reads nothing it left);
 * the last frame needs only to stand alone. Pure.
 */
export function resizeAtDecode(apng: Apng): boolean[] {
  const alone = apng.frames.map((_, i) => standsAlone(apng, i));
  return alone.map((ok, i) => ok && (i + 1 >= alone.length || alone[i + 1]!));
}

async function decodeAtlasBatches(
  apng: Apng,
  decode: (blob: Blob) => Promise<Bitmap>,
  owner: BitmapOwner,
  signal?: AbortSignal,
): Promise<Bitmap[]> {
  const bitmaps: Bitmap[] = [];
  for (let at = 0; at < apng.frames.length; at += FRAME_DECODE_BATCH) {
    signal?.throwIfAborted();
    bitmaps.push(...await Promise.all(apng.frames.slice(at, at + FRAME_DECODE_BATCH).map(async (frame) => {
      signal?.throwIfAborted();
      return owner.own(decode(frameBlob(frame.png)));
    })));
  }
  signal?.throwIfAborted();
  return bitmaps;
}

async function atlasSource(bytes: Uint8Array, env: ClipDecodeEnv, started: number): Promise<ClipFrameSource | null> {
  const now = env.now ?? safeMonoNowMs;
  if (!env.createImageBitmap || !env.makeCanvas) return null;
  env.signal?.throwIfAborted();
  const apng = parseValidApng(bytes, env.parse);
  env.signal?.throwIfAborted();
  if (!apng) return null;
  const canvas = env.makeCanvas(apng.width, apng.height);
  if (!canvas) return null;
  const owner = new BitmapOwner(env.signal);
  try {
    const bitmaps = await decodeAtlasBatches(apng, env.createImageBitmap, owner, env.signal);
    const compositor = new ApngCompositor(apng, bitmaps, canvas);
    const delays = apng.frames.map((f) => f.delayMs);
    compositor.seek(0);
    const heldBytes = apng.frames.reduce((n, f) => n + bitmapBytes(f.width, f.height), 0) + bitmapBytes(apng.width, apng.height);
    return {
      kind: 'atlas', width: apng.width, height: apng.height, frameCount: apng.frames.length,
      durationMs: safeNonNeg(apng.durationMs), decodeMs: elapsedSince(now, started),
      plays: Math.floor(safeNonNeg(apng.plays)), heldBytes,
      get shown() { return compositor.shown; },
      frameAt: (elapsedMs, loop) => (owner.closed ? null : compositor.seek(frameIndexAt(delays, elapsedMs, loop))),
      close: () => owner.close(),
    };
  } catch (error) {
    owner.close();
    throw error;
  }
}

function resolveTrackFrameCount(decoder: WebImageDecoder, apng: Apng): number {
  const trackCount = decoder.tracks.selectedTrack?.frameCount;
  const validTrack = typeof trackCount === 'number' && Number.isFinite(trackCount) && trackCount > 0
    ? Math.floor(trackCount)
    : apng.frames.length;
  return Math.min(validTrack, apng.frames.length);
}

type ImageDecoderState = { shown: VideoFrame | null; readonly closed: boolean; close(): void };

function makeImageDecoderSource(
  decoder: WebImageDecoder,
  apng: Apng,
  count: number,
  initialFrame: VideoFrame,
  decodeMs: number,
  state: ImageDecoderState,
): ClipFrameSource {
  state.shown = initialFrame;
  const delays = apng.frames.slice(0, count).map((f) => f.delayMs);
  // shownIndex is the frame drawn; returned marks frameAt's first answer (its upload key before it is -1).
  let returned = false;
  let shownIndex = 0;
  let wanted = -1;
  let generation = 0;

  const pause = () => {
    if (state.closed || wanted < 0) return;
    generation += 1;
    wanted = -1;
    // Native ImageDecoder supports reset. An older adapter without it still
    // fences and closes the late result without poisoning a resumed request.
    try { decoder.reset?.(); } catch { /* REASON: reset is a best-effort optimization; the generation fence still retires and closes late frames. */ }
  };

  const acceptFrame = (index: number, asked: number, image: VideoFrame) => {
    if (state.closed || asked !== generation) {
      safeClose(image);
      return;
    }
    wanted = -1;
    safeClose(state.shown);
    state.shown = image;
    shownIndex = index;
  };

  const ask = (index: number) => {
    if (wanted >= 0 || index === shownIndex) return;
    wanted = index;
    const asked = generation;
    let pending: Promise<DecodedImage>;
    try {
      pending = decoder.decode({ frameIndex: index, completeFramesOnly: true });
    } catch {
      // REASON: synchronous decode failure clears pending index so later ticks retry without crashing the frame loop.
      if (asked === generation) wanted = -1;
      return;
    }
    pending.then(
      (result) => acceptFrame(index, asked, result.image),
      () => {
        // REASON: transient frame decode failure clears pending index so later ticks retry
        if (asked === generation) wanted = -1;
      },
    );
  };

  return {
    kind: 'image-decoder', width: apng.width, height: apng.height, frameCount: count,
    durationMs: safeNonNeg(apng.durationMs), decodeMs, plays: Math.floor(safeNonNeg(apng.plays)), heldBytes: 0,
    get shown() { return returned ? shownIndex : -1; },
    frameAt: (elapsedMs, loop) => {
      if (state.closed) return null;
      ask(frameIndexAt(delays, elapsedMs, loop));
      returned = true;
      return state.shown;
    },
    pause,
    close: state.close,
  };
}

async function imageDecoderSource(bytes: Uint8Array, env: ClipDecodeEnv, started: number): Promise<ClipFrameSource | null> {
  const now = env.now ?? safeMonoNowMs;
  const ImageDecoder = env.ImageDecoder;
  if (!ImageDecoder) return null;
  const type = await decoderType(ImageDecoder, env.signal);
  env.signal?.throwIfAborted();
  if (!type) return null;
  const apng = parseValidApng(bytes, env.parse);
  env.signal?.throwIfAborted();
  if (!apng) return null;
  const decoder = new ImageDecoder({ data: bytes, type });
  let closed = false;
  const state: ImageDecoderState = {
    shown: null,
    get closed() { return closed; },
    close: () => {
      if (closed) return;
      closed = true;
      env.signal?.removeEventListener('abort', state.close);
      safeClose(state.shown);
      state.shown = null;
      safeClose(decoder);
    },
  };
  env.signal?.addEventListener('abort', state.close, { once: true });
  try {
    env.signal?.throwIfAborted();
    await decoder.tracks.ready;
    env.signal?.throwIfAborted();
    const count = resolveTrackFrameCount(decoder, apng);
    if (count <= 0) { state.close(); return null; }
    const first = (await decoder.decode({ frameIndex: 0, completeFramesOnly: true })).image;
    if (closed) { safeClose(first); return null; }
    return makeImageDecoderSource(decoder, apng, count, first, elapsedSince(now, started), state);
  } catch (error) {
    state.close();
    throw error;
  }
}

/** The snapshots' size for a canvas at `scale` (at least one pixel a side). */
export function snapshotSize(width: number, height: number, scale: number): { width: number; height: number } {
  const w = Number.isFinite(width) && width > 0 ? width : 1;
  const h = Number.isFinite(height) && height > 0 ? height : 1;
  const s = Number.isFinite(scale) && scale > 0 ? Math.min(1, scale) : CLIP_FRAME_SCALE;
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}

type SnapshotPlan = {
  size: { width: number; height: number };
  scale: number;
  canvas: ComposeCanvas;
  direct: boolean[];
};

type PreparedSnapshots = {
  apng: Apng;
  plan: SnapshotPlan;
  decode: (blob: Blob) => Promise<Bitmap>;
  snap: (source: TexImageSource, width: number, height: number) => Promise<Bitmap>;
  resized: ((blob: Blob, width: number, height: number) => Promise<Bitmap>) | null;
};

function snapshotComposeScale(apngWidth: number, snapWidth: number, composeAtScale: boolean | undefined, hasResized: boolean): number {
  return hasResized && (composeAtScale ?? CLIP_COMPOSE_AT_SCALE) ? snapWidth / apngWidth : 1;
}

function planSnapshots(
  apng: Apng,
  env: ClipDecodeEnv,
  makeCanvas: (width: number, height: number) => ComposeCanvas | null,
  resized: ((blob: Blob, width: number, height: number) => Promise<Bitmap>) | null,
): SnapshotPlan | null {
  const size = snapshotSize(apng.width, apng.height, env.frameScale ?? CLIP_FRAME_SCALE);
  // composing at scale needs the resizing decode; the canvas is then the snapshot's size
  const scale = snapshotComposeScale(apng.width, size.width, env.composeAtScale, resized !== null);
  const dims = scale === 1 ? apng : size;
  const canvas = makeCanvas(dims.width, dims.height);
  if (!canvas) return null;
  const direct = resized && scale === 1 ? resizeAtDecode(apng) : apng.frames.map(() => false);
  return { size, scale, canvas, direct };
}

function prepareSnapshots(bytes: Uint8Array, env: ClipDecodeEnv): PreparedSnapshots | null {
  const { createImageBitmap: decode, snapshot: snap, makeCanvas } = env;
  if (!decode || !snap || !makeCanvas) return null;
  env.signal?.throwIfAborted();
  const apng = parseValidApng(bytes, env.parse);
  env.signal?.throwIfAborted();
  if (!apng) return null;
  const resized = env.decodeResized ?? null;
  const plan = planSnapshots(apng, env, makeCanvas, resized);
  return plan ? { apng, plan, decode, snap, resized } : null;
}

function decodeSnapshotFrame(
  apng: Apng,
  index: number,
  plan: SnapshotPlan,
  decode: (blob: Blob) => Promise<Bitmap>,
  resized: ((blob: Blob, width: number, height: number) => Promise<Bitmap>) | null,
): Promise<Bitmap> {
  const frame = apng.frames[index]!;
  const blob = frameBlob(frame.png);
  if (plan.direct[index] && resized) return resized(blob, plan.size.width, plan.size.height);
  if (plan.scale === 1 || !resized) return decode(blob);
  const rect = scaledRect(frame, plan.scale);
  return resized(blob, rect.width, rect.height);
}

function snapshotFrameBytes(apng: Apng, index: number, plan: SnapshotPlan): number {
  const rect = plan.direct[index] ? plan.size : scaledRect(apng.frames[index]!, plan.scale);
  return bitmapBytes(rect.width, rect.height);
}

async function composeBatchSnapshots(
  indices: readonly number[],
  decoded: readonly Bitmap[],
  plan: SnapshotPlan,
  bitmaps: Bitmap[],
  compositor: ApngCompositor,
  snap: (source: TexImageSource, width: number, height: number) => Promise<Bitmap>,
  owner: BitmapOwner,
  signal?: AbortSignal,
): Promise<Bitmap[]> {
  // createImageBitmap copies the canvas when it is called, so the batch's snapshots resolve together
  return Promise.all(indices.map(async (i, k) => {
    signal?.throwIfAborted();
    if (plan.direct[i]) return decoded[k]!;
    bitmaps[i] = decoded[k]!;
    // the frames before were decoded straight to their snapshots: this one stands alone (resizeAtDecode)
    if (compositor.shown < i - 1) compositor.restartAt(i);
    return owner.own(snap(compositor.seek(i), plan.size.width, plan.size.height));
  }));
}

async function decodeSnapshotBatches(
  apng: Apng,
  plan: SnapshotPlan,
  decode: (blob: Blob) => Promise<Bitmap>,
  snap: (source: TexImageSource, width: number, height: number) => Promise<Bitmap>,
  resized: ((blob: Blob, width: number, height: number) => Promise<Bitmap>) | null,
  owner: BitmapOwner,
  signal?: AbortSignal,
): Promise<{ snapshots: Bitmap[]; batchPeak: number }> {
  const bitmaps: Bitmap[] = [];
  const compositor = new ApngCompositor(apng, bitmaps, plan.canvas, plan.scale);
  const snapshots: Bitmap[] = [];
  let batchPeak = 0;
  for (let at = 0; at < apng.frames.length; at += FRAME_DECODE_BATCH) {
    signal?.throwIfAborted();
    const indices = apng.frames.slice(at, at + FRAME_DECODE_BATCH).map((_, k) => at + k);
    batchPeak = Math.max(batchPeak, indices.reduce((n, i) => n + snapshotFrameBytes(apng, i, plan), 0));
    const decoded = await Promise.all(indices.map(async (i) => {
      signal?.throwIfAborted();
      return owner.own(decodeSnapshotFrame(apng, i, plan, decode, resized));
    }));
    signal?.throwIfAborted();
    snapshots.push(...await composeBatchSnapshots(indices, decoded, plan, bitmaps, compositor, snap, owner, signal));
    signal?.throwIfAborted();
    for (const [k, i] of indices.entries()) if (!plan.direct[i]) owner.release(decoded[k]!);
  }
  return { snapshots, batchPeak };
}

function makeSnapshotSource(
  apng: Apng,
  plan: SnapshotPlan,
  snapshots: readonly Bitmap[],
  batchPeak: number,
  decodeMs: number,
  owner: BitmapOwner,
): ClipFrameSource {
  const delays = apng.frames.map((f) => f.delayMs);
  const heldBytes = snapshots.length * bitmapBytes(plan.size.width, plan.size.height);
  let shown = -1;
  return {
    kind: 'snapshots', width: plan.size.width, height: plan.size.height, frameCount: snapshots.length,
    durationMs: safeNonNeg(apng.durationMs), decodeMs,
    plays: Math.floor(safeNonNeg(apng.plays)), heldBytes,
    resizedAtDecode: plan.direct.filter(Boolean).length,
    decodePeakBytes: bitmapBytes(plan.canvas.width, plan.canvas.height) + batchPeak + heldBytes,
    get shown() { return shown; },
    frameAt: (elapsedMs, loop) => {
      if (owner.closed) return null;
      shown = frameIndexAt(delays, elapsedMs, loop);
      return snapshots[shown] ?? null;
    },
    close: () => owner.close(),
  };
}

/**
 * Every frame composed once at decode and kept as a
 * bitmap at `frameScale` of the canvas; the frame PNGs are decoded a batch at
 * a time and closed once composed, so only the snapshots stay. A frame `resizeAtDecode` names is decoded straight to its snapshot
 * when the page can resize at decode; with `composeAtScale` (the
 * default) every frame is decoded at the scale and composed on a canvas that
 * size.
 */
async function snapshotSource(bytes: Uint8Array, env: ClipDecodeEnv, started: number): Promise<ClipFrameSource | null> {
  const prep = prepareSnapshots(bytes, env);
  if (!prep) return null;
  const now = env.now ?? safeMonoNowMs;
  const owner = new BitmapOwner(env.signal);
  try {
    const { snapshots, batchPeak } = await decodeSnapshotBatches(
      prep.apng, prep.plan, prep.decode, prep.snap, prep.resized, owner, env.signal,
    );
    return makeSnapshotSource(prep.apng, prep.plan, snapshots, batchPeak, elapsedSince(now, started), owner);
  } catch (error) {
    owner.close();
    throw error;
  }
}

function finalizeDecoded(source: ClipFrameSource | null, signal?: AbortSignal): ClipFrameSource | null {
  if (!signal?.aborted) return source;
  safeClose(source);
  return null;
}

/**
 * A clip's bytes as a frame source: ImageDecoder where the page has one that
 * takes an APNG, else the scaled snapshots where the page can resize a
 * bitmap, else the atlas compositor; null when none can run (the pass then
 * reads the `<img>`, its first frame). `given` overrides the page's own
 * environment field by field (`{snapshot: null}` keeps the full-size atlas).
 */
export async function decodeClipFrames(bytes: Uint8Array, given: ClipDecodeEnv = {}): Promise<ClipFrameSource | null> {
  if (given.signal?.aborted) return null;
  const env: ClipDecodeEnv = { ...pageDecodeEnv(), ...given };
  const started = (env.now ?? safeMonoNowMs)();
  const viaDecoder = finalizeDecoded(await imageDecoderSource(bytes, env, started).catch(() => {
    // REASON: ImageDecoder failure falls through to snapshot and atlas decoders
    return null;
  }), env.signal);
  if (env.signal?.aborted || viaDecoder) return viaDecoder;
  const viaSnapshots = finalizeDecoded(await snapshotSource(bytes, env, started).catch((error: unknown) => {
    if (!env.signal?.aborted && error instanceof ApngError) throw error;
    return null;
  }), env.signal);
  if (env.signal?.aborted || viaSnapshots) return viaSnapshots;
  try {
    return finalizeDecoded(await atlasSource(bytes, env, started), env.signal);
  } catch (error) {
    if (env.signal?.aborted) return null;
    throw error;
  }
}

/**
 * A bounded cache of loads by key: the `limit` most recently used values stay,
 * the rest are dropped (and `evict` is called on their resolved value). Keys in
 * `pinned` are never dropped. A failed load (null) is not kept.
 *
 * with a `weigh` and a `budget`, the loose values
 * also stay under `budget` (their weights summed once loaded); the newest key
 * is never dropped for weight, so one value over the budget still loads.
 */
type LoadEntry<V> = {
  promise: Promise<V | null>;
  controller: AbortController;
  pending: boolean;
  requesters: number;
  /** An unsignalled caller still wants the load even if every scoped caller retires. */
  unscoped: boolean;
};

export class LruLoads<V> {
  private readonly entries = new Map<string, LoadEntry<V>>();
  private readonly weights = new Map<string, number>();

  private readonly safeLimit: number;
  private readonly safeBudget: number;

  constructor(
    limit: number,
    private readonly load: (key: string, signal: AbortSignal) => Promise<V | null>,
    private readonly evict: (value: V) => void = () => undefined,
    private readonly pinned: (key: string) => boolean = () => false,
    private readonly weigh: ((value: V) => number) | null = null,
    budget = Number.POSITIVE_INFINITY,
  ) {
    this.safeLimit = Number.isNaN(limit) ? 0 : Math.max(0, Number.isFinite(limit) ? Math.floor(limit) : limit);
    this.safeBudget = Number.isNaN(budget) ? 0 : Math.max(0, budget);
  }

  /**
   * Each signal owns one pending request, not the shared load. The last scoped
   * requester cancels unfinished work (even if its URL is pinned); settled values
   * keep the usual LRU/budget lifetime. Unsignalled callers retain their old,
   * non-cancelling behavior. Cancellation resolves null, never a cached failure.
   */
  get(key: string, signal?: AbortSignal): Promise<V | null> {
    if (signal?.aborted) return Promise.resolve(null);
    const entry = this.touchOrStart(key);
    if (!signal) {
      entry.unscoped = true;
      this.trim();
      return entry.promise;
    }
    const requested = this.attachRequester(key, entry, signal);
    this.trim();
    return requested;
  }

  private touchOrStart(key: string): LoadEntry<V> {
    const existing = this.entries.get(key);
    if (existing) {
      this.entries.delete(key);
      this.entries.set(key, existing);
      return existing;
    }
    return this.startEntry(key);
  }

  private startEntry(key: string): LoadEntry<V> {
    const controller = new AbortController();
    const made: LoadEntry<V> = { controller, pending: true, requesters: 0, unscoped: false, promise: Promise.resolve(null) };
    let loading: Promise<V | null>;
    try {
      loading = this.load(key, controller.signal);
    } catch {
      // REASON: synchronous loader failures use the same retryable null result as a rejected load; failures are not cached.
      loading = Promise.resolve(null);
    }
    made.promise = loading.catch(() => {
      // REASON: the shared cache represents unavailable/retired assets as null so readers can fall back and future requests retry.
      return null;
    }).then((value) => this.onLoadSettled(key, made, value));
    this.entries.set(key, made);
    return made;
  }

  private onLoadSettled(key: string, made: LoadEntry<V>, value: V | null): V | null {
    made.pending = false;
    if (this.entries.get(key) !== made) {
      // A cancelled generation must not replace a retry or leak late frames.
      if (value !== null) this.safeEvict(value);
      return made.controller.signal.aborted ? null : value;
    }
    if (value === null) this.entries.delete(key);
    else if (this.weigh) this.weights.set(key, this.safeWeight(value));
    this.trim();
    return value;
  }

  private attachRequester(key: string, current: LoadEntry<V>, signal: AbortSignal): Promise<V | null> {
    current.requesters += 1;
    return new Promise<V | null>((resolve) => {
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        signal.removeEventListener('abort', abort);
        current.requesters -= 1;
        this.cancelIfOrphaned(key, current);
      };
      const abort = () => { release(); resolve(null); };
      signal.addEventListener('abort', abort, { once: true });
      void current.promise.then((value) => { release(); resolve(signal.aborted ? null : value); });
      // A loader may synchronously retire its requester while starting up.
      if (signal.aborted) abort();
    });
  }

  private cancelIfOrphaned(key: string, current: LoadEntry<V>): void {
    if (!current.pending || current.unscoped || current.requesters !== 0) return;
    // Detach before aborting: an immediate retry gets its own generation.
    if (this.entries.get(key) === current) {
      this.entries.delete(key);
      this.weights.delete(key);
    }
    current.controller.abort();
  }

  private safeWeight(value: V): number {
    if (!this.weigh) return 0;
    try {
      const w = this.weigh(value);
      return Number.isFinite(w) && w > 0 ? w : 0;
    } catch {
      // REASON: failing weight callback falls back to zero so cache settlement never rejects.
      return 0;
    }
  }

  private safeEvict(value: V): void {
    try {
      this.evict(value);
    } catch {
      // REASON: failing evict callback must not break cache clearing or leave unhandled rejections.
    }
  }

  /** True when the key is held (loaded or loading). */
  has(key: string): boolean {
    return this.entries.has(key);
  }

  keys(): string[] {
    return [...this.entries.keys()];
  }

  /** The summed weight of the loose (unpinned) values loaded so far. */
  weight(): number {
    let total = 0;
    for (const key of this.entries.keys()) if (!this.pinned(key)) total += this.weights.get(key) ?? 0;
    return total;
  }

  clear(): void {
    // a Map tolerates deleting the entry its iterator is on
    for (const key of this.entries.keys()) this.drop(key);
  }

  /** Drop pinned-turned-loose values over the bounds now (a renderer calls it when it unpins a key). */
  settle(): void {
    this.trim();
  }

  private trim(): void {
    // Scoped in-flight requests are temporary pins: cache pressure must not
    // dispose a peer's result while it is still waiting for that result.
    const loose = [...this.entries.keys()].filter((k) => {
      const entry = this.entries.get(k)!;
      return !this.pinned(k) && !(entry.pending && entry.requesters > 0);
    });
    for (const key of loose.slice(0, Math.max(0, loose.length - this.safeLimit))) this.drop(key);
    const newest = [...this.entries.keys()].at(-1);
    for (const key of loose) {
      if (this.weight() <= this.safeBudget) break;
      if (key !== newest && this.entries.has(key)) this.drop(key);
    }
  }

  private drop(key: string): void {
    const entry = this.entries.get(key);
    this.entries.delete(key);
    this.weights.delete(key);
    if (!entry) return;
    if (entry.pending) {
      // Unsignalled loads retain legacy non-cancelling eviction behavior; the
      // completion handler disposes their late value exactly once.
      if (!entry.unscoped) entry.controller.abort();
    } else {
      void entry.promise.then((value) => { if (value !== null) this.safeEvict(value); });
    }
  }
}
