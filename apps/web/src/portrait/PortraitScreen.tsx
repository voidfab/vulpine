import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MutableRefObject, type ReactNode } from 'react';
import { stripUnsafeEscapesAndInvisibles } from '@voidfab/vulpine-voice-client';
import { initialIdleLife, rigSpeakingBob, seededRng, stepIdleLife, STILL_LIFE, type IdleLife } from '@voidfab/vulpine-voice-client/presentation';
import { AsciiPass, type AsciiPassState, type PassSource } from '../effects/AsciiPass';
import { AtlasPortrait } from './AtlasPortrait';
import { CanvasFoxPortrait } from './CanvasFoxPortrait';
import { ClipPortrait, type ClipFrameReader } from './ClipPortrait';
import { MatrixFace } from './MatrixFacePortrait';
import { CLIP_COMPOSE_AT_SCALE, clipFrameScale } from './clipFrames';
import { DEFAULT_ASCII_UNIFORMS } from '../effects/asciiShader';
import { faceAt, type MouthFade, type MouthHold } from './faceFrames';
import { PORTRAIT_RIG, rigInputFor, rigReport, type RigDraw, type VigilRig, type VigilRigReport } from './rig';
import type { PortraitEffect, PortraitFeed, PortraitReading } from '../frame/types';
import { Live2DPortrait, type Live2DDraw } from '../live2d/Live2DPortrait';
import { safeMonoNowMs } from '../safeClock';

const PORTRAIT_STATES: ReadonlyMap<string, PortraitReading['state']> = new Map([
  ['idle', 'idle'],
  ['listening', 'listening'],
  ['thinking', 'thinking'],
  ['speaking', 'speaking'],
  ['asleep', 'asleep'],
  ['error', 'error'],
  ['tuning', 'tuning'],
]);
const PORTRAIT_TOOLS: ReadonlyMap<string, 'running' | 'success' | 'error'> = new Map([
  ['running', 'running'],
  ['success', 'success'],
  ['error', 'error'],
]);

function finiteOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function finiteNonNeg(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function sanitizeBoxWidth(value: unknown): number {
  return Math.round(finiteNonNeg(value));
}

function sanitizeClassSuffix(value: unknown): string {
  if (typeof value !== 'string') return '';
  return stripUnsafeEscapesAndInvisibles(value, 'strip').trim();
}

function safePortraitState(raw: unknown): PortraitReading['state'] {
  return typeof raw === 'string' ? PORTRAIT_STATES.get(raw) ?? 'idle' : 'idle';
}

function safePortraitTool(raw: unknown): 'running' | 'success' | 'error' | undefined {
  return typeof raw === 'string' ? PORTRAIT_TOOLS.get(raw) : undefined;
}

function screenClassName(extra: unknown): string {
  const suffix = sanitizeClassSuffix(extra);
  return suffix ? `portraitScreen ${suffix}` : 'portraitScreen';
}

function readingMouthOpen(reading: PortraitReading): number {
  return finiteNonNeg(reading.mouth ? reading.mouth.open : reading.level);
}

function drawStaticNoise(canvas: HTMLCanvasElement): void {
  const width = sanitizeBoxWidth(canvas.width);
  const height = sanitizeBoxWidth(canvas.height);
  if (width <= 0 || height <= 0) return;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const image = ctx.createImageData(width, height);
    for (let i = 0; i < image.data.length; i += 4) {
      const v = Math.random() * 255;
      image.data[i] = v;
      image.data[i + 1] = v;
      image.data[i + 2] = v;
      image.data[i + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
  } catch {
    // REASON: headless or lost 2D canvas contexts may reject static noise rendering
  }
}

/** Static between stations and on error: a small noise field redrawn with the tick, one still frame under reduced motion. */
function StaticField({ tick, reducedMotion }: { tick: number; reducedMotion: boolean }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const frame = reducedMotion ? 0 : finiteOrZero(tick);
  useEffect(() => {
    if (ref.current) drawStaticNoise(ref.current);
  }, [frame]);
  return <canvas ref={ref} className="portraitStatic" width={48} height={56} aria-hidden="true" />;
}

/**
 * One portrait's idle life — its blinks, gaze, breath and sway —
 * stepped once per render (the frames re-render with the levels, ~30 Hz).
 * Seeded per side, so the two faces never blink in step.
 */
function usePortraitLife(role: 'support' | 'operator', state: string, level: number, reducedMotion: boolean): IdleLife {
  const rng = useRef(seededRng(role === 'support' ? 11 : 23));
  const life = useRef(initialIdleLife(safeMonoNowMs()));
  if (reducedMotion) return STILL_LIFE;
  const safeLevel = finiteNonNeg(level);
  const support = role === 'support';
  const out = stepIdleLife(life.current, {
    phase: state,
    mood: 'neutral',
    outputLevel: support ? safeLevel : 0,
    inputLevel: support ? 0 : safeLevel,
    reducedMotion,
    playing: support && state === 'speaking',
  }, safeMonoNowMs(), rng.current);
  life.current = out.state;
  return out.life;
}

/**
 * The art's small motion from idle life: a glance and a breath, in whole
 * pixels. The portraits are pixel art; a sub-pixel shift or a rotation
 * resamples the sprite and smears it, so the sway is
 * not drawn and the offsets snap to the pixel grid.
 */
export function portraitLifeStyle(life: IdleLife, liftPx = 0): CSSProperties | undefined {
  const x = Math.round(finiteOrZero(life?.gaze?.x) * 1.5) || 0;
  // A clip rig's speaking bob lifts the art by whole pixels (rigSpeakingBob)
  const y = (Math.round(finiteOrZero(life?.breath) * 0.6 - finiteOrZero(life?.gaze?.y)) - Math.round(finiteOrZero(liftPx))) || 0;
  if (!x && !y) return undefined;
  return { transform: `translate(${x}px, ${y}px)` };
}

/** The art an effects pass reads — the drawn face or clip, never the outgoing fade or the static. */
export function portraitSource(box: HTMLElement | null): TexImageSource | null {
  if (!box || typeof box.querySelector !== 'function') return null;
  const img = box.querySelector<HTMLImageElement>('img.portraitArt:not(.portraitArtFade)');
  if (img) return img;
  return box.querySelector<HTMLCanvasElement>('canvas.portraitArt') ?? null;
}

function attachVideoStream(video: HTMLVideoElement, stream: MediaStream): void {
  if (video.srcObject === stream) return;
  try {
    video.muted = true;
    video.srcObject = stream;
    const played = typeof video.play === 'function' ? video.play() : undefined;
    if (played && typeof played.catch === 'function') {
      void played.catch(() => {
        // REASON: autoplay restriction or rapid unmount can reject video.play
        return undefined;
      });
    }
  } catch {
    // REASON: detached or stubbed video elements may throw when attaching a MediaStream
  }
}

function detachVideoStream(video: HTMLVideoElement | null): void {
  if (!video) return;
  try {
    if (typeof video.pause === 'function') video.pause();
    video.srcObject = null;
  } catch {
    // REASON: best-effort detachment prevents detached video elements from retaining MediaStreams
  }
}

/**
 * A live feed (the operator's camera) as a portrait's picture: a
 * muted, inline `<video>` on the shared stream. Each frame mounts its own
 * element; the stream is attached once per element and never carries audio.
 */
function FeedVideo({ feed, videoRef, className = 'portraitFeed' }: { feed: PortraitFeed; videoRef?: MutableRefObject<HTMLVideoElement | null>; className?: string }) {
  const mounted = useRef<HTMLVideoElement | null>(null);
  const attach = useCallback((video: HTMLVideoElement | null) => {
    const prev = mounted.current;
    if (prev && prev !== video) detachVideoStream(prev);
    mounted.current = video;
    if (videoRef) videoRef.current = video;
    if (video) attachVideoStream(video, feed.stream);
  }, [feed.stream, videoRef]);
  useEffect(() => () => {
    const prev = mounted.current;
    mounted.current = null;
    if (videoRef && videoRef.current === prev) videoRef.current = null;
    detachVideoStream(prev);
  }, [videoRef]);
  return <video ref={attach} className={className} data-mirror={feed.mirror === false ? undefined : 'true'} muted playsInline autoPlay aria-hidden="true" />;
}

function PortraitFaceArt({ src, fade, lifeStyle }: { src: string; fade: MouthFade | null; lifeStyle: CSSProperties | undefined }) {
  return <>
    {src ? <img className="portraitArt" src={src} alt="" style={lifeStyle} /> : <span className="portraitBlank" />}
    {fade && <img key={fade.key} className="portraitArt portraitArtFade" src={fade.src} alt="" aria-hidden="true" style={lifeStyle} />}
  </>;
}

type PortraitPictureProps = {
  reading: PortraitReading;
  rig: VigilRig;
  life: IdleLife;
  mouthOpen: number;
  feedVideo: MutableRefObject<HTMLVideoElement | null>;
  clipFrames: MutableRefObject<ClipFrameReader | null>;
  decodeFrames: boolean;
  /** The scale a clip's decoded frames are kept at. */
  frameScale: number;
  /** Whether they are composed at that scale (the default) or full size, then scaled. */
  composeAtScale: boolean;
  src: string;
  fade: MouthFade | null;
  lifeStyle: CSSProperties | undefined;
  reducedMotion: boolean;
  /** The effects pass, drawn inside a clip rig's stage so it travels (and mirrors) with the fox. */
  overlay?: (mirror: boolean) => ReactNode;
  /** A clip rig's drawn state, decode path and decode time. */
  onDraw?: (draw: RigDraw) => void;
  /** A second view of the support portrait (Operations' mirror): a Live2D rig names itself there instead of loading twice. */
  secondary: boolean;
  /** What a Live2D rig wears now, for the Admin's rig row. */
  onLive2D: (draw: Live2DDraw) => void;
};

function PortraitNonClipRig({ reading, rig, life, mouthOpen, src, fade, lifeStyle, reducedMotion, onDraw }: Pick<PortraitPictureProps, 'reading' | 'rig' | 'life' | 'mouthOpen' | 'src' | 'fade' | 'lifeStyle' | 'reducedMotion' | 'onDraw'>) {
  if (rig.kind === 'atlas') return <AtlasPortrait rig={rig} reading={reading} life={life} reducedMotion={reducedMotion} style={lifeStyle} onDraw={onDraw} />;
  if (rig.kind === 'canvas') return <CanvasFoxPortrait reading={reading} life={life} level={mouthOpen} reducedMotion={reducedMotion} style={lifeStyle} onDraw={onDraw} />;
  if (rig.kind === 'matrix') return <MatrixFace reading={reading} life={life} mouthOpen={mouthOpen} mouthForm={reading.mouth?.form} reducedMotion={reducedMotion} style={lifeStyle} onDraw={onDraw} />;
  return <PortraitFaceArt src={src} fade={fade} lifeStyle={lifeStyle} />;
}

/** The picture a portrait draws: a live feed, a clip rig (with the pass travelling over it), or the face art with its outgoing mouth fade. */
function PortraitPicture(props: PortraitPictureProps) {
  const { reading, rig, mouthOpen, feedVideo, clipFrames, decodeFrames, frameScale, composeAtScale, lifeStyle, reducedMotion, overlay, onDraw, secondary, onLive2D } = props;
  if (reading.feed) return <FeedVideo feed={reading.feed} videoRef={feedVideo} />;
  if (rig.kind === 'live2d') return <Live2DPortrait rig={rig} level={mouthOpen} form={reading.mouth?.form} reducedMotion={reducedMotion} secondary={secondary} onDraw={onLive2D} />;
  if (rig.kind === 'clip') return <ClipPortrait rig={rig} reading={reading} reducedMotion={reducedMotion} style={lifeStyle} frames={clipFrames} decodeFrames={decodeFrames} frameScale={frameScale} composeAtScale={composeAtScale} overlay={overlay} onDraw={onDraw} />;
  return <PortraitNonClipRig reading={reading} rig={rig} life={props.life} mouthOpen={mouthOpen} src={props.src} fade={props.fade} lifeStyle={lifeStyle} reducedMotion={reducedMotion} onDraw={onDraw} />;
}

/** The phase, tool, rig, feed and running effect as `data-*` attributes for each frame's stylesheet. */
function portraitData(reading: PortraitReading, role: 'support' | 'operator', rig: VigilRig, effectKind: 'ascii' | undefined) {
  return {
    'data-role': role,
    'data-state': safePortraitState(reading.state),
    'data-active': reading.active ? 'true' : 'false',
    'data-tool': safePortraitTool(reading.tool),
    'data-rig': rig.kind === 'portrait' ? undefined : rig.kind,
    'data-feed': reading.feed ? 'camera' : undefined,
    'data-effect': effectKind,
  };
}

function readElementWidth(el: HTMLElement): number {
  try {
    return sanitizeBoxWidth(el.getBoundingClientRect().width);
  } catch {
    // REASON: detached or stubbed elements may throw during bounding rect reads
    return 0;
  }
}

function observeBoxResize(el: HTMLElement, onResize: () => void): (() => void) | undefined {
  if (typeof ResizeObserver !== 'function') return undefined;
  let observer: ResizeObserver | null = null;
  try {
    observer = new ResizeObserver(onResize);
    observer.observe(el);
  } catch {
    // REASON: broken or unavailable ResizeObserver degrades to initial synchronous measurement
    try {
      observer?.disconnect();
    } catch {
      // REASON: best-effort disconnect after observe failure
    }
    return undefined;
  }
  return () => {
    try {
      observer?.disconnect();
    } catch {
      // REASON: best-effort ResizeObserver disconnect during unmount
    }
  };
}

const UNMEASURED_BOX = { measured: false, width: 0 } as const;

/**
 * The portrait box's drawn width (CSS px) while `active`,
 * read before the first paint and again on a resize; `measured` turns true
 * at the first read (a box with no layout reads 0), so a clip is decoded
 * once at its derived scale, not first at the default and again.
 */
export function useBoxWidth(box: MutableRefObject<HTMLElement | null>, active: boolean): { measured: boolean; width: number } {
  const [extent, setExtent] = useState<{ measured: boolean; width: number }>(UNMEASURED_BOX);
  useLayoutEffect(() => {
    const el = box.current;
    if (!active || !el) {
      setExtent((was) => (was.measured || was.width !== 0 ? UNMEASURED_BOX : was));
      return;
    }
    let alive = true;
    const read = () => {
      if (!alive) return;
      const width = readElementWidth(el);
      setExtent((was) => (was.measured && was.width === width ? was : { measured: true, width }));
    };
    read();
    const unobserve = observeBoxResize(el, read);
    return () => {
      alive = false;
      unobserve?.();
    };
  }, [box, active]);
  return extent;
}

function clipCanvasWidth(rig: VigilRig): number {
  return rig.kind === 'clip' ? finiteNonNeg(rig.manifest?.canvas?.w) : 0;
}

function clipEffectCell(effect: PortraitEffect | null): number {
  const cell = effect?.uniforms?.cell;
  return typeof cell === 'number' && Number.isFinite(cell) && cell > 0 ? cell : DEFAULT_ASCII_UNIFORMS.cell;
}

/**
 * Whether a clip rig's frames are decoded for the effects
 * pass now (the pass runs and the portrait has been measured) and the scale
 * they are kept at (clipFrameScale: the pass's cell, the portrait's width,
 * the clip's canvas). And whether they compose at that
 * scale (the effect's `composeAtScale`, else the decoder's default).
 */
function useClipDecode(box: MutableRefObject<HTMLElement | null>, effect: PortraitEffect | null, rig: VigilRig): { decode: boolean; frameScale: number; composeAtScale: boolean } {
  const wanted = effect !== null && rig.kind === 'clip';
  const extent = useBoxWidth(box, wanted);
  return {
    decode: wanted && extent.measured,
    frameScale: clipFrameScale(clipEffectCell(effect), extent.width, clipCanvasWidth(rig)),
    composeAtScale: effect?.composeAtScale ?? CLIP_COMPOSE_AT_SCALE,
  };
}

function safeReportRig(onRig: PortraitReading['onRig'], report: VigilRigReport): void {
  if (typeof onRig !== 'function') return;
  try {
    onRig(report);
  } catch {
    // REASON: observer callback exceptions must not crash portrait rendering or rig effects
  }
}

/**
 * The rig this portrait draws, told to `reading.onRig` for
 * the Admin's rig row: a portrait rig once (its kind; the phase is the row's
 * own), a clip rig at each change of its drawn state or decode path (the
 * clip reports through `onDraw`). Returns the clip rig's `onDraw`.
 */
function useRigReport(reading: PortraitReading, rig: VigilRig): { onDraw: (draw: RigDraw) => void; onLive2D: (draw: Live2DDraw) => void } {
  const { onRig } = reading;
  useEffect(() => {
    if (rig.kind === 'portrait') safeReportRig(onRig, rigReport(rig));
  }, [onRig, rig]);
  const onDraw = useCallback((draw: RigDraw) => safeReportRig(onRig, rigReport(rig, draw.state, draw)), [onRig, rig]);
  // A Live2D rig reports the expression it wears once it draws (`rest` with none)
  const onLive2D = useCallback((draw: Live2DDraw) => {
    if (draw.state === 'ready') safeReportRig(onRig, rigReport(rig, draw.expression ?? 'rest'));
  }, [onRig, rig]);
  return { onDraw, onLive2D };
}

function usePortraitFace(
  reading: PortraitReading,
  role: 'support' | 'operator',
  state: PortraitReading['state'],
  life: IdleLife,
  mouthOpen: number,
  reducedMotion: boolean,
): { src: string; fade: MouthFade | null } {
  // No mouth has been shown yet, so there is none to hold: a clock that starts with the page would hold it 90 ms from zero.
  const hold = useRef<MouthHold>({ shape: 0, since: Number.NEGATIVE_INFINITY });
  const talking = role === 'support' ? state === 'speaking' : Boolean(reading.active);
  const face = faceAt(reading.set, mouthOpen, talking, life.blink, hold.current, safeMonoNowMs());
  hold.current = face.hold;
  return { src: face.src, fade: !reducedMotion && face.src ? face.fade : null };
}

function resolvePortraitEffect(reading: PortraitReading, rig: VigilRig, reducedMotion: boolean): PortraitEffect | null {
  if (reducedMotion || rig.kind === 'live2d') return null;
  const effect = reading.effect;
  return effect && effect.kind === 'ascii' ? effect : null;
}

function resolvePortraitBob(reading: PortraitReading, rig: VigilRig, mouthOpen: number, reducedMotion: boolean): number {
  if (rig.kind !== 'clip') return 0;
  return finiteOrZero(rigSpeakingBob(rigInputFor(reading), mouthOpen, reducedMotion));
}

function resolvePortraitSource(
  feedVideo: HTMLVideoElement | null,
  readClip: ClipFrameReader | null,
  box: HTMLElement | null,
): PassSource {
  if (feedVideo) return feedVideo;
  if (typeof readClip === 'function') {
    try {
      const frame = readClip();
      if (frame) return frame;
    } catch {
      // REASON: clip frame reader errors fall back to the static DOM portrait source
    }
  }
  return portraitSource(box);
}

function resolvePassMirror(mirror: boolean | undefined, feed: PortraitFeed | undefined): boolean | undefined {
  if (mirror) return true;
  return feed ? feed.mirror !== false : undefined;
}

function PortraitAsciiPass({ effect, source, level, reducedMotion, onState, feed, style, mirror }: {
  effect: PortraitEffect | null;
  source: () => PassSource;
  level: number;
  reducedMotion: boolean;
  onState: (state: AsciiPassState) => void;
  feed: PortraitFeed | undefined;
  style?: CSSProperties;
  mirror?: boolean;
}) {
  if (!effect) return null;
  return <AsciiPass
    source={source}
    uniforms={effect.uniforms}
    level={level}
    reducedMotion={reducedMotion}
    onStats={effect.onStats}
    onState={onState}
    className="portraitEffect"
    style={style}
    fit={feed ? 'cover' : undefined}
    mirror={resolvePassMirror(mirror, feed)}
  />;
}

/**
 * A portrait as the new frames draw it: the persona's art, its
 * mouth driven by the level, and the phase on `data-state` so each frame's
 * stylesheet can light, dim or flicker it. Tuning and errors show static.
 */
export function PortraitScreen({ reading, role, tick, reducedMotion, className = '', secondary = false }: {
  reading: PortraitReading;
  role: 'support' | 'operator';
  tick: number;
  reducedMotion: boolean;
  className?: string;
  /** A second view of this portrait (Operations' mirror); a Live2D rig does not load its model twice. */
  secondary?: boolean;
}) {
  const state = safePortraitState(reading.state);
  const noisy = state === 'tuning' || state === 'error';
  const mouthOpen = readingMouthOpen(reading);
  const life = usePortraitLife(role, state, reading.level, reducedMotion);
  const { src, fade } = usePortraitFace(reading, role, state, life, mouthOpen, reducedMotion);
  const rig = reading.rig ?? PORTRAIT_RIG;
  const { onDraw, onLive2D } = useRigReport(reading, rig);
  const lifeStyle = portraitLifeStyle(life, resolvePortraitBob(reading, rig, mouthOpen, reducedMotion));
  const effect = resolvePortraitEffect(reading, rig, reducedMotion);
  const box = useRef<HTMLDivElement | null>(null);
  const [effectState, setEffectState] = useState<AsciiPassState>('off');
  useEffect(() => { if (!effect) setEffectState('off'); }, [effect]);
  const feedVideo = useRef<HTMLVideoElement | null>(null);
  const clipFrames = useRef<ClipFrameReader | null>(null);
  const source = useCallback(() => resolvePortraitSource(feedVideo.current, clipFrames.current, box.current), []);
  const level = finiteNonNeg(reading.level);
  const clipStage = rig.kind === 'clip' && !reading.feed;
  const clipDecode = useClipDecode(box, effect, rig);
  const runningEffect = effect && effectState === 'running' ? effect.kind : undefined;
  const overlay = clipStage
    ? (mirror: boolean) => <PortraitAsciiPass effect={effect} source={source} level={level} reducedMotion={reducedMotion} onState={setEffectState} feed={reading.feed} style={lifeStyle} mirror={mirror} />
    : undefined;
  return <div ref={box} className={screenClassName(className)} {...portraitData(reading, role, rig, runningEffect)}>
    <PortraitPicture reading={reading} rig={rig} life={life} mouthOpen={mouthOpen} feedVideo={feedVideo} clipFrames={clipFrames} decodeFrames={clipDecode.decode} frameScale={clipDecode.frameScale} composeAtScale={clipDecode.composeAtScale} src={src} fade={fade} lifeStyle={lifeStyle} reducedMotion={reducedMotion} overlay={overlay} onDraw={onDraw} secondary={secondary} onLive2D={onLive2D} />
    {!clipStage && <PortraitAsciiPass effect={effect} source={source} level={level} reducedMotion={reducedMotion} onState={setEffectState} feed={reading.feed} />}
    {noisy && <StaticField tick={tick} reducedMotion={reducedMotion} />}
    <span className="portraitScan" aria-hidden="true" />
  </div>;
}
