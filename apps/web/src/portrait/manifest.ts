/**
 * A persona's portrait as a manifest — the shape of giftuber's
 * manifest v1: a neutral base, per-mood idle and talk bases, up to seven
 * mouths ordered closed → wide, the blink frames, and eye/mouth crop regions
 * for generators and gates. One pure plan resolves what to draw, so a frame
 * set made by a generator (LivePortrait / FLOAT, attended) drops in beside
 * the committed sprites without a renderer change. It has an optional
 * `axes` frame lattice (mood × open × form × blink × gaze) and `resolveCell`,
 * the nearest-cell resolver every renderer calls; without the block it is the
 * v1 plan unchanged. It has an optional `clips` block (a whole-body
 * rig drawn as one animated clip per rig state, mirroring a Clawd theme.json)
 * and `resolveClipState`, the clip rig's resolver.
 */
import { RIG_SLEEP_AFTER_MS, stepRigClock, type RigClock, type RigInput, type RigOptions, type RigState } from '@voidfab/vulpine-voice-client/presentation';
import { hasUnsafeControlOrInvisible, isPlainObject, isUnsafeRelativePath, ownProp } from './webpSidecar';

type JsonValue = string | number | boolean | null | undefined | readonly JsonValue[] | { [key: string]: JsonValue };
type JsonRecord = Record<string, JsonValue>;

export const RIG_ROAM_AFTER_MS = 45_000;
const ROAM_CYCLES_PER_UNIT = 2;
const ROAM_CYCLE_DEFAULT_MS = 1_000;
const MAX_MOUTHS = 7;
const MAX_DIMENSION = 65_536;

export type PortraitRegion = { x: number; y: number; w: number; h: number };

export type PersonaPortraitManifest = {
  version: 1;
  id: string;
  canvas?: { w: number; h: number };
  neutral: string;
  moods?: Record<string, { idle: string; talk?: string }>;
  mouths: string[];
  blink?: { half?: string; shut?: string };
  regions?: { eyes?: PortraitRegion; mouth?: PortraitRegion };
  axes?: PortraitLattice;
  clips?: ClipSet;
  atlas?: PortraitAtlas;
};

export const LATTICE_AXES = ['mood', 'open', 'form', 'blink', 'gaze'] as const;

export type PortraitLattice = {
  mood: string[];
  open: number[];
  form: number[];
  blink: number[];
  gaze: number[];
  cells: Record<string, string>;
};

export type LatticeCell = { mood: string; open: number; form: number; blink: number; gaze: number };

export type AvatarRenderState = {
  mood?: string;
  mouth: number;
  blink: number;
  form?: number;
  gaze?: number;
};

export type AvatarRenderPlan = {
  src: string;
  mood: string;
  mouth: number;
  layer: 'base' | 'mouth' | 'mood' | 'blink';
};

function ownEntry<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return isPlainObject(record) && Object.hasOwn(record, key) ? record[key] : undefined;
}

function setOwn<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

function isPosFinite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function isNonNegFinite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function isValidDim(v: unknown): v is number {
  return isPosFinite(v) && v <= MAX_DIMENSION;
}

function safeManifestFrame(src: unknown): string {
  return typeof src === 'string' && src && !isUnsafeRelativePath(src) ? src : '';
}

function clampUnit(value: number | undefined, fallback: number, lo: number, hi: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(hi, Math.max(lo, value)) : fallback;
}

function resolveBlinkFrame(blink: PersonaPortraitManifest['blink'], level: number): string | null {
  if (!isPlainObject(blink)) return null;
  const shut = ownProp(blink, 'shut');
  const half = ownProp(blink, 'half');
  if (level >= 0.6) {
    const lid = shut ?? half;
    return lid ? safeManifestFrame(lid) : null;
  }
  return level >= 0.25 && half ? safeManifestFrame(half) : null;
}

function resolveMoodFrames(manifest: PersonaPortraitManifest, requested: string | undefined): { mood: string; idle?: unknown; talk?: unknown } {
  if (!requested || requested === 'neutral') return { mood: 'neutral' };
  const raw = ownEntry(manifest.moods, requested);
  if (!isPlainObject(raw)) return { mood: 'neutral' };
  return { mood: requested, idle: ownProp(raw, 'idle'), talk: ownProp(raw, 'talk') };
}

function resolveSpeechPlan(
  manifest: PersonaPortraitManifest,
  mouths: readonly string[],
  mouth: number,
  mood: string,
  idle: unknown,
  talk: unknown,
): AvatarRenderPlan {
  if (mouth === 0) return { src: safeManifestFrame(idle ?? manifest.neutral), mood, mouth, layer: mood !== 'neutral' ? 'mood' : 'base' };
  if (talk) return { src: safeManifestFrame(talk), mood, mouth, layer: 'mood' };
  return { src: safeManifestFrame(mouths[mouth - 1]), mood, mouth, layer: 'mouth' };
}

export function resolveAvatarRenderPlan(manifest: PersonaPortraitManifest, state: AvatarRenderState): AvatarRenderPlan {
  const { mood, idle, talk } = resolveMoodFrames(manifest, state.mood);
  const mouths = Array.isArray(manifest.mouths) ? manifest.mouths : [];
  const rawMouth = Number.isFinite(state.mouth) ? state.mouth : 0;
  const mouth = Math.max(0, Math.min(mouths.length, Math.round(rawMouth)));
  const blink = Number.isFinite(state.blink) ? state.blink : 0;
  const blinkSrc = resolveBlinkFrame(manifest.blink, blink);
  if (blinkSrc !== null) return { src: blinkSrc, mood, mouth, layer: 'blink' };
  return resolveSpeechPlan(manifest, mouths, mouth, mood, idle, talk);
}

export function cellKey(cell: LatticeCell): string {
  return LATTICE_AXES.map((axis) => String(cell[axis])).join('|');
}

const NUMERIC_AXES = ['open', 'form', 'blink', 'gaze'] as const;
const AXIS_RANGE: Record<(typeof NUMERIC_AXES)[number], [number, number]> = {
  open: [0, 1],
  form: [0, 1],
  blink: [0, 1],
  gaze: [-1, 1],
};
const TIE_EPSILON = 1e-9;

type IndexedCell = { src: string; values: number[]; index: number[] };

function axisList(lattice: object, axis: (typeof LATTICE_AXES)[number]): readonly unknown[] {
  const list = ownProp(lattice, axis);
  return Array.isArray(list) ? list : [];
}

function numericValuesFor(lattice: PortraitLattice, index: number[]): number[] | null {
  const values: number[] = [];
  for (let i = 0; i < NUMERIC_AXES.length; i += 1) {
    const val = axisList(lattice, NUMERIC_AXES[i]!)[index[i + 1]!];
    if (typeof val !== 'number' || !Number.isFinite(val)) return null;
    values.push(val);
  }
  return values;
}

function indexedCells(lattice: PortraitLattice): IndexedCell[] {
  const cells = ownProp(lattice, 'cells');
  if (!isPlainObject(cells)) return [];
  const out: IndexedCell[] = [];
  for (const [key, src] of Object.entries(cells)) {
    const parts = key.split('|');
    if (parts.length !== LATTICE_AXES.length || typeof src !== 'string' || !src) continue;
    const index = LATTICE_AXES.map((axis, i) => axisList(lattice, axis).map(String).indexOf(parts[i]!));
    if (index.some((i) => i < 0)) continue;
    const values = numericValuesFor(lattice, index);
    if (values) out.push({ src, index, values });
  }
  return out;
}

function pickLatticeMood(lattice: PortraitLattice, cells: IndexedCell[], requested: string | undefined): number {
  const moods = axisList(lattice, 'mood');
  const hasCells = (i: number) => i >= 0 && cells.some((c) => c.index[0] === i);
  const direct = requested === undefined ? -1 : moods.indexOf(requested);
  if (hasCells(direct)) return direct;
  const fallback = moods.indexOf('neutral');
  if (hasCells(fallback)) return fallback;
  return moods.findIndex((_, i) => hasCells(i));
}

function targetLatticeValues(lattice: PortraitLattice, state: AvatarRenderState): number[] {
  const openAxis = axisList(lattice, 'open');
  const rawMouth = Number.isFinite(state.mouth) ? state.mouth : 0;
  const openAt = Math.max(0, Math.min(openAxis.length - 1, Math.round(rawMouth)));
  const rawOpen = openAxis[openAt];
  const openVal = typeof rawOpen === 'number' && Number.isFinite(rawOpen) ? rawOpen : 0;
  return [openVal, clampUnit(state.form, 0.5, 0, 1), clampUnit(state.blink, 0, 0, 1), clampUnit(state.gaze, 0, -1, 1)];
}

function isCloserCell(distance: number, bestDistance: number, cell: IndexedCell, best: IndexedCell | undefined): boolean {
  if (distance < bestDistance - TIE_EPSILON) return true;
  return distance <= bestDistance + TIE_EPSILON && Boolean(best) && lowerIndex(cell.index, best!.index);
}

function nearestCell(cells: readonly IndexedCell[], mood: number, want: readonly number[]): IndexedCell | undefined {
  let best: IndexedCell | undefined;
  let bestDistance = Infinity;
  for (const cell of cells) {
    if (cell.index[0] !== mood) continue;
    const distance = cell.values.reduce((sum, v, i) => sum + (v - want[i]!) ** 2, 0);
    if (isCloserCell(distance, bestDistance, cell, best)) {
      best = cell;
      bestDistance = Math.min(distance, bestDistance);
    }
  }
  return best;
}

export function resolveCell(manifest: PersonaPortraitManifest, state: AvatarRenderState): string {
  const lattice = manifest.axes;
  const cells = lattice && isPlainObject(lattice) ? indexedCells(lattice) : [];
  if (!lattice || !cells.length) return resolveAvatarRenderPlan(manifest, state).src;
  const mood = pickLatticeMood(lattice, cells, state.mood ?? 'neutral');
  const best = nearestCell(cells, mood, targetLatticeValues(lattice, state));
  return best ? safeManifestFrame(best.src) : resolveAvatarRenderPlan(manifest, state).src;
}

function lowerIndex(a: number[], b: number[]): boolean {
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i]! < b[i]!;
  return false;
}

function moodAxisValueProblem(v: unknown): string | null {
  if (typeof v !== 'string' || !v || v.includes('|') || hasUnsafeControlOrInvisible(v)) {
    return `axis mood has a bad name (${String(v)})`;
  }
  return null;
}

function numericAxisValueProblem(axis: (typeof NUMERIC_AXES)[number], v: unknown): string | null {
  const [lo, hi] = AXIS_RANGE[axis];
  const inRange = typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
  return inRange ? null : `axis ${axis} has a cell outside ${lo}..${hi} (${String(v)})`;
}

function cellValueProblem(axis: (typeof LATTICE_AXES)[number], v: unknown): string | null {
  return axis === 'mood' ? moodAxisValueProblem(v) : numericAxisValueProblem(axis, v);
}

function axisProblems(lattice: object, axis: (typeof LATTICE_AXES)[number]): string[] {
  const list = axisList(lattice, axis);
  if (!list.length) return [`axis ${axis} lists no cells`];
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const v of list) {
    const key = String(v);
    if (seen.has(key)) problems.push(`axis ${axis} repeats a cell (${key})`);
    seen.add(key);
    const problem = cellValueProblem(axis, v);
    if (problem) problems.push(problem);
  }
  return problems;
}

function framePathProblem(label: string, value: unknown, missingMsg: string): string | null {
  if (typeof value !== 'string' || !value) return missingMsg;
  if (isUnsafeRelativePath(value)) return `${label} must be relative to the rig folder (${value})`;
  return null;
}

function cellProblems(lattice: object, key: string, src: unknown): string[] {
  const parts = key.split('|');
  if (parts.length !== LATTICE_AXES.length) return [`cell ${key} is not a ${LATTICE_AXES.length}-axis tuple`];
  const problems = LATTICE_AXES.flatMap((axis, i) =>
    axisList(lattice, axis).map(String).includes(parts[i]!) ? [] : [`cell ${key} has ${axis} ${parts[i]}, not on the axis`],
  );
  const srcProblem = framePathProblem(`cell ${key} frame`, src, `cell ${key} has no frame`);
  if (srcProblem) problems.push(srcProblem);
  return problems;
}

function latticeProblems(lattice: unknown): string[] {
  if (!isPlainObject(lattice)) return ['axes must be an object'];
  const known: readonly string[] = [...LATTICE_AXES, 'cells'];
  const problems = Object.keys(lattice).filter((k) => !known.includes(k)).map((k) => `axes has an unknown key ${k}`);
  for (const axis of LATTICE_AXES) problems.push(...axisProblems(lattice, axis));
  const rawCells = ownProp(lattice, 'cells');
  const cells = isPlainObject(rawCells) ? Object.entries(rawCells) : [];
  if (!cells.length) problems.push('axes has no cells');
  for (const [key, src] of cells) problems.push(...cellProblems(lattice, key, src));
  return problems;
}

function mouthProblems(mouths: unknown): string[] {
  if (!Array.isArray(mouths)) return ['mouths must be a list'];
  if (mouths.length > MAX_MOUTHS) return [`at most ${MAX_MOUTHS} mouths (got ${mouths.length})`];
  const problems: string[] = [];
  if (mouths.some((m) => typeof m !== 'string' || !m)) problems.push('a mouth frame is empty');
  for (const [i, m] of mouths.entries()) {
    if (typeof m === 'string' && m && isUnsafeRelativePath(m)) {
      problems.push(`mouth ${i} frame must be relative to the rig folder (${m})`);
    }
  }
  return problems;
}

function blinkProblems(blink: unknown): string[] {
  if (blink === undefined) return [];
  if (!isPlainObject(blink)) return ['blink must be an object'];
  const problems: string[] = [];
  for (const key of ['half', 'shut'] as const) {
    const frame = ownProp(blink, key);
    if (frame === undefined) continue;
    const problem = framePathProblem(`blink ${key} frame`, frame, `blink ${key} frame is empty`);
    if (problem) problems.push(problem);
  }
  return problems;
}

function validCanvasDims(canvas: unknown): { w: number; h: number } | null {
  if (!isPlainObject(canvas)) return null;
  const w = ownProp(canvas, 'w');
  const h = ownProp(canvas, 'h');
  return isValidDim(w) && isValidDim(h) ? { w, h } : null;
}

function isValidOrigin(v: unknown): v is number {
  return isNonNegFinite(v) && v <= MAX_DIMENSION;
}

function regionBoundsProblem(name: string, x: unknown, y: unknown, w: number, h: number, canvas: { w: number; h: number } | null): string | null {
  const coordsOk = isValidOrigin(x) && isValidOrigin(y);
  if (!canvas) return coordsOk ? null : `region ${name} has invalid coordinates`;
  if (!coordsOk || x + w > canvas.w || y + h > canvas.h) {
    return `region ${name} lies outside the ${canvas.w}×${canvas.h} canvas`;
  }
  return null;
}

function regionProblem(name: string, r: unknown, canvas: { w: number; h: number } | null): string | null {
  if (r === undefined) return null;
  if (!isPlainObject(r)) return `region ${name} is empty`;
  const w = ownProp(r, 'w');
  const h = ownProp(r, 'h');
  if (!isValidDim(w) || !isValidDim(h)) return `region ${name} is empty`;
  return regionBoundsProblem(name, ownProp(r, 'x'), ownProp(r, 'y'), w, h, canvas);
}

function canvasAndRegionProblems(manifest: PersonaPortraitManifest): string[] {
  const problems: string[] = [];
  const rawCanvas = ownProp(manifest, 'canvas');
  const canvas = validCanvasDims(rawCanvas);
  if (rawCanvas !== undefined && !canvas) problems.push('canvas must have positive finite dimensions');
  const rawRegions = ownProp(manifest, 'regions');
  if (rawRegions === undefined) return problems;
  if (!isPlainObject(rawRegions)) return [...problems, 'regions must be an object'];
  for (const [name, r] of Object.entries(rawRegions)) {
    const problem = regionProblem(name, r, canvas);
    if (problem) problems.push(problem);
  }
  return problems;
}

function idProblems(id: unknown): string[] {
  if (typeof id !== 'string' || !id.trim()) return ['id is missing'];
  if (hasUnsafeControlOrInvisible(id)) return ['id contains unsafe characters'];
  return [];
}

function moodEntryProblems(name: string, frames: unknown): string[] {
  const problems: string[] = [];
  if (hasUnsafeControlOrInvisible(name)) problems.push(`mood ${name} has an unsafe name`);
  if (!isPlainObject(frames)) return [...problems, `mood ${name} has no idle frame`];
  const idleProblem = framePathProblem(`mood ${name} idle frame`, ownProp(frames, 'idle'), `mood ${name} has no idle frame`);
  if (idleProblem) problems.push(idleProblem);
  const talk = ownProp(frames, 'talk');
  if (talk !== undefined) {
    const talkProblem = framePathProblem(`mood ${name} talk frame`, talk, `mood ${name} talk frame is empty`);
    if (talkProblem) problems.push(talkProblem);
  }
  return problems;
}

function moodsProblems(moods: unknown): string[] {
  if (moods === undefined) return [];
  if (!isPlainObject(moods)) return ['moods must be an object'];
  return Object.entries(moods).flatMap(([name, frames]) => moodEntryProblems(name, frames));
}

function optionalRigProblems(manifest: PersonaPortraitManifest): string[] {
  const problems: string[] = [];
  const axes = ownProp(manifest, 'axes');
  const clips = ownProp(manifest, 'clips');
  const atlas = ownProp(manifest, 'atlas');
  if (axes !== undefined) problems.push(...latticeProblems(axes));
  if (clips !== undefined) problems.push(...clipSetProblems(clips));
  if (atlas !== undefined) problems.push(...atlasProblems(atlas));
  return problems;
}

export function validatePortraitManifest(manifest: PersonaPortraitManifest): string[] {
  if (!isPlainObject(manifest)) return ['manifest must be an object'];
  const problems: string[] = [];
  if (ownProp(manifest, 'version') !== 1) problems.push('version must be 1');
  problems.push(...idProblems(ownProp(manifest, 'id')));
  const neutralProblem = framePathProblem('neutral frame', ownProp(manifest, 'neutral'), 'neutral frame is missing');
  if (neutralProblem) problems.push(neutralProblem);
  problems.push(...mouthProblems(ownProp(manifest, 'mouths')));
  problems.push(...moodsProblems(ownProp(manifest, 'moods')));
  problems.push(...blinkProblems(ownProp(manifest, 'blink')));
  problems.push(...canvasAndRegionProblems(manifest));
  problems.push(...optionalRigProblems(manifest));
  return problems;
}

export function manifestFromFaceSet(
  id: string,
  set: { base: string; mouth1: string; mouth2: string; eyes1?: string; eyes2?: string },
): PersonaPortraitManifest {
  const blink = set.eyes1 || set.eyes2 ? { ...(set.eyes1 ? { shut: set.eyes1 } : {}), ...(set.eyes2 ? { half: set.eyes2 } : {}) } : undefined;
  return { version: 1, id, neutral: set.base, mouths: [set.mouth1, set.mouth2], ...(blink ? { blink } : {}) };
}

// ---------------------------------------------------------------------------
// The clip rig

export type ClipEntry = {
  file: string;
  loop: boolean;
  durationMs?: number;
};

export type ClipSet = {
  states: Record<string, ClipEntry>;
  fallbacks?: Record<string, string>;
  timings?: { minDisplayMs?: Record<string, number>; autoReturnMs?: Record<string, number> };
  layout?: { contentBox: { x: number; y: number; width: number; height: number }; centerX: number; baselineY: number };
  reactions?: Record<string, ClipEntry>;
  sleepAfterMs?: number;
  roamAfterMs?: number;
};

const MAX_FALLBACK_HOPS = 3;
const ONE_SHOT_STATES = ['waking', 'attention', 'notification', 'error'] as const;

export function clipFor(set: ClipSet, state: string): ClipEntry | null {
  let name = state;
  for (let hop = 0; hop <= MAX_FALLBACK_HOPS; hop += 1) {
    const own = ownEntry(set.states, name);
    if (own) return own;
    const next = ownEntry(set.fallbacks, name);
    if (!next) break;
    name = next;
  }
  return ownEntry(set.states, 'idle') ?? null;
}

function clipRoam(set: ClipSet): RigOptions['roam'] {
  const roam = ownEntry(set.states, 'roam');
  const afterMs = set.roamAfterMs ?? RIG_ROAM_AFTER_MS;
  if (!roam || !roam.loop || !isPosFinite(afterMs)) return undefined;
  const cycleMs = isPosFinite(roam.durationMs) ? roam.durationMs : ROAM_CYCLE_DEFAULT_MS;
  return { afterMs, unitMs: cycleMs * ROAM_CYCLES_PER_UNIT };
}

function positiveOrZero(v: unknown): number {
  return isPosFinite(v) ? v : 0;
}

function nonNegOrZero(v: unknown): number {
  return isNonNegFinite(v) ? v : 0;
}

function oneShotDurationMs(set: ClipSet, shot: (typeof ONE_SHOT_STATES)[number]): number {
  const clip = clipFor(set, shot);
  if (!clip || clip.loop) return 0;
  const autoReturn = ownProp(ownProp(set.timings, 'autoReturnMs'), shot);
  const ms = positiveOrZero(autoReturn ?? clip.durationMs);
  if (ms <= 0) return 0;
  return Math.max(ms, nonNegOrZero(ownProp(ownProp(set.timings, 'minDisplayMs'), shot)));
}

export function clipRigOptions(set: ClipSet): RigOptions {
  const oneShotMs: RigOptions['oneShotMs'] = {};
  for (const shot of ONE_SHOT_STATES) {
    const ms = oneShotDurationMs(set, shot);
    if (ms > 0) oneShotMs[shot] = ms;
  }
  const roam = clipRoam(set);
  const sleepAfterMs = isNonNegFinite(set.sleepAfterMs) ? set.sleepAfterMs : RIG_SLEEP_AFTER_MS;
  return { oneShotMs, sleepAfterMs, ...(roam ? { roam } : {}) };
}

export type ClipPlan = {
  state: RigState;
  clip: ClipEntry | null;
  startedAt: number;
  oneShotUntil: number;
  clock: RigClock;
};

export function resolveClipState(manifest: PersonaPortraitManifest, input: RigInput, clock: RigClock, nowMs: number): ClipPlan {
  const set = manifest.clips;
  const next = stepRigClock(clock, input, nowMs, set ? clipRigOptions(set) : { oneShotMs: {}, sleepAfterMs: 0 });
  return { state: next.state, clip: set ? clipFor(set, next.state) : null, startedAt: next.startedAt, oneShotUntil: next.oneShotUntil, clock: next };
}

function clipEntryProblems(where: string, clip: unknown): string[] {
  const file = ownProp(clip, 'file');
  if (typeof file !== 'string' || !file) return [`${where} has no file`];
  const problems: string[] = [];
  if (isUnsafeRelativePath(file)) {
    problems.push(`${where} file must be relative to the rig folder (${file})`);
  }
  const durationMs = ownProp(clip, 'durationMs');
  if (durationMs !== undefined && !isNonNegFinite(durationMs)) problems.push(`${where} has a bad duration`);
  return problems;
}

function fallbackProblem(states: object, fallbacks: object, name: string): string | null {
  const raw = ownProp(fallbacks, name);
  if (typeof raw !== 'string' || !raw) return `fallback ${name} reaches no clip within ${MAX_FALLBACK_HOPS} hops`;
  const seen = new Set([name]);
  let at = raw;
  for (let hop = 1; !Object.hasOwn(states, at); hop += 1) {
    if (seen.has(at)) return `fallback ${name} loops`;
    const next = ownProp(fallbacks, at);
    if (typeof next !== 'string' || !next || hop >= MAX_FALLBACK_HOPS) {
      return `fallback ${name} reaches no clip within ${MAX_FALLBACK_HOPS} hops`;
    }
    seen.add(at);
    at = next;
  }
  return null;
}

function clipStateProblems(set: object, name: string, clip: unknown): string[] {
  const problems = clipEntryProblems(`clip ${name}`, clip);
  if (!isPlainObject(clip) || ownProp(clip, 'loop') === true) return problems;
  const duration = ownProp(clip, 'durationMs');
  const autoReturn = ownProp(ownProp(ownProp(set, 'timings'), 'autoReturnMs'), name);
  if (!isPosFinite(duration) && !isPosFinite(autoReturn)) problems.push(`clip ${name} plays once but has no duration`);
  return problems;
}

function clipFallbacksProblems(states: object, raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!isPlainObject(raw)) return ['clips fallbacks must be an object'];
  const problems: string[] = [];
  for (const name of Object.keys(raw)) {
    const problem = fallbackProblem(states, raw, name);
    if (problem) problems.push(problem);
  }
  return problems;
}

function clipReactionsProblems(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!isPlainObject(raw)) return ['clips reactions must be an object'];
  return Object.entries(raw).flatMap(([name, clip]) => clipEntryProblems(`reaction ${name}`, clip));
}

function clipSetProblems(set: unknown): string[] {
  if (!isPlainObject(set)) return ['clips must be an object'];
  const rawStates = ownProp(set, 'states');
  if (!isPlainObject(rawStates)) return ['clips has no states'];
  const states = Object.entries(rawStates);
  if (!states.length) return ['clips has no states'];
  const problems: string[] = [];
  if (!Object.hasOwn(rawStates, 'idle')) problems.push('clips has no idle state');
  for (const [name, clip] of states) problems.push(...clipStateProblems(set, name, clip));
  problems.push(...clipFallbacksProblems(rawStates, ownProp(set, 'fallbacks')));
  problems.push(...clipReactionsProblems(ownProp(set, 'reactions')));
  return problems;
}

export type ClawdTheme = {
  name?: unknown;
  viewBox?: { width?: unknown; height?: unknown };
  states?: JsonRecord;
  timings?: { wakeDuration?: unknown; minDisplay?: JsonRecord; autoReturn?: JsonRecord };
  layout?: { contentBox?: { x?: unknown; y?: unknown; width?: unknown; height?: unknown }; centerX?: unknown; baselineY?: unknown };
  reactions?: Record<string, { file?: unknown; files?: unknown; duration?: unknown } | undefined>;
};

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

function msTable(table: unknown, requirePositive: boolean): Record<string, number> | undefined {
  if (!isPlainObject(table)) return undefined;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(table)) {
    const valid = requirePositive ? isPosFinite(v) : isNonNegFinite(v);
    if (valid) setOwn(out, k, v);
  }
  return Object.keys(out).length ? out : undefined;
}

function themeAssetFile(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw || isUnsafeRelativePath(raw)) return null;
  const rel = raw.replace(/^ +| +$/g, '').replace(/^\.\//, '');
  if (!rel || rel.split('/').some((part) => part === '' || part === '.' || part === '..')) return null;
  return `assets/${rel}`;
}

function themeFallbackTarget(value: unknown): string | null {
  const target = ownProp(value, 'fallbackTo');
  if (typeof target !== 'string' || !target.trim() || hasUnsafeControlOrInvisible(target)) return null;
  return target;
}

function themeStateClip(
  name: string,
  files: readonly unknown[],
  autoReturnMs: Record<string, number> | undefined,
  wakeMs: number | undefined,
): ClipEntry | null {
  const file = themeAssetFile(files[0]);
  if (!file) return null;
  const once = ownEntry(autoReturnMs, name) ?? (name === 'waking' ? wakeMs : undefined);
  return { file, loop: once === undefined, ...(once !== undefined ? { durationMs: once } : {}) };
}

function addThemeState(
  states: Record<string, ClipEntry>,
  fallbacks: Record<string, string>,
  name: string,
  value: unknown,
  autoReturnMs: Record<string, number> | undefined,
  wakeMs: number | undefined,
): void {
  if (Array.isArray(value)) {
    const clip = themeStateClip(name, value, autoReturnMs, wakeMs);
    if (clip) setOwn(states, name, clip);
    return;
  }
  const target = themeFallbackTarget(value);
  if (target) setOwn(fallbacks, name, target);
}

function themeStates(theme: ClawdTheme, autoReturnMs: Record<string, number> | undefined): { states: Record<string, ClipEntry>; fallbacks: Record<string, string> } {
  const rawWake = ownProp(ownProp(theme, 'timings'), 'wakeDuration');
  const wakeMs = isPosFinite(rawWake) ? rawWake : undefined;
  const states: Record<string, ClipEntry> = {};
  const fallbacks: Record<string, string> = {};
  const rawStates = ownProp(theme, 'states');
  if (!isPlainObject(rawStates)) return { states, fallbacks };
  for (const [name, value] of Object.entries(rawStates)) {
    addThemeState(states, fallbacks, name, value, autoReturnMs, wakeMs);
  }
  return { states, fallbacks };
}

function reactionAssetPath(r: unknown): string | null {
  const direct = ownProp(r, 'file');
  if (typeof direct === 'string') return themeAssetFile(direct);
  const files = ownProp(r, 'files');
  return Array.isArray(files) ? themeAssetFile(files[0]) : null;
}

function themeReactions(theme: ClawdTheme): Record<string, ClipEntry> {
  const reactions: Record<string, ClipEntry> = {};
  const raw = ownProp(theme, 'reactions');
  if (!isPlainObject(raw)) return reactions;
  for (const [name, r] of Object.entries(raw)) {
    const file = reactionAssetPath(r);
    if (!file) continue;
    const rawDuration = ownProp(r, 'duration');
    const ms = isNonNegFinite(rawDuration) ? rawDuration : undefined;
    setOwn(reactions, name, { file, loop: false, ...(ms !== undefined ? { durationMs: ms } : {}) });
  }
  return reactions;
}

function themeLayout(theme: ClawdTheme): ClipSet['layout'] {
  const layout = ownProp(theme, 'layout');
  const box = ownProp(layout, 'contentBox');
  const x = num(ownProp(box, 'x'));
  const y = num(ownProp(box, 'y'));
  const width = ownProp(box, 'width');
  const height = ownProp(box, 'height');
  if (x === undefined || y === undefined || !isValidDim(width) || !isValidDim(height)) return undefined;
  return {
    contentBox: { x, y, width, height },
    centerX: num(ownProp(layout, 'centerX')) ?? 0,
    baselineY: num(ownProp(layout, 'baselineY')) ?? 0,
  };
}

function themeTimings(theme: ClawdTheme): { autoReturnMs?: Record<string, number>; timings?: ClipSet['timings'] } {
  const raw = ownProp(theme, 'timings');
  const autoReturnMs = msTable(ownProp(raw, 'autoReturn'), true);
  const minDisplayMs = msTable(ownProp(raw, 'minDisplay'), false);
  if (!autoReturnMs && !minDisplayMs) return {};
  return {
    autoReturnMs,
    timings: { ...(minDisplayMs ? { minDisplayMs } : {}), ...(autoReturnMs ? { autoReturnMs } : {}) },
  };
}

function themeCanvas(theme: ClawdTheme): { w: number; h: number } | undefined {
  const vb = ownProp(theme, 'viewBox');
  const w = ownProp(vb, 'width');
  const h = ownProp(vb, 'height');
  return isValidDim(w) && isValidDim(h) ? { w, h } : undefined;
}

function themeId(theme: ClawdTheme): string {
  const raw = ownProp(theme, 'name');
  return typeof raw === 'string' && raw.trim() && !hasUnsafeControlOrInvisible(raw) ? raw : 'clip-rig';
}

function buildThemeClips(
  states: Record<string, ClipEntry>,
  fallbacks: Record<string, string>,
  timings: ClipSet['timings'],
  layout: ClipSet['layout'],
  reactions: Record<string, ClipEntry>,
): ClipSet {
  return {
    states,
    ...(Object.keys(fallbacks).length ? { fallbacks } : {}),
    ...(timings ? { timings } : {}),
    ...(layout ? { layout } : {}),
    ...(Object.keys(reactions).length ? { reactions } : {}),
  };
}

export function manifestFromClawdTheme(theme: ClawdTheme): PersonaPortraitManifest {
  const safeTheme: ClawdTheme = isPlainObject(theme) ? theme : {};
  const { autoReturnMs, timings } = themeTimings(safeTheme);
  const { states, fallbacks } = themeStates(safeTheme, autoReturnMs);
  const canvas = themeCanvas(safeTheme);
  const clips = buildThemeClips(states, fallbacks, timings, themeLayout(safeTheme), themeReactions(safeTheme));
  return {
    version: 1,
    id: themeId(safeTheme),
    ...(canvas ? { canvas } : {}),
    neutral: ownEntry(states, 'idle')?.file ?? '',
    mouths: [],
    clips,
  };
}

// ---------------------------------------------------------------------------
// Grid sprite-sheet atlas

export type AtlasCell = { row: number; col: number };

export type AtlasStateEntry = {
  row: number;
  frames: number;
  durationMs: number;
  loop?: boolean;
  iterations?: number;
};

export type PortraitAtlas = {
  sheet: string;
  frameWidth: number;
  frameHeight: number;
  columns: number;
  rows: number;
  neutral: AtlasCell;
  states: Record<string, AtlasStateEntry>;
  gaze?: { rows: readonly [number, number] };
};

export type AtlasFrameQuery = {
  state?: string;
  tMs: number;
  gaze?: { x: number; y: number } | null;
};

const ATLAS_WORKING = new Set(['working', 'running', 'editing', 'testing', 'home']);
const ATLAS_REVIEW = new Set(['searching', 'asking']);

function runningActivityState(activity: string | null | undefined): string | null {
  if (!activity) return null;
  if (ATLAS_WORKING.has(activity)) return 'running';
  return ATLAS_REVIEW.has(activity) ? 'review' : null;
}

export function atlasStateFor(input: RigInput, greeting = false): string {
  if (input.activity === 'approval_wait') return 'waiting';
  if (input.outcome === 'error') return 'failed';
  if (input.outcome === 'success') return 'jumping';
  if (input.outcome === 'running') {
    const mapped = runningActivityState(input.activity);
    if (mapped) return mapped;
  }
  if (input.phase === 'thinking') return 'review';
  return greeting ? 'waving' : 'idle';
}

function safeGridDim(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 1 ? Math.trunc(v) : 1;
}

function clampCoord(v: unknown, limit: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : 0;
  return Math.max(0, Math.min(Math.max(0, limit - 1), n));
}

function clampCell(cell: unknown, rows: number, columns: number): AtlasCell {
  return {
    row: clampCoord(ownProp(cell, 'row'), rows),
    col: clampCoord(ownProp(cell, 'col'), columns),
  };
}

function atlasGazeCell(atlas: PortraitAtlas, gaze: { x: number; y: number }, rows: number, cols: number): AtlasCell | null {
  const gazeRows = ownProp(ownProp(atlas, 'gaze'), 'rows');
  if (!Array.isArray(gazeRows) || gazeRows.length < 2) return null;
  const gx = clampUnit(gaze.x, 0, -1, 1);
  const gy = clampUnit(gaze.y, 0, -1, 1);
  if (Math.hypot(gx, gy) < 0.25) return null;
  const total = cols * 2;
  const norm = ((Math.atan2(-gy, gx) / (Math.PI * 2)) + 1) % 1;
  const index = Math.floor(norm * total) % total;
  const row = index < cols ? gazeRows[0] : gazeRows[1];
  return clampCell({ row, col: index % cols }, rows, cols);
}

function atlasEntryLoops(entry: AtlasStateEntry, iters: number | undefined): boolean {
  const loopFlag = ownProp(entry, 'loop');
  return loopFlag === true || (loopFlag !== false && iters === undefined);
}

function atlasFrameCol(entry: AtlasStateEntry, cols: number, tMs: number): number | null {
  const frames = Math.max(1, Math.min(cols, safeGridDim(ownProp(entry, 'frames'))));
  const rawDuration = ownProp(entry, 'durationMs');
  const duration = isPosFinite(rawDuration) ? rawDuration : 1;
  const t = isPosFinite(tMs) ? tMs : 0;
  const rawIters = ownProp(entry, 'iterations');
  const iters = isPosFinite(rawIters) ? rawIters : undefined;
  if (!atlasEntryLoops(entry, iters) && t >= duration * (iters ?? 1)) return null;
  return Math.min(frames - 1, Math.floor(((t % duration) / duration) * frames));
}

export function resolveAtlasFrame(manifest: PersonaPortraitManifest, query: AtlasFrameQuery): AtlasCell {
  const atlas = manifest.atlas;
  if (!isPlainObject(atlas)) return { row: 0, col: 0 };
  const rows = safeGridDim(ownProp(atlas, 'rows'));
  const cols = safeGridDim(ownProp(atlas, 'columns'));
  const neutral = clampCell(ownProp(atlas, 'neutral'), rows, cols);
  const stateName = query.state ?? 'idle';
  if (stateName === 'idle' && query.gaze) {
    const looked = atlasGazeCell(atlas, query.gaze, rows, cols);
    if (looked) return looked;
  }
  const entry = ownEntry(atlas.states, stateName);
  if (!isPlainObject(entry)) return neutral;
  const col = atlasFrameCol(entry, cols, query.tMs);
  return col === null ? neutral : clampCell({ row: ownProp(entry, 'row'), col }, rows, cols);
}

function isPosInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= MAX_DIMENSION;
}

function isGridIndex(v: unknown, limit: number): boolean {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v < limit;
}

function atlasStateProblems(name: string, entry: unknown, rows: number, columns: number): string[] {
  if (!isPlainObject(entry)) return [`atlas state ${name} must be an object`];
  const problems: string[] = [];
  const row = ownProp(entry, 'row');
  const frames = ownProp(entry, 'frames');
  const durationMs = ownProp(entry, 'durationMs');
  const iterations = ownProp(entry, 'iterations');
  if (!isGridIndex(row, rows)) problems.push(`atlas state ${name} row is out of bounds`);
  if (!isPosInt(frames) || frames > columns) problems.push(`atlas state ${name} frames must be 1..${columns}`);
  if (!isPosFinite(durationMs)) problems.push(`atlas state ${name} has a bad duration`);
  if (iterations !== undefined && !isPosFinite(iterations)) problems.push(`atlas state ${name} has bad iterations`);
  return problems;
}

function atlasNeutralProblem(neutral: unknown, rows: number, cols: number): string | null {
  if (!isPlainObject(neutral)) return 'atlas neutral cell is out of bounds';
  return isGridIndex(ownProp(neutral, 'row'), rows) && isGridIndex(ownProp(neutral, 'col'), cols)
    ? null
    : 'atlas neutral cell is out of bounds';
}

function atlasGazeProblem(gaze: unknown, rows: number): string | null {
  if (gaze === undefined) return null;
  const gr = ownProp(gaze, 'rows');
  if (!Array.isArray(gr) || gr.length !== 2 || gr.some((r) => !isGridIndex(r, rows))) {
    return 'atlas gaze rows are out of bounds';
  }
  return null;
}

function atlasStatesProblems(rawStates: unknown, rows: number, cols: number): string[] {
  const states = isPlainObject(rawStates) ? Object.entries(rawStates) : [];
  if (!states.length) return ['atlas has no states'];
  return states.flatMap(([name, entry]) => atlasStateProblems(name, entry, rows, cols));
}

function atlasDimProblems(atlas: object): { problems: string[]; rows: number; cols: number } {
  const problems: string[] = [];
  const fw = ownProp(atlas, 'frameWidth');
  const fh = ownProp(atlas, 'frameHeight');
  const rawCols = ownProp(atlas, 'columns');
  const rawRows = ownProp(atlas, 'rows');
  if (!isPosInt(fw) || !isPosInt(fh)) problems.push('atlas frame dimensions must be positive integers');
  if (!isPosInt(rawCols) || !isPosInt(rawRows)) problems.push('atlas grid dimensions must be positive integers');
  return { problems, rows: isPosInt(rawRows) ? rawRows : 0, cols: isPosInt(rawCols) ? rawCols : 0 };
}

function atlasProblems(atlas: unknown): string[] {
  if (!isPlainObject(atlas)) return ['atlas must be an object'];
  const problems: string[] = [];
  const sheetProblem = framePathProblem('atlas sheet', ownProp(atlas, 'sheet'), 'atlas sheet is missing');
  if (sheetProblem) problems.push(sheetProblem);
  const dims = atlasDimProblems(atlas);
  problems.push(...dims.problems);
  const neutralProblem = atlasNeutralProblem(ownProp(atlas, 'neutral'), dims.rows, dims.cols);
  if (neutralProblem) problems.push(neutralProblem);
  problems.push(...atlasStatesProblems(ownProp(atlas, 'states'), dims.rows, dims.cols));
  const gazeProblem = atlasGazeProblem(ownProp(atlas, 'gaze'), dims.rows);
  if (gazeProblem) problems.push(gazeProblem);
  return problems;
}
