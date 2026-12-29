import { heldRequest } from './avatarRequest';
import { useEffect, useReducer, useRef, useState, type CSSProperties, type MutableRefObject, type ReactNode } from 'react';
import { initialRigClock, likelyOneShot, rigRoamDueAt, rigTravelAt, type RigClock, type RigRoam, type RigState } from '@voidfab/vulpine-voice-client/presentation';
import type { KeyedSource } from '../effects/AsciiPass';
import { CLIP_COMPOSE_AT_SCALE, CLIP_FRAME_SCALE, decodeClipFrames, LruLoads, type ClipFrameSource } from './clipFrames';
import { clipFor, clipRigOptions, resolveClipState, type ClipEntry, type ClipSet } from './manifest';
import { clipFiles, clipUrl, rigInputFor, type ClipFiles, type RigDraw, type RigReadingInput, type VigilRig } from './rig';
import { isPlainObject, ownProp } from './webpSidecar';
import { safeMonoNowMs } from '../safeClock';

/**
 * The clip rig on screen — one `<img>` per rig state (the
 * browser plays the APNG itself, no main-thread frame loop against Client
 * Core's playback scheduling).
 *
 * - A clip restarts when the reducer's `startedAt` moves: each play gets a
 *   fresh object URL over the clip's fetched bytes, because two `<img>`s of
 *   the same URL share one animation timeline and would not restart.
 * - A one-shot ends on a timer from the manifest's length (an `<img>` fires no
 *   end event); the long-idle doze and the roam have timers too, so a quiet
 *   page still changes state.
 * - Reduced motion draws one still: the idle clip's first frame, decoded once
 *   onto a canvas.
 *
 * The clips load lazily, per state, on first draw
 * (no preload of the whole rig). While the ASCII pass runs, the
 * drawn clip is decoded into frames (clipFrames.ts) and the pass reads the
 * frame for now through `frames`, so the fox animates under the pass.
 *
 * For a rig with large clips:
 * - the clip bytes stay under a byte budget (`CLIP_BLOB_BUDGET`,
 *   at most `CLIP_BLOBS_KEPT` clips) instead of a count of three, so v4's
 *   19.7 MB thinking clip does not push idle out; the drawn clip is pinned.
 *   While the page is idle the next likely one-shot (rigState's
 *   `likelyOneShot`: attention after work, notification while idle) is
 *   fetched, and decoded too while the pass runs, so its first play does not
 *   spend its decode showing a still under the pass; an idle rig also warms
 *   thinking, the slowest decode (192 frames, 0.6-1.6 s in WebKit as
 *   snapshots, measured by `just apps::vigil-effects-bench`).
 * - roam is the travel pose: while the reducer's travel runs, the stage (the
 *   clip and the pass over it) moves across the portrait on a CSS transition
 *   (no frame loop), and the clip is mirrored while it travels left (v4's
 *   roam faces right; the pass mirrors its sampling, so its glyphs stay
 *   upright).
 *
 * 
 * - each clip has two files (rig.ts `clipFiles`): the picture the `<img>`,
 *   its blob, the reduced-motion still and the prefetch use (the folder's
 *   q80 WebP copy when its sidecar lists one: thinking 19.7 MB as APNG,
 *   about 3 MB as WebP), and the APNG the pass decodes into frames. A picture that does not answer
 *   falls back to the APNG.
 * - the decoded cache's key carries the decode mode (composed at the cell's
 *   scale, the default, or full size), so turning Look → Effect → Decode at
 *   the cell's scale off decodes again instead of reusing the other mode's
 *   frames.
 */
type ClipRig = Extract<VigilRig, { kind: 'clip' }>;

/** Clips whose bytes stay in memory at most (the rest are fetched again on their next play). */
const CLIP_BLOBS_KEPT = 6;
/** The loose clips' bytes stay under this (24 MiB: v4's thinking + idle + the one-shots). */
const CLIP_BLOB_BUDGET = 24 * 1024 * 1024;
/** Clips that stay decoded for the effects pass besides the drawn one (the one before, or the prefetched next). */
const CLIP_FRAMES_KEPT = 2;
/** A stage travel unit is this share of the portrait's width (a full crossing is two units). */
export const ROAM_SPAN_PERCENT = 22;
/** Without requestIdleCallback (WebKit), the prefetch waits this long after a draw. */
const PREFETCH_DELAY_MS = 1_500;
const MAX_TIMEOUT_MS = 2_147_483_647;
const MAX_CANVAS_SIDE = 4_096;

function normalizeFrameScale(scale: number): number {
  return Number.isFinite(scale) && scale > 0 && scale <= 1 ? scale : CLIP_FRAME_SCALE;
}

function safeCanvasSide(value: unknown, fallback = 320): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.min(MAX_CANVAS_SIDE, Math.max(1, Math.round(value)))
    : fallback;
}

function positiveFiniteTime(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

export function clampRigDelayMs(deadline: number, nowMs: number): number | null {
  if (!Number.isFinite(deadline) || deadline <= 0) return null;
  const remaining = Number.isFinite(nowMs) ? Math.max(0, deadline - nowMs) : 0;
  return Math.min(MAX_TIMEOUT_MS, remaining + 5);
}

function safeCreateObjectUrl(blob: Blob | null): string | null {
  if (!blob || typeof URL.createObjectURL !== 'function') return null;
  try {
    return URL.createObjectURL(blob);
  } catch {
    // REASON: failed object URL creation falls back to direct clip URL
    return null;
  }
}

function safeRevokeObjectUrl(url: string | null): void {
  if (!url || typeof URL.revokeObjectURL !== 'function') return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    // REASON: best-effort URL revocation must not abort unmount cleanup
  }
}

/** The clips on screen now, by URL (several portraits may draw the same clip); a drawn clip is never evicted. */
const drawn = new Map<string, number>();
function holdDrawn(url: string): () => void {
  drawn.set(url, (drawn.get(url) ?? 0) + 1);
  return () => {
    const left = (drawn.get(url) ?? 1) - 1;
    if (left > 0) drawn.set(url, left);
    else drawn.delete(url);
    blobs.settle();
    decoded.settle();
  };
}
const isDrawn = (url: string) => drawn.has(url);

const blobs = new LruLoads<Blob>(CLIP_BLOBS_KEPT, async (url, signal) => {
  const response = await fetch(url, { signal });
  if (signal.aborted || !response.ok) return null;
  const blob = await response.blob();
  return signal.aborted ? null : blob;
}, undefined, isDrawn, (blob) => blob.size, CLIP_BLOB_BUDGET);

/** The clip's bytes, fetched on first use and kept while recently used; null when the fetch fails (the plain URL is drawn then). */
function clipBlob(url: string, signal?: AbortSignal): Promise<Blob | null> {
  if (!url) return Promise.resolve(null);
  return blobs.get(url, signal);
}

/** The picture's bytes (the WebP copy, when the rig has one), else the APNG's when the copy does not answer. */
export async function pictureBlob(files: ClipFiles, load: (url: string, signal?: AbortSignal) => Promise<Blob | null> = clipBlob, signal?: AbortSignal): Promise<{ url: string; blob: Blob | null }> {
  const primary = files.picture || files.decode;
  if (!primary || signal?.aborted) return { url: primary, blob: null };
  const blob = await load(primary, signal);
  // Cancellation is not a missing WebP: a retired view must not fetch its APNG.
  const canFallback = !blob && !signal?.aborted && Boolean(files.decode) && primary !== files.decode;
  if (!canFallback) return { url: primary, blob };
  return { url: files.decode, blob: await load(files.decode, signal) };
}

/**
 * The decoded cache's key: the snapshots' scale and the clip (a clip drawn at two scales decodes
 * twice). And the decode mode, `cell` (composed at the scale, the default) or `full` (composed full
 * size, then scaled), so a mode switch never reuses the other mode's frames.
 */
export function framesKey(url: string, scale: number, composeAtScale: boolean = CLIP_COMPOSE_AT_SCALE): string {
  return `${normalizeFrameScale(scale)}:${composeAtScale ? 'cell' : 'full'}@${url}`;
}
/** The clip, the scale and the decode mode a decoded cache key names. */
export function framesKeyParts(key: string): { url: string; scale: number; composeAtScale: boolean } {
  const at = key.indexOf('@');
  if (at < 0) return { url: '', scale: CLIP_FRAME_SCALE, composeAtScale: true };
  const [scale = '', mode = 'cell'] = key.slice(0, at).split(':');
  return { url: key.slice(at + 1), scale: normalizeFrameScale(Number(scale)), composeAtScale: mode !== 'full' };
}

const decoded = new LruLoads<ClipFrameSource>(
  CLIP_FRAMES_KEPT,
  async (key, signal) => {
    const { url, scale, composeAtScale } = framesKeyParts(key);
    const blob = await clipBlob(url, signal);
    if (signal.aborted || !blob) return null;
    // Blob.arrayBuffer has no abort API. Fence both sides, especially the
    // continuation into parse/bitmap decode after the final requester retires.
    const bytes = await blob.arrayBuffer();
    return signal.aborted ? null : decodeClipFrames(new Uint8Array(bytes), { frameScale: scale, composeAtScale, signal });
  },
  (source) => source.close(),
  (key) => isDrawn(framesKeyParts(key).url),
);

/** Settled decoders stay cached, but only live frame readers may keep on-demand work running. */
const frameReaders = new Map<ClipFrameSource, number>();
function holdFrameReader(source: ClipFrameSource): () => void {
  frameReaders.set(source, (frameReaders.get(source) ?? 0) + 1);
  return () => {
    const left = (frameReaders.get(source) ?? 1) - 1;
    if (left > 0) frameReaders.set(source, left);
    else {
      frameReaders.delete(source);
      source.pause?.();
    }
  };
}

/** The frame reader the effects pass calls each animation frame: the frame for now with its index as the upload key; null while there is none. */
export type ClipFrameReader = () => KeyedSource | null;

/** The reader over a decoded clip: `startedAt` on performance.now()'s clock; an APNG that loops forever (plays 0) loops as its `<img>` does. */
export function clipFrameReader(source: ClipFrameSource, startedAt: number, loop: boolean, now: () => number = safeMonoNowMs): ClipFrameReader {
  const loops = loop || source.plays === 0;
  return () => {
    const rawElapsed = now() - startedAt;
    const elapsed = Number.isFinite(rawElapsed) && rawElapsed > 0 ? rawElapsed : 0;
    const image = source.frameAt(elapsed, loops);
    return image ? { image, key: source.shown } : null;
  };
}

/**
 * While `active`, the drawn clip decoded into frames, and `target` set to read
 * the frame for now (`startedAt` is the play's start on performance.now()'s
 * clock); null until the frames are ready, so the pass reads the `<img>`.
 */
function useClipFrames(target: MutableRefObject<ClipFrameReader | null> | undefined, url: string | null, active: boolean, startedAt: number, loop: boolean, scale: number, composeAtScale: boolean): DecodedClip | null {
  const [ready, setReady] = useState<DecodedClip | null>(null);
  useEffect(() => {
    if (!target) return;
    target.current = null;
    if (!url || !active) return;
    const request = new AbortController();
    let release: (() => void) | undefined;
    void decoded.get(framesKey(url, scale, composeAtScale), request.signal).then((source) => {
      if (request.signal.aborted || !source) return;
      release = holdFrameReader(source);
      const read = clipFrameReader(source, startedAt, loop);
      target.current = () => request.signal.aborted ? null : read();
      setReady({ url, kind: source.kind, decodeMs: source.decodeMs, heldBytes: source.heldBytes, scale });
    }).catch(() => {
      // REASON: failed frame decode leaves the pass on the playing <img> without unhandled rejection
    });
    return () => {
      request.abort();
      target.current = null;
      release?.();
    };
  }, [target, url, active, startedAt, loop, scale, composeAtScale]);
  return ready && ready.url === url && active ? ready : null;
}

/** The decoder that made the drawn clip's frames, and how long it took. The bytes they hold and the scale they are kept at. */
type DecodedClip = { url: string; kind: ClipFrameSource['kind']; decodeMs: number; heldBytes?: number; scale?: number };

function finiteDecodeMs(value: number): number | null {
  return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

function finiteHeldBytes(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function finiteClipScale(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1 ? value : null;
}

function decodedFrameMetrics(frames: Pick<DecodedClip, 'decodeMs' | 'heldBytes' | 'scale'>): {
  decodeMs: number | null;
  heldBytes: number | null;
  scale: number | null;
} {
  return {
    decodeMs: finiteDecodeMs(frames.decodeMs),
    heldBytes: finiteHeldBytes(frames.heldBytes),
    scale: finiteClipScale(frames.scale),
  };
}

/**
 * How the clip is drawn now, for the Admin's rig row:
 * reduced motion's still; the frame decoder once the pass's frames are ready
 * (with its decode time); else the playing `<img>` (under the pass, that is
 * the still the Admin explains). Pure.
 */
export function clipDraw(state: string, reducedMotion: boolean, frames: Pick<DecodedClip, 'kind' | 'decodeMs' | 'heldBytes' | 'scale'> | null, underPass = false): RigDraw {
  if (reducedMotion) return { state, decode: 'still', decodeMs: null };
  // With the effects pass on and its frames not ready, the `<img>` shows under the pass.
  if (!frames) return { state, decode: underPass ? 'img_under_pass' : 'img', decodeMs: null };
  const { decodeMs, heldBytes, scale } = decodedFrameMetrics(frames);
  // The decoded memory, only while decoded frames are drawn (an on-demand decoder holds none).
  return heldBytes === null
    ? { state, decode: frames.kind, decodeMs }
    : { state, decode: frames.kind, decodeMs, heldBytes, scale };
}

/** Tell `onDraw` what is drawn, once per change. */
function useDrawReport(draw: RigDraw, onDraw: ((draw: RigDraw) => void) | undefined): void {
  const { state, decode, decodeMs, heldBytes = null, scale = null } = draw;
  useEffect(() => {
    onDraw?.(heldBytes === null ? { state, decode, decodeMs } : { state, decode, decodeMs, heldBytes, scale });
  }, [onDraw, state, decode, decodeMs, heldBytes, scale]);
}

/** The drawn clip's URL is pinned in both caches while it is on screen. Its picture's and its APNG's. */
function useDrawnClip(files: ClipFiles | null): void {
  const picture = files?.picture ?? null;
  const decode = files?.decode ?? null;
  useEffect(() => {
    if (!decode) return undefined;
    const releases = [...new Set([picture || decode, decode])].map(holdDrawn);
    return () => releases.forEach((release) => release());
  }, [picture, decode]);
}

function ownClipEntry(states: unknown, name: string): ClipEntry | null {
  const entry = ownProp(states, name);
  if (!isPlainObject(entry)) return null;
  const file = ownProp(entry, 'file');
  const loop = ownProp(entry, 'loop');
  if (typeof file !== 'string' || typeof loop !== 'boolean') return null;
  const duration = ownProp(entry, 'durationMs');
  return typeof duration === 'number' ? { file, loop, durationMs: duration } : { file, loop };
}

/** The clips likely to play next from `state` on this set: the likely one-shot, and thinking from an idle or roaming rig. */
function prefetchClips(set: ClipSet | undefined, state: RigState): ClipEntry[] {
  const states = ownProp(set, 'states');
  if (!isPlainObject(states)) return [];
  const clips: ClipEntry[] = [];
  const shot = likelyOneShot(state);
  const oneShot = shot ? ownClipEntry(states, shot) : null;
  if (oneShot && !oneShot.loop) clips.push(oneShot);
  const thinking = state === 'idle' || state === 'roam' ? ownClipEntry(states, 'thinking') : null;
  if (thinking) clips.push(thinking);
  return clips;
}

/** The likely next clips' URLs (their APNGs). */
export function prefetchUrls(set: ClipSet | undefined, baseUrl: string, state: RigState): string[] {
  return prefetchClips(set, state).map((clip) => clipUrl(baseUrl, clip.file)).filter(Boolean);
}

type IdleScope = { requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };

/** Runs `task` when the page is idle (requestIdleCallback where the page has it, else after a delay); returns the cancel. */
function whenIdle(task: () => void): () => void {
  // SAFETY: feature-detect optional requestIdleCallback/cancelIdleCallback on globalThis
  const scope = globalThis as IdleScope;
  if (typeof scope.requestIdleCallback === 'function') {
    const id = scope.requestIdleCallback(task, { timeout: PREFETCH_DELAY_MS * 2 });
    return () => scope.cancelIdleCallback?.(id);
  }
  const id = setTimeout(task, PREFETCH_DELAY_MS);
  return () => clearTimeout(id);
}

function parsePrefetchPairs(key: string): Array<[string, string]> {
  const parsed: unknown = JSON.parse(key);
  if (!Array.isArray(parsed)) return [];
  const pairs: Array<[string, string]> = [];
  for (const item of parsed) {
    if (Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'string') {
      pairs.push([item[0], item[1]]);
    }
  }
  return pairs;
}

async function runPrefetchPairs(
  pairs: readonly [string, string][],
  decode: boolean,
  scale: number,
  composeAtScale: boolean,
  signal: AbortSignal,
): Promise<void> {
  try {
    for (const [picture, apng] of pairs) {
      if (signal.aborted) return;
      await pictureBlob({ picture, decode: apng }, clipBlob, signal);
      if (!signal.aborted && decode && apng) await decoded.get(framesKey(apng, scale, composeAtScale), signal);
    }
  } catch {
    // REASON: speculative prefetch failures do not affect live clip playback
  }
}

/**
 * The next likely clips fetched (and decoded while the pass runs) during idle time, one after
 * another. The picture is fetched for the `<img>`; the APNG only when the pass will decode it.
 */
function usePrefetch(next: ClipFiles[], decode: boolean, scale: number, composeAtScale: boolean): void {
  const valid = next.filter((files) => files.picture !== '' || files.decode !== '');
  const key = valid.length ? JSON.stringify(valid.map((files) => [files.picture, files.decode])) : '';
  useEffect(() => {
    if (!key) return;
    const request = new AbortController();
    const pairs = parsePrefetchPairs(key);
    const cancel = whenIdle(() => {
      void runPrefetchPairs(pairs, decode, scale, composeAtScale, request.signal);
    });
    return () => {
      request.abort();
      cancel();
    };
  }, [key, decode, scale, composeAtScale]);
}

type PlaySourceEntry = { picture: string; decode: string; play: number; src: string; signal: AbortSignal };

function activePlaySrc(
  source: PlaySourceEntry | null,
  picture: string | null,
  decode: string | null,
  play: number,
): string | null {
  if (!source || source.signal.aborted) return null;
  const sameFiles = source.picture === picture && source.decode === decode;
  return sameFiles && source.play === play ? source.src : null;
}

/** A fresh source per play of the clip's picture (restarted when `play` changes); null until the bytes are in. */
function usePlaySource(files: ClipFiles | null, play: number): string | null {
  const [source, setSource] = useState<PlaySourceEntry | null>(null);
  const picture = files?.picture ?? null;
  const decode = files?.decode ?? null;
  useEffect(() => {
    if (!picture && !decode) return;
    const request = new AbortController();
    let made: string | null = null;
    const targetPicture = picture ?? '';
    const targetDecode = decode ?? '';
    void pictureBlob({ picture: targetPicture, decode: targetDecode }, clipBlob, request.signal).then(({ url, blob }) => {
      if (request.signal.aborted) return;
      made = safeCreateObjectUrl(blob);
      setSource({ picture: targetPicture, decode: targetDecode, play, src: made ?? url, signal: request.signal });
    }).catch(() => {
      // REASON: failed clip picture fetch leaves play source unset without unhandled rejection
    });
    return () => {
      request.abort();
      safeRevokeObjectUrl(made);
    };
  }, [picture, decode, play]);
  return activePlaySrc(source, picture, decode, play);
}

function closeStillFrame(frame: ImageBitmap): void {
  try {
    frame.close();
  } catch {
    // REASON: best-effort ImageBitmap close must not break still cleanup
  }
}

/** The idle clip's first frame on a canvas: the still reduced motion draws (from its picture). */
function ClipStill({ files, width, height }: { files: ClipFiles; width: number; height: number }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const { picture, decode } = files;
  const safeW = safeCanvasSide(width);
  const safeH = safeCanvasSide(height);
  useEffect(() => {
    if (!picture && !decode) return;
    const request = new AbortController();
    void pictureBlob({ picture, decode }, clipBlob, request.signal).then(async ({ blob }) => {
      const ctx = ref.current?.getContext('2d');
      if (request.signal.aborted || !blob || !ctx || typeof createImageBitmap !== 'function') return;
      const frame = await createImageBitmap(blob).catch(() => {
        // REASON: undecodable still image leaves canvas blank without crashing render
        return null;
      });
      if (!frame) return;
      try {
        if (request.signal.aborted) return;
        ctx.clearRect(0, 0, safeW, safeH);
        ctx.drawImage(frame, 0, 0, safeW, safeH);
      } finally { closeStillFrame(frame); }
    }).catch(() => {
      // REASON: failed still fetch leaves canvas blank without unhandled rejection
    });
    return () => request.abort();
  }, [picture, decode, safeW, safeH]);
  return <canvas ref={ref} className="portraitArt rigClip rigClipStill" width={safeW} height={safeH} aria-hidden="true" />;
}

/** The next moment the rig changes on its own (a one-shot or a travel ends, the doze or a roam begins); 0 when none. */
export function nextRigDeadline(clock: RigClock, sleepAfterMs: number, roam?: RigRoam): number {
  if (clock.oneShot) return positiveFiniteTime(clock.oneShotUntil);
  if (clock.travel) return positiveFiniteTime(clock.travel.until);
  if ((clock.state !== 'idle' && clock.state !== 'roam') || clock.dozing) return 0;
  const doze = Number.isFinite(sleepAfterMs) && sleepAfterMs > 0 && Number.isFinite(clock.lastChangeAt)
    ? positiveFiniteTime(clock.lastChangeAt + sleepAfterMs)
    : 0;
  const roamAt = positiveFiniteTime(rigRoamDueAt(clock, { roam }));
  const due = [doze, roamAt].filter((t) => t > 0);
  return due.length ? Math.min(...due) : 0;
}

/**
 * The stage's place for the travel pose: the art moved along the
 * stage axis (a unit is `ROAM_SPAN_PERCENT` of the portrait's width) on a
 * linear CSS transition toward the travel's end, and mirrored while it travels
 * left. Undefined at the center with no travel. Pure.
 */
export function travelStyle(clock: RigClock, nowMs: number): { stage?: CSSProperties; mirror: boolean } {
  const travel = clock.travel;
  if (travel) {
    const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
    const at = rigTravelAt(clock, safeNow);
    const to = Number.isFinite(travel.to) ? travel.to : 0;
    const rawDuration = travel.until - travel.startedAt;
    const duration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 0;
    return {
      stage: { translate: `${to * ROAM_SPAN_PERCENT}% 0`, transition: `translate ${duration}ms linear` },
      mirror: at.facing < 0,
    };
  }
  const x = typeof clock.x === 'number' && Number.isFinite(clock.x) ? clock.x : 0;
  return { stage: x ? { translate: `${x * ROAM_SPAN_PERCENT}% 0` } : undefined, mirror: false };
}

function clipPrefetchFiles(rig: ClipRig, state: RigState, skip: boolean): ClipFiles[] {
  if (skip) return [];
  return prefetchClips(rig.manifest.clips, state).map((next) => clipFiles(rig, next.file));
}

function clipTravelView(clock: RigClock, now: number, skip: boolean) {
  const travel = skip ? { stage: undefined, mirror: false } : travelStyle(clock, now);
  const travelDir = clock.travel ? (travel.mirror ? 'left' : 'right') : undefined;
  return { travel, travelDir };
}

function deriveClipMeta(drawn: ReturnType<typeof useClipPlan>) {
  return {
    decodeUrl: drawn.files?.decode ?? null,
    loop: drawn.clip?.loop ?? true,
    loopAttr: drawn.clip ? String(drawn.clip.loop) : undefined,
    stateName: drawn.held ? drawn.held.name : drawn.plan.state,
  };
}

function deriveClipView(rig: ClipRig, drawn: ReturnType<typeof useClipPlan>, reducedMotion: boolean, decodeFrames: boolean, now: number) {
  const skipIdleExtras = reducedMotion || Boolean(drawn.held);
  const meta = deriveClipMeta(drawn);
  const { travel, travelDir } = clipTravelView(drawn.plan.clock, now, skipIdleExtras);
  return {
    ...meta,
    activeFiles: reducedMotion ? null : drawn.files,
    decode: decodeFrames && !reducedMotion,
    prefetchList: clipPrefetchFiles(rig, drawn.plan.state, skipIdleExtras),
    travel,
    travelDir,
  };
}

export function ClipPortrait({ rig, reading, reducedMotion, style, frames, decodeFrames = false, frameScale = CLIP_FRAME_SCALE, composeAtScale = CLIP_COMPOSE_AT_SCALE, overlay, onDraw }: {
  rig: ClipRig;
  reading: RigReadingInput;
  reducedMotion: boolean;
  /** Idle life's glance and breath (and the speaking bob), the same whole-pixel offset the portrait kind draws. */
  style?: CSSProperties;
  /** Where the effects pass reads the clip's frame for now (set while `decodeFrames`). */
  frames?: MutableRefObject<ClipFrameReader | null>;
  /** Decode the drawn clip into frames for the effects pass (only while the pass runs). */
  decodeFrames?: boolean;
  /** The scale the decoded frames are kept at (clipFrameScale: the pass's cell and the portrait's size). */
  frameScale?: number;
  /** Compose the decoded frames at that scale (the default) or full size, then scale. */
  composeAtScale?: boolean;
  /** What travels with the clip (the effects pass), told whether the stage is mirrored. */
  overlay?: (mirror: boolean) => ReactNode;
  /** Told the drawn state, its decode path and decode time when one changes (the Admin's rig row). */
  onDraw?: (draw: RigDraw) => void;
}) {
  const now = safeMonoNowMs();
  const drawn = useClipPlan(rig, reading, now);
  const view = deriveClipView(rig, drawn, reducedMotion, decodeFrames, now);
  const src = usePlaySource(view.activeFiles, drawn.playAt);
  useDrawnClip(view.activeFiles);
  const ready = useClipFrames(frames, view.decodeUrl, view.decode, drawn.playAt, view.loop, frameScale, composeAtScale);
  useDrawReport(clipDraw(view.stateName, reducedMotion, ready, view.decode), onDraw);
  usePrefetch(view.prefetchList, view.decode, frameScale, composeAtScale);
  return <span className="rigStage" style={view.travel.stage} data-rig-travel={view.travelDir}>
    <span className="rigClipBox" style={style} data-rig="clip" data-rig-state={view.stateName} data-rig-loop={view.loopAttr}>
      <ClipArt rig={rig} src={src} still={reducedMotion} mirror={view.travel.mirror} />
    </span>
    {overlay?.(view.travel.mirror)}
  </span>;
}

/** The clip on screen: the playing `<img>` (mirrored while the stage travels left), or under reduced motion the idle still. */
function ClipArt({ rig, src, still, mirror }: { rig: ClipRig; src: string | null; still: boolean; mirror: boolean }) {
  if (still) {
    const idle = rig.manifest.clips ? clipFor(rig.manifest.clips, 'idle') : null;
    const canvas = rig.manifest.canvas ?? { w: 320, h: 320 };
    return idle ? <ClipStill files={clipFiles(rig, idle.file)} width={canvas.w} height={canvas.h} /> : null;
  }
  return src ? <img className="portraitArt rigClip" src={src} alt="" draggable={false} style={mirror ? { scale: '-1 1' } : undefined} /> : null;
}

function resolvePlayAt(held: boolean, avatarAt: unknown, fallbackAt: number): number {
  return held && typeof avatarAt === 'number' && Number.isFinite(avatarAt) ? avatarAt : fallbackAt;
}

function resolveClipDeadline(
  set: ClipSet | undefined,
  held: ReturnType<typeof heldRequest>,
  clock: RigClock,
): number {
  if (held) return held.until;
  const options = set ? clipRigOptions(set) : null;
  return nextRigDeadline(clock, options?.sleepAfterMs ?? 0, options?.roam);
}

/**
 * The clip to draw now: the rig reducer stepped (its clock kept across
 * renders), a routed avatar_action's clip over it while it holds, and a timer that re-renders at the next self-change.
 */
function useClipPlan(rig: ClipRig, reading: RigReadingInput, now: number) {
  const clock = useRef<RigClock>(initialRigClock);
  const [, wake] = useReducer((n: number) => n + 1, 0);
  const plan = resolveClipState(rig.manifest, rigInputFor(reading), clock.current, now);
  clock.current = plan.clock;
  const set = rig.manifest.clips;
  const held = heldRequest(set, reading.avatar, now);
  const deadline = resolveClipDeadline(set, held, plan.clock);
  useEffect(() => {
    const delayMs = clampRigDelayMs(deadline, safeMonoNowMs());
    if (delayMs === null) return;
    const t = window.setTimeout(wake, delayMs);
    return () => window.clearTimeout(t);
  }, [deadline]);
  const clip: ClipEntry | null = held ? held.clip : plan.clip;
  const files = clip ? clipFiles(rig, clip.file) : null;
  const playAt = resolvePlayAt(Boolean(held), reading.avatar?.at, plan.startedAt);
  return { plan, held, clip, files, playAt };
}
