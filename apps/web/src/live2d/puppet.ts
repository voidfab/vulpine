/**
 * The Live2D portrait's puppet. Pure: it never touches WebGL or the renderer, only a model's
 * parameters through `PuppetModel`, so a test drives it with a fake model and a fake clock.
 *
 * Each frame, after the renderer's own motion, blink, breath and physics and before the model updates its meshes,
 * `apply` writes:
 * - the expressions (exp3): the worn one fading in, the ones it replaced fading out, each blended into its
 *   parameters by the exp3's own rule (Add, Multiply, Overwrite) at its weight times the pick's intensity, with
 *   Cubism's sine ease over the exp3's FadeInTime / FadeOutTime (1 s when it states none; no fade under reduced
 *   motion);
 * - the mouth: the played TTS level, smoothed (a quick open, a slower close; direct under reduced motion), on the
 *   model's lip-sync parameter; and the played mouth's form (round to wide), smoothed the same
 *   way and only while the mouth is open, added on the model's mouth-form parameter over the worn expression's.
 * The renderer restores its saved parameters after each update, so nothing written here accumulates.
 */
// the extension: vite.config.ts loads this file through serve.ts (Vite's native config loader wants it)
import type { ExpressionPick } from './expressionPick.ts';
import { isPlainObject, ownProp } from '../portrait/webpSidecar.ts';

export type ExpressionBlend = 'Add' | 'Multiply' | 'Overwrite';
export type ExpressionParam = { id: string; value: number; blend: ExpressionBlend };
export type ExpressionDef = { name: string; fadeInMs: number; fadeOutMs: number; params: ExpressionParam[] };

/** Cubism's fade when an exp3 states none (CubismExpressionMotion's default, 1 s). */
const DEFAULT_EXPRESSION_FADE_MS = 1_000;
/** The mouth's attack and release (ms to close ~63% of the gap). */
const MOUTH_OPEN_TAU_MS = 35;
const MOUTH_CLOSE_TAU_MS = 90;
/** How far the played form moves the mouth-form parameter (-1..1) at a full round or wide vowel. */
const FORM_SHARE = 0.7;
/** Below this opening the mouth counts as shut, and its form goes back to the expression's. */
const FORM_OPEN_MIN = 0.05;
/** Below this gap the mouth counts as still. */
const MOUTH_SETTLED = 0.005;
/** The longest step a frame may take (a frame after a long rest must not throw physics or fades). */
export const MAX_STEP_MS = 50;
/** Cap on expression parameter entries parsed from untrusted exp3 payloads (guards sparse huge arrays). */
const MAX_EXPRESSION_PARAMS = 1_024;

function parseFadeMs(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 10
    ? value * 1000
    : DEFAULT_EXPRESSION_FADE_MS;
}

function sanitizeFadeMs(ms: number): number {
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

function clampUnit(value: number, fallback: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;
}

function readArraySlot(list: readonly unknown[], index: number): unknown {
  if (!Object.hasOwn(list, index)) return undefined;
  try {
    return list[index];
  } catch {
    // REASON: Poisoned array index getters on untrusted exp3 parameter lists are skipped cleanly.
    return undefined;
  }
}

function parseBlend(raw: unknown): ExpressionBlend {
  return raw === 'Multiply' || raw === 'Overwrite' ? raw : 'Add';
}

function parseExpressionParam(raw: unknown): ExpressionParam | null {
  if (!isPlainObject(raw)) return null;
  const id = ownProp(raw, 'Id');
  const value = ownProp(raw, 'Value');
  if (typeof id !== 'string' || typeof value !== 'number' || !Number.isFinite(value)) return null;
  return { id, value, blend: parseBlend(ownProp(raw, 'Blend')) };
}

/** One exp3 file as an expression; a malformed parameter is dropped. Pure. */
export function parseExpression(name: string, json: unknown): ExpressionDef {
  if (!isPlainObject(json)) {
    return { name, fadeInMs: DEFAULT_EXPRESSION_FADE_MS, fadeOutMs: DEFAULT_EXPRESSION_FADE_MS, params: [] };
  }
  const rawParams = ownProp(json, 'Parameters');
  const params: ExpressionParam[] = [];
  if (Array.isArray(rawParams)) {
    const limit = Math.min(rawParams.length, MAX_EXPRESSION_PARAMS);
    for (let i = 0; i < limit; i += 1) {
      const param = parseExpressionParam(readArraySlot(rawParams, i));
      if (param) params.push(param);
    }
  }
  return {
    name,
    fadeInMs: parseFadeMs(ownProp(json, 'FadeInTime')),
    fadeOutMs: parseFadeMs(ownProp(json, 'FadeOutTime')),
    params,
  };
}

/** The parameters a puppet reads and writes (the renderer's core model, or a test's fake). */
export interface PuppetModel {
  parameterIds(): readonly string[];
  get(id: string): number;
  set(id: string, value: number): void;
  /** A parameter's range (min, max), or null (absent from a test's fake: no hood is found). */
  range?(id: string): readonly [number, number] | null;
}

/** Cubism's ease for fades (CubismMath.getEasingSine): 0..1 → 0..1. */
function easeSine(t: number): number {
  if (!Number.isFinite(t)) return t === Number.POSITIVE_INFINITY ? 1 : 0;
  const x = Math.min(1, Math.max(0, t));
  return 0.5 - 0.5 * Math.cos(x * Math.PI);
}

/**
 * A value toward its target over `dt` ms: a quick attack, a slower release (`symmetric`: the release's pace both
 * ways, for the form, which has no open or shut side), snapped once within MOUTH_SETTLED; at once under reduced
 * motion. Pure.
 */
function follow(value: number, target: number, dt: number, reducedMotion: boolean, symmetric = false): number {
  if (reducedMotion) return target;
  const stepMs = Number.isFinite(dt) && dt > 0 ? dt : 0;
  const tau = !symmetric && target > value ? MOUTH_OPEN_TAU_MS : MOUTH_CLOSE_TAU_MS;
  const next = value + (target - value) * (1 - Math.exp(-stepMs / tau));
  return Math.abs(target - next) < MOUTH_SETTLED ? target : next;
}

/** One parameter blended toward an exp3 value at weight `w` (0..1). Pure. */
export function blendParam(current: number, param: ExpressionParam, w: number): number {
  const base = Number.isFinite(current) ? current : 0;
  if (!Number.isFinite(param.value)) return base;
  const weight = clampUnit(w, 0);
  const result = param.blend === 'Multiply'
    ? base * (1 + (param.value - 1) * weight)
    : param.blend === 'Overwrite'
      ? base * (1 - weight) + param.value * weight
      : base + param.value * weight;
  return Number.isFinite(result) ? result : base;
}

type Layer = { def: ExpressionDef; intensity: number; from: number; to: number; at: number; fadeMs: number };

type NormalizedPick = {
  def: ExpressionDef | undefined;
  cleanPick: ExpressionPick;
  intensity: number;
  fadeInMs: number;
  releaseAt: number | null;
};

function computeReleaseAt(nowMs: number, fadeInMs: number, holdMs: number, reducedMotion: boolean): number | null {
  if (holdMs <= 0) return null;
  const until = nowMs + (reducedMotion ? 0 : fadeInMs) + holdMs;
  return Number.isFinite(until) ? until : null;
}

function pickExpressionName(raw: unknown): string | null {
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

function normalizePick(
  pick: ExpressionPick,
  defs: ReadonlyMap<string, ExpressionDef>,
  nowMs: number,
  reducedMotion: boolean,
): NormalizedPick | null {
  const expression = pickExpressionName(pick.expression);
  const def = expression ? defs.get(expression) : undefined;
  if (expression && !def) return null;
  const intensity = clampUnit(pick.intensity, 1);
  const holdMs = sanitizeFadeMs(pick.holdMs);
  const fadeInMs = def ? sanitizeFadeMs(def.fadeInMs) : 0;
  return {
    def,
    cleanPick: { ...pick, expression, intensity, holdMs },
    intensity,
    fadeInMs,
    releaseAt: def ? computeReleaseAt(nowMs, fadeInMs, holdMs, reducedMotion) : null,
  };
}

/** One frame's inputs; `form` is the played mouth's round (0) to wide (1), absent from an older caller. */
export type PuppetFrame = { level: number; form?: number; reducedMotion: boolean; nowMs: number };

export class Live2DPuppet {
  private readonly defs: Map<string, ExpressionDef>;
  private layers: Layer[] = [];
  private worn: ExpressionPick | null = null;
  private releaseAt: number | null = null;
  private mouth = 0;
  private mouthTarget = 0;
  private form = 0;
  private formTarget = 0;
  private lastMs: number | null = null;

  constructor(defs: readonly ExpressionDef[], private readonly mouthParam: string | null, private readonly formParam: string | null = null) {
    this.defs = new Map(defs.map((def) => [def.name, def]));
  }

  /** The expression worn now (null at rest). */
  current(): string | null {
    return this.worn?.expression ?? null;
  }

  /** The mouth's opening as last written (0..1), for the portrait's `data-mouth`. */
  mouthOpen(): number {
    return this.mouth;
  }

  /** Wear a pick from now: the worn layer fades out, the new one fades in (instantly under reduced motion). */
  pick(pick: ExpressionPick, nowMs: number, reducedMotion: boolean): void {
    if (!Number.isFinite(nowMs)) return;
    const next = normalizePick(pick, this.defs, nowMs, reducedMotion);
    if (!next) return;
    if (this.isSameWorn(next, reducedMotion)) {
      this.releaseAt = next.releaseAt;
      return;
    }
    this.fadeOutLayers(nowMs, reducedMotion);
    if (next.def) {
      this.layers.push({ def: next.def, intensity: next.intensity, from: 0, to: 1, at: nowMs, fadeMs: reducedMotion ? 0 : next.fadeInMs });
    }
    this.worn = next.def ? next.cleanPick : null;
    this.releaseAt = next.releaseAt;
  }

  private isSameWorn(next: NormalizedPick, reducedMotion: boolean): boolean {
    if (!next.def) return this.worn === null && !reducedMotion;
    return this.worn?.expression === next.cleanPick.expression && this.worn.intensity === next.intensity;
  }

  private fadeOutLayers(nowMs: number, reducedMotion: boolean): void {
    this.layers = this.layers
      .map((layer) => ({
        ...layer,
        from: this.weightOf(layer, nowMs),
        to: 0,
        at: nowMs,
        fadeMs: reducedMotion ? 0 : sanitizeFadeMs(layer.def.fadeOutMs),
      }))
      .filter((layer) => layer.from > 0);
  }

  /** When a held pick lets go (performance ms), for the portrait's wake timer; null when none is held. */
  releaseDueAt(): number | null {
    return this.releaseAt;
  }

  private weightOf(layer: Layer, nowMs: number): number {
    if (!Number.isFinite(layer.fadeMs) || layer.fadeMs <= 0) return layer.to;
    return layer.from + (layer.to - layer.from) * easeSine((nowMs - layer.at) / layer.fadeMs);
  }

  /** Write this frame's expressions and mouth into the model. */
  apply(model: PuppetModel, frame: PuppetFrame): void {
    const { nowMs, reducedMotion } = frame;
    if (!Number.isFinite(nowMs)) return;
    this.releaseIfDue(nowMs, reducedMotion);
    const ids = new Set(model.parameterIds());
    this.applyExpressions(model, ids, nowMs);
    const dt = this.stepDt(nowMs);
    this.applyMouth(model, ids, frame.level, dt, reducedMotion);
    this.applyMouthForm(model, ids, frame.form, dt, reducedMotion);
  }

  private releaseIfDue(nowMs: number, reducedMotion: boolean): void {
    if (this.releaseAt !== null && nowMs >= this.releaseAt) {
      this.pick({ expression: null, intensity: 1, holdMs: 0, source: 'hold_elapsed' }, nowMs, reducedMotion);
    }
  }

  private applyExpressions(model: PuppetModel, ids: ReadonlySet<string>, nowMs: number): void {
    for (const layer of this.layers) {
      const w = this.weightOf(layer, nowMs) * layer.intensity;
      if (w <= 0) continue;
      for (const param of layer.def.params) {
        if (ids.has(param.id)) model.set(param.id, blendParam(model.get(param.id), param, w));
      }
    }
    this.layers = this.layers.filter((layer) => layer.to > 0 || this.weightOf(layer, nowMs) > 0);
  }

  private stepDt(nowMs: number): number {
    const dt = this.lastMs === null ? 0 : Math.min(MAX_STEP_MS, Math.max(0, nowMs - this.lastMs));
    this.lastMs = nowMs;
    return dt;
  }

  private applyMouth(model: PuppetModel, ids: ReadonlySet<string>, rawLevel: number, dt: number, reducedMotion: boolean): void {
    this.mouthTarget = clampUnit(rawLevel, 0);
    this.mouth = follow(this.mouth, this.mouthTarget, dt, reducedMotion);
    if (!this.mouthParam || !ids.has(this.mouthParam)) return;
    const currentMouth = model.get(this.mouthParam);
    model.set(this.mouthParam, Number.isFinite(currentMouth) ? Math.max(currentMouth, this.mouth) : this.mouth);
  }

  private applyMouthForm(model: PuppetModel, ids: ReadonlySet<string>, rawForm: number | undefined, dt: number, reducedMotion: boolean): void {
    // The form follows the played mouth while it is open (0.5 and a shut mouth: none of its own)
    const form = rawForm === undefined ? 0.5 : clampUnit(rawForm, 0.5);
    this.formTarget = this.mouthTarget >= FORM_OPEN_MIN ? (form - 0.5) * 2 * FORM_SHARE : 0;
    this.form = follow(this.form, this.formTarget, dt, reducedMotion, true);
    if (!this.formParam || !ids.has(this.formParam) || this.form === 0) return;
    const currentForm = model.get(this.formParam);
    const baseForm = Number.isFinite(currentForm) ? currentForm : 0;
    model.set(this.formParam, Math.min(1, Math.max(-1, baseForm + this.form)));
  }

  /** Nothing of the puppet's own moves at `nowMs`: no fade running and the mouth at its level. */
  settled(nowMs: number): boolean {
    if (!Number.isFinite(nowMs)) return false;
    const fading = this.layers.some((layer) => Number.isFinite(layer.fadeMs) && layer.fadeMs > 0 && nowMs - layer.at < layer.fadeMs);
    return !fading && Math.abs(this.mouthTarget - this.mouth) < MOUTH_SETTLED && Math.abs(this.formTarget - this.form) < MOUTH_SETTLED
      && (this.releaseAt === null || nowMs < this.releaseAt);
  }
}
