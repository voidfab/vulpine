/**
 * The `live2d` support portrait. With no model served it shows a short hint and loads nothing;
 * with one it loads Cubism Core (from the operator's disk, through the dev server), the model's emote expressions
 * and the lazy renderer chunk (pixiStage.ts), then wears the picks its driver sends and moves its mouth on the
 * played TTS level (and shapes it on the played mouth's form, round to wide). Its frame loop runs only while something moves (restLoop.ts): under reduced motion, once a fade
 * ends and the mouth closes, no animation frame is requested until the next pick or level.
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import { cleanDisplayText } from '../displaySanitize';
import { fetchWithSignal } from '../portrait/fetchWithSignal';
import type { ExpressionDriver } from './expressionPick';
import { hoodTarget } from './hood';
import { loadExpressionDefs, NO_LIVE2D_MODEL, ownOriginCoreUrl, resolveMouthParam, type Live2DJson, type Live2DPlan } from './modelFiles';
import type { Live2DStage } from './pixiStage';
import { Live2DPuppet, MAX_STEP_MS, type ExpressionDef, type PuppetFrame } from './puppet';
import { createRestLoop, type RestLoop } from './restLoop';
import { safeMonoNowMs } from '../safeClock';

/** What the portrait draws now, for the rig row (the Admin) and the Look tab's status line. */
export type Live2DDraw = { state: 'loading' | 'ready' | 'error'; expression: string | null; note: string };

/** The rig a `live2d` portrait draws: a loaded plan with its model3.json, or none (the hint's words). */
export type Live2DRig =
  | { kind: 'live2d'; plan: Live2DPlan; model3: Live2DJson; picks: ExpressionDriver; hood?: boolean }
  | { kind: 'live2d'; plan: null; note: string; picks: ExpressionDriver };

type LoadedLive2DRig = Extract<Live2DRig, { plan: Live2DPlan }>;
type CubismWindow = Window & { Live2DCubismCore?: unknown };

const MAX_RELEASE_TIMEOUT_MS = 2_147_483_647;
const noopDraw: (draw: Live2DDraw) => void = () => undefined;
let corePending: Promise<void> | null = null;

function clampUnit(value: number, fallback: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;
}

function normalizeForm(form: number | undefined): number | undefined {
  return form === undefined ? undefined : clampUnit(form, 0.5);
}

function clampStepMs(dt: number): number {
  return Number.isFinite(dt) && dt > 0 ? Math.min(dt, MAX_STEP_MS) : 0;
}

function safeDimension(value: number): number {
  return Number.isFinite(value) && value > 1 ? value : 1;
}

function safeDevicePixelRatio(): number {
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
  return Number.isFinite(dpr) && dpr > 0 ? Math.min(2, Math.max(1, dpr)) : 1;
}

function releaseDelayMs(due: number, nowMs: number): number | null {
  if (!Number.isFinite(due) || !Number.isFinite(nowMs)) return null;
  return Math.min(MAX_RELEASE_TIMEOUT_MS, Math.max(0, due - nowMs) + 1);
}

function formatMouthOpen(value: number): string {
  return (Number.isFinite(value) ? value : 0).toFixed(2);
}

function formatTextureMiB(bytes: number): number {
  return Number.isFinite(bytes) && bytes >= 0 ? Math.round(bytes / 2 ** 20) : 0;
}

function safeDisplayName(name: string): string {
  return cleanDisplayText(name) || 'model';
}

function safeErrorMessage(error: unknown): string {
  let raw = '';
  try {
    raw = error instanceof Error ? error.message : String(error);
  } catch {
    // REASON: hostile error objects with throwing getters/toString must still format cleanly
    return 'unknown error';
  }
  return cleanDisplayText(raw) || 'unknown error';
}

function safeDestroyStage(stage: Live2DStage | null): void {
  if (!stage) return;
  try {
    stage.destroy();
  } catch {
    // REASON: WebGL context loss or disposed renderer during destroy must not abort teardown
  }
}

function formatReadyNote(
  displayName: string,
  defCount: number,
  mouth: string | null,
  form: string | null,
  textures: Live2DStage['textures'],
): string {
  return `Live2D ${displayName}: ${defCount} emotes, mouth ${mouth ?? 'none'}, form ${form ?? 'none'}, ${textures.count} textures at ${textures.side} px (${formatTextureMiB(textures.bytes)} MiB)`;
}

function createCubismCoreLoad(safeUrl: string): Promise<void> {
  if (!document.head) return Promise.reject(new Error('Document head unavailable for Cubism Core'));
  const script = document.createElement('script');
  script.src = safeUrl;
  script.async = true;
  let resolveLoad!: () => void;
  let rejectLoad!: (reason?: unknown) => void;
  const pending = new Promise<void>((resolve, reject) => {
    resolveLoad = resolve;
    rejectLoad = reject;
  });
  const clearHandlers = () => {
    script.onload = null;
    script.onerror = null;
  };
  script.onload = () => {
    clearHandlers();
    resolveLoad();
  };
  script.onerror = () => {
    clearHandlers();
    if (corePending === pending) corePending = null;
    script.remove();
    rejectLoad(new Error(`Cubism Core did not load from ${safeUrl}`));
  };
  try {
    document.head.appendChild(script);
  } catch (error) {
    clearHandlers();
    script.remove();
    return Promise.reject(error);
  }
  corePending = pending;
  return pending;
}

/** Cubism Core on the page once (a classic script: it defines the global the renderer reads). */
function loadCubismCore(url: string | null): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Cubism Core requires a browser document'));
  }
  // SAFETY: Cubism Core script attaches Live2DCubismCore onto window
  const cubism = window as CubismWindow;
  if (cubism.Live2DCubismCore) return Promise.resolve();
  const safeUrl = ownOriginCoreUrl(url, window.location.origin);
  if (!safeUrl) return Promise.reject(new Error('Cubism Core is not served (start the dev server with VULPINE_VIGIL_LIVE2D_CORE)'));
  return corePending ?? createCubismCoreLoad(safeUrl);
}

async function loadStageAndDefs(
  plan: Live2DPlan,
  model3: Live2DJson,
  canvas: RefObject<HTMLCanvasElement | null>,
  signal: AbortSignal,
  isActive: () => boolean,
): Promise<{ defs: ExpressionDef[]; stage: Live2DStage } | null> {
  await loadCubismCore(plan.core);
  // Core is shared: let it finish for other views, but never start this view's work after retirement.
  if (!isActive()) return null;
  const [defs, { createLive2DStage }] = await Promise.all([
    loadExpressionDefs(plan, fetchWithSignal(signal)),
    import('./pixiStage'),
  ]);
  const canvasEl = canvas.current;
  if (!isActive() || !canvasEl) return null;
  const stage = await createLive2DStage(canvasEl, plan, model3);
  // React clears the canvas ref during commit, before passive cleanup marks us retired.
  if (!isActive()) {
    safeDestroyStage(stage);
    return null;
  }
  return { defs, stage };
}

function bindModelUpdate(
  stage: Live2DStage,
  puppet: Live2DPuppet,
  hood: RefObject<boolean>,
  frame: RefObject<PuppetFrame>,
  box: HTMLDivElement | null,
): void {
  // The hood first (the renderer restores the parameters after each update), then the puppet's picks
  const range = stage.model.range ?? (() => null);
  const paramIds = stage.model.parameterIds();
  const hoods = { on: hoodTarget(paramIds, range, true), off: hoodTarget(paramIds, range, false) };
  if (box) box.dataset.hood = hoods.on ? 'found' : 'none';
  stage.onBeforeModelUpdate(() => {
    const worn = hood.current ? hoods.on : hoods.off;
    if (worn) stage.model.set(worn.id, worn.value);
    puppet.apply(stage.model, frame.current);
  });
}

function createStageRestLoop(
  stage: Live2DStage,
  puppet: Live2DPuppet,
  frame: RefObject<PuppetFrame>,
  box: RefObject<HTMLDivElement | null>,
  isActive: () => boolean,
  onFailure: (error: unknown) => void,
): RestLoop {
  const rest = createRestLoop(
    { request: (callback) => window.requestAnimationFrame(callback), cancel: (handle) => window.cancelAnimationFrame(handle) },
    (dt, now) => {
      if (!isActive()) return false;
      frame.current.nowMs = now;
      try {
        stage.frame(clampStepMs(dt));
      } catch (error) {
        rest.stop();
        onFailure(error);
        return false;
      }
      if (box.current) {
        box.current.dataset.frames = String(rest.frames());
        box.current.dataset.mouth = formatMouthOpen(puppet.mouthOpen());
      }
      return stage.animates() || !puppet.settled(now);
    },
  );
  return rest;
}

function bindBoxResize(
  box: RefObject<HTMLDivElement | null>,
  stage: Live2DStage,
  rest: RestLoop,
  isActive: () => boolean,
): ResizeObserver | undefined {
  const host = box.current;
  if (!host) return undefined;
  const measure = () => {
    if (!isActive() || !box.current) return;
    const rect = box.current.getBoundingClientRect();
    stage.resize(safeDimension(rect.width), safeDimension(rect.height), safeDevicePixelRatio());
    rest.wake();
  };
  measure();
  host.dataset.expression = 'rest';
  if (typeof ResizeObserver !== 'function') return undefined;
  try {
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return observer;
  } catch {
    // REASON: detached element or unsupported ResizeObserver must not block portrait rendering
    return undefined;
  }
}

function bindWebglContextLoss(canvasEl: HTMLCanvasElement, onLost: () => void): () => void {
  const handleLost = (event: Event) => {
    event.preventDefault();
    onLost();
  };
  canvasEl.addEventListener('webglcontextlost', handleLost);
  return () => {
    canvasEl.removeEventListener('webglcontextlost', handleLost);
  };
}

function createExpressionWearHandler(
  puppet: Live2DPuppet,
  frame: RefObject<PuppetFrame>,
  box: RefObject<HTMLDivElement | null>,
  rest: RestLoop,
  isActive: () => boolean,
  publishReady: (expression: string | null) => void,
  scheduleRelease: (due: number | null) => void,
) {
  return (pick: Parameters<Live2DPuppet['pick']>[0]) => {
    if (!isActive()) return;
    puppet.pick(pick, safeMonoNowMs(), frame.current.reducedMotion);
    scheduleRelease(puppet.releaseDueAt());
    if (box.current) box.current.dataset.expression = puppet.current() ?? 'rest';
    publishReady(puppet.current());
    rest.wake();
  };
}

function syncFrameMotion(
  frame: RefObject<PuppetFrame>,
  level: number,
  form: number | undefined,
  reducedMotion: boolean,
  stage: Live2DStage | null,
  loop: RestLoop | null,
): void {
  const was = frame.current;
  const safeLevel = clampUnit(level, 0);
  const safeForm = normalizeForm(form);
  const moved = Math.abs(was.level - safeLevel) > 0.002 || Math.abs((was.form ?? 0.5) - (safeForm ?? 0.5)) > 0.002;
  const switched = was.reducedMotion !== reducedMotion;
  frame.current = { ...was, level: safeLevel, form: safeForm, reducedMotion };
  if (switched) stage?.setStill(reducedMotion);
  if (moved || switched) loop?.wake();
}

function useLive2D(
  box: RefObject<HTMLDivElement | null>,
  canvas: RefObject<HTMLCanvasElement | null>,
  rig: LoadedLive2DRig,
  frame: RefObject<PuppetFrame>,
  onDraw: (draw: Live2DDraw) => void,
  hood: RefObject<boolean>,
) {
  const loop = useRef<RestLoop | null>(null);
  const stageRef = useRef<Live2DStage | null>(null);
  const puppetRef = useRef<Live2DPuppet | null>(null);
  const draw = useRef(onDraw);
  draw.current = onDraw;
  const { plan, model3, picks } = rig;
  useEffect(() => {
    let live = true;
    const mountedCanvas = canvas.current;
    const controller = new AbortController();
    const displayName = safeDisplayName(plan.name);
    let release: number | undefined;
    let off: (() => void) | undefined;
    let offContextLoss: (() => void) | undefined;
    let observer: ResizeObserver | undefined;
    const isActive = () => live && canvas.current !== null && canvas.current === mountedCanvas;
    const cleanupResources = () => {
      window.clearTimeout(release);
      release = undefined;
      off?.();
      off = undefined;
      offContextLoss?.();
      offContextLoss = undefined;
      observer?.disconnect();
      observer = undefined;
      loop.current?.stop();
      loop.current = null;
      safeDestroyStage(stageRef.current);
      stageRef.current = null;
      puppetRef.current = null;
    };
    const reportFailure = (error: unknown) => {
      cleanupResources();
      if (isActive()) {
        draw.current({ state: 'error', expression: null, note: `Live2D ${displayName} failed: ${safeErrorMessage(error)}` });
      }
    };
    const scheduleRelease = (due: number | null) => {
      window.clearTimeout(release);
      release = undefined;
      const delay = due === null ? null : releaseDelayMs(due, safeMonoNowMs());
      if (delay !== null) {
        release = window.setTimeout(() => {
          if (isActive()) loop.current?.wake();
        }, delay);
      }
    };
    draw.current({ state: 'loading', expression: null, note: `loading Live2D ${displayName}…` });
    void (async () => {
      const loaded = await loadStageAndDefs(plan, model3, canvas, controller.signal, isActive);
      if (!loaded) return;
      const { defs, stage } = loaded;
      const paramIds = stage.model.parameterIds();
      const mouth = resolveMouthParam(plan.mouthParams, paramIds);
      const form = resolveMouthParam(plan.mouthFormParams ?? [], paramIds);
      const puppet = new Live2DPuppet(defs, mouth, form);
      stageRef.current = stage;
      puppetRef.current = puppet;
      bindModelUpdate(stage, puppet, hood, frame, box.current);
      stage.setStill(frame.current.reducedMotion);
      const rest = createStageRestLoop(stage, puppet, frame, box, isActive, reportFailure);
      loop.current = rest;
      if (mountedCanvas) {
        offContextLoss = bindWebglContextLoss(mountedCanvas, () => reportFailure('WebGL context lost'));
      }
      const readyNote = formatReadyNote(displayName, defs.length, mouth, form, stage.textures);
      const publishReady = (expression: string | null) => draw.current({ state: 'ready', expression, note: readyNote });
      off = picks.subscribe(createExpressionWearHandler(puppet, frame, box, rest, isActive, publishReady, scheduleRelease));
      publishReady(null);
      observer = bindBoxResize(box, stage, rest, isActive);
      rest.wake();
    })().catch(reportFailure);
    return () => {
      live = false;
      controller.abort();
      cleanupResources();
    };
  }, [plan, model3, picks, box, canvas, frame, hood]);
  return { loop, stage: stageRef };
}

/** The canvas a loaded model draws on. */
function Live2DCanvas({ rig, level, form, reducedMotion, onDraw }: { rig: LoadedLive2DRig; level: number; form?: number; reducedMotion: boolean; onDraw: (draw: Live2DDraw) => void }) {
  const box = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const frame = useRef<PuppetFrame>({ level: clampUnit(level, 0), form: normalizeForm(form), reducedMotion, nowMs: 0 });
  const [state, setState] = useState<Live2DDraw>({ state: 'loading', expression: null, note: '' });
  const hood = useRef(rig.hood !== false);
  const displayName = safeDisplayName(rig.plan.name);
  const { loop, stage } = useLive2D(box, canvas, rig, frame, (draw) => { setState(draw); onDraw(draw); }, hood);
  // The Hood option turning wakes the loop for one frame with it (the model is not loaded again)
  useEffect(() => {
    if (hood.current === (rig.hood !== false)) return;
    hood.current = rig.hood !== false;
    loop.current?.wake();
  }, [rig.hood, loop]);
  // a new level, form or motion setting wakes the loop; a steady one leaves it at rest
  useEffect(() => {
    syncFrameMotion(frame, level, form, reducedMotion, stage.current, loop.current);
  }, [level, form, reducedMotion, loop, stage]);
  return <div ref={box} className="live2dStage" data-live2d={state.state} title={state.note}>
    <canvas ref={canvas} className="live2dCanvas" aria-label={`Live2D ${displayName}`} />
    {state.state !== 'ready' && <span className="live2dHint" role="status">{state.note || `loading Live2D ${displayName}…`}</span>}
  </div>;
}

/**
 * One canvas per model on a page: the first portrait that mounts with a rig's driver draws it, and any other (the
 * showcase's stage grid, Operations' mirror) names it instead of loading the model again; when the drawing one
 * unmounts, a waiting one takes over.
 */
const claims = new Map<object, { owner: symbol; waiting: Set<() => void> }>();

function releaseClaimWaiters(waiters: ReadonlySet<() => void>): void {
  for (const waiter of [...waiters]) {
    try {
      waiter();
    } catch {
      // REASON: one failing waiter must not orphan remaining views waiting for the claim
    }
  }
}

function useClaim(key: object): boolean {
  const [claimed, setClaimed] = useState(false);
  useEffect(() => {
    let active = true;
    const me = Symbol('live2d');
    const tryClaim = () => {
      if (!active) return;
      const entry = claims.get(key);
      if (entry && entry.owner !== me) {
        entry.waiting.add(tryClaim);
        setClaimed(false);
        return;
      }
      if (!entry) claims.set(key, { owner: me, waiting: new Set() });
      setClaimed(true);
    };
    tryClaim();
    return () => {
      active = false;
      const held = claims.get(key);
      if (!held) return;
      held.waiting.delete(tryClaim);
      if (held.owner !== me) return;
      claims.delete(key);
      releaseClaimWaiters(held.waiting);
    };
  }, [key]);
  return claimed;
}

function ClaimedCanvas({ rig, level, form, reducedMotion, onDraw }: { rig: LoadedLive2DRig; level: number; form?: number; reducedMotion: boolean; onDraw: (draw: Live2DDraw) => void }) {
  const claimed = useClaim(rig.picks);
  if (!claimed) return <div className="live2dStage" data-live2d="elsewhere"><span className="live2dHint">Live2D {safeDisplayName(rig.plan.name)} draws in another view</span></div>;
  return <Live2DCanvas rig={rig} level={level} form={form} reducedMotion={reducedMotion} onDraw={onDraw} />;
}

/** The `live2d` portrait: the hint with no model, a still line in a second view (one model per page), else the canvas. */
export function Live2DPortrait({ rig, level, form, reducedMotion, secondary = false, onDraw }: {
  rig: Live2DRig;
  level: number;
  /** The played mouth's form, round (0) to wide (1); absent: the opening alone. */
  form?: number;
  reducedMotion: boolean;
  /** Operations' mirror: a second copy would load the model twice, so it names it instead. */
  secondary?: boolean;
  onDraw?: (draw: Live2DDraw) => void;
}) {
  if (!rig.plan) return <div className="live2dStage" data-live2d="unset"><span className="live2dHint" role="status">{cleanDisplayText(rig.note) || NO_LIVE2D_MODEL}</span></div>;
  if (secondary) return <div className="live2dStage" data-live2d="mirror"><span className="live2dHint">Live2D {safeDisplayName(rig.plan.name)} draws in the frame</span></div>;
  return <ClaimedCanvas rig={rig} level={level} form={form} reducedMotion={reducedMotion} onDraw={onDraw ?? noopDraw} />;
}
