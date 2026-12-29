import type { RigInput } from '@voidfab/vulpine-voice-client/presentation';
import type { AvatarRequest } from './avatarRequest';
import { ownProp } from './webpSidecar';

export const FACS_MUSCLES = [
  'jaw_open',
  'lip_pucker',
  'lip_press',
  'lip_smile',
  'lip_frown',
  'brow_inner',
  'brow_outer',
  'brow_lower',
  'eye_blink',
  'eye_wide',
  'eye_squint',
  'cheek_raise',
] as const;

export type FacsMuscle = (typeof FACS_MUSCLES)[number];
export type FacsVector = Record<FacsMuscle, number>;

export const MATRIX_EXPRESSIONS = [
  'neutral',
  'happy',
  'tender',
  'wry',
  'thinking',
  'surprised',
  'alert',
  'sad',
  'sleepy',
  'focused',
] as const;

export type MatrixExpression = (typeof MATRIX_EXPRESSIONS)[number];

const EXPRESSION_SET: ReadonlySet<string> = new Set(MATRIX_EXPRESSIONS);
const MATRIX_COLS = 20;
const MATRIX_ROWS = 24;
const MAX_CANVAS_DIM = 4096;

const MATRIX_EXPRESSION_PRESETS: Readonly<Record<MatrixExpression, Partial<FacsVector>>> = {
  neutral: {},
  happy: { lip_smile: 0.85, cheek_raise: 0.7, eye_squint: 0.35, brow_outer: 0.25 },
  tender: { lip_smile: 0.55, brow_inner: 0.35, cheek_raise: 0.45, eye_squint: 0.2 },
  wry: { lip_smile: 0.45, lip_press: 0.3, brow_outer: 0.4, eye_squint: 0.3 },
  thinking: { brow_lower: 0.55, brow_inner: 0.3, lip_press: 0.45, eye_squint: 0.25 },
  surprised: { eye_wide: 0.9, brow_inner: 0.75, brow_outer: 0.8, jaw_open: 0.45 },
  alert: { eye_wide: 0.65, brow_outer: 0.55, lip_press: 0.35 },
  sad: { brow_inner: 0.75, lip_frown: 0.7, eye_blink: 0.25 },
  sleepy: { eye_blink: 0.85, brow_lower: 0.2, lip_press: 0.15 },
  focused: { brow_lower: 0.45, eye_squint: 0.4, lip_press: 0.35 },
};

function clamp01(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}

function clampSigned(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(-1, v)) : 0;
}

function isMatrixExpression(name: unknown): name is MatrixExpression {
  return typeof name === 'string' && EXPRESSION_SET.has(name);
}

function expressionFromAvatar(avatar: unknown): MatrixExpression | null {
  const clip = ownProp(avatar, 'clip');
  return isMatrixExpression(clip) ? clip : null;
}

function expressionFromActivityOutcome(outcome: unknown, activity: unknown): MatrixExpression | null {
  if (activity === 'approval_wait') return 'alert';
  if (outcome === 'error') return 'sad';
  if (outcome === 'success') return 'happy';
  return null;
}

function expressionFromPhaseOrRun(phase: unknown, outcome: unknown, activity: unknown): MatrixExpression {
  if (phase === 'thinking') return 'thinking';
  if (outcome === 'running' && typeof activity === 'string' && activity.trim().length > 0) return 'focused';
  if (phase === 'listening' || phase === 'armed') return 'alert';
  return 'neutral';
}

export function resolveMatrixExpression(input: RigInput, avatar?: AvatarRequest | null): MatrixExpression {
  const override = expressionFromAvatar(avatar);
  if (override) return override;
  const phase = ownProp(input, 'phase');
  if (phase === 'asleep') return 'sleepy';
  const outcome = ownProp(input, 'outcome');
  const activity = ownProp(input, 'activity');
  return expressionFromActivityOutcome(outcome, activity) ?? expressionFromPhaseOrRun(phase, outcome, activity);
}

export type MatrixMuscleQuery = {
  expression: MatrixExpression;
  mouthOpen: number;
  mouthForm?: number;
  blink: number;
};

function presetFor(expression: unknown): Partial<FacsVector> {
  if (isMatrixExpression(expression) && Object.hasOwn(MATRIX_EXPRESSION_PRESETS, expression)) {
    return MATRIX_EXPRESSION_PRESETS[expression];
  }
  return MATRIX_EXPRESSION_PRESETS.neutral;
}

function mouthFormMuscles(form: unknown): { pucker: number; smile: number } {
  if (typeof form !== 'number' || !Number.isFinite(form)) return { pucker: 0, smile: 0 };
  if (form < 0) return { pucker: clamp01(-form), smile: 0 };
  if (form < 0.5) return { pucker: clamp01((0.5 - form) * 2), smile: 0 };
  return { pucker: 0, smile: clamp01((form - 0.5) * 1.4) * 0.5 };
}

export function resolveMatrixMuscles(query: MatrixMuscleQuery): FacsVector {
  const preset = presetFor(ownProp(query, 'expression'));
  const open = clamp01(ownProp(query, 'mouthOpen'));
  const blink = clamp01(ownProp(query, 'blink'));
  const { pucker, smile } = mouthFormMuscles(ownProp(query, 'mouthForm'));
  return {
    jaw_open: Math.max(clamp01(preset.jaw_open), open),
    lip_pucker: Math.max(clamp01(preset.lip_pucker), pucker),
    lip_press: clamp01(preset.lip_press),
    lip_smile: Math.max(clamp01(preset.lip_smile), smile),
    lip_frown: clamp01(preset.lip_frown),
    brow_inner: clamp01(preset.brow_inner),
    brow_outer: clamp01(preset.brow_outer),
    brow_lower: clamp01(preset.brow_lower),
    eye_blink: Math.max(clamp01(preset.eye_blink), blink),
    eye_wide: clamp01(preset.eye_wide),
    eye_squint: clamp01(preset.eye_squint),
    cheek_raise: clamp01(preset.cheek_raise),
  };
}

export type MatrixDot = { col: number; row: number; intensity: number };

function sanitizeFacsVector(muscles: unknown): FacsVector {
  return {
    jaw_open: clamp01(ownProp(muscles, 'jaw_open')),
    lip_pucker: clamp01(ownProp(muscles, 'lip_pucker')),
    lip_press: clamp01(ownProp(muscles, 'lip_press')),
    lip_smile: clamp01(ownProp(muscles, 'lip_smile')),
    lip_frown: clamp01(ownProp(muscles, 'lip_frown')),
    brow_inner: clamp01(ownProp(muscles, 'brow_inner')),
    brow_outer: clamp01(ownProp(muscles, 'brow_outer')),
    brow_lower: clamp01(ownProp(muscles, 'brow_lower')),
    eye_blink: clamp01(ownProp(muscles, 'eye_blink')),
    eye_wide: clamp01(ownProp(muscles, 'eye_wide')),
    eye_squint: clamp01(ownProp(muscles, 'eye_squint')),
    cheek_raise: clamp01(ownProp(muscles, 'cheek_raise')),
  };
}

function isEarDot(ax: number, ny: number): boolean {
  return ax > 0.34 && ax < 0.74 && ny < -0.45 && ny > -0.95 && ny > -0.95 + Math.abs(ax - 0.54) * 2.2;
}

function browIntensity(ax: number, ny: number, m: FacsVector): number {
  const browY = -0.34
    - m.brow_inner * 0.08 * (1 - Math.min(1, ax * 1.6))
    - m.brow_outer * 0.08 * Math.min(1, ax * 1.4)
    + m.brow_lower * 0.08;
  return ax > 0.14 && ax < 0.52 && Math.abs(ny - browY) < 0.065 ? 0.72 : 0;
}

function eyeIntensity(ax: number, ny: number, m: FacsVector, gx: number, gy: number): number {
  const eyeCenterX = 0.28 + gx * 0.06;
  const eyeCenterY = -0.14 - gy * 0.05;
  const eyeRx = 0.13;
  const eyeRy = Math.max(0.025, 0.1 * (1 - m.eye_blink * 0.85 - m.eye_squint * 0.35 + m.eye_wide * 0.35));
  const eyeDist = Math.hypot((ax - eyeCenterX) / eyeRx, (ny - eyeCenterY) / eyeRy);
  return eyeDist <= 1 ? (m.eye_blink > 0.75 ? 0.55 : 0.98) : 0;
}

function cheekIntensity(ax: number, ny: number, m: FacsVector): number {
  if (m.cheek_raise <= 0.1) return 0;
  return Math.hypot((ax - 0.42) / 0.16, (ny - 0.12) / 0.1) <= 1 ? 0.35 + m.cheek_raise * 0.4 : 0;
}

function mouthIntensity(nx: number, ny: number, m: FacsVector): number {
  const mouthW = Math.max(0.11, 0.3 - m.lip_pucker * 0.14 + m.lip_smile * 0.06);
  const curve = (m.lip_frown - m.lip_smile) * 0.12 * (nx / mouthW) ** 2;
  const mouthY = 0.34 + curve;
  const mouthH = Math.max(0.035, 0.045 + m.jaw_open * 0.16 - m.lip_press * 0.02);
  return Math.abs(nx) <= mouthW && Math.abs(ny - mouthY) <= mouthH ? 0.75 + m.jaw_open * 0.25 : 0;
}

function dotFeatureIntensity(nx: number, ny: number, m: FacsVector, gx: number, gy: number): number {
  const ax = Math.abs(nx);
  const earHit = isEarDot(ax, ny);
  if (Math.hypot(nx / 0.78, (ny - 0.04) / 0.84) > 1 && !earHit) return 0;
  return clamp01(Math.max(
    earHit ? 0.32 : 0.16,
    browIntensity(ax, ny, m),
    eyeIntensity(ax, ny, m, gx, gy),
    cheekIntensity(ax, ny, m),
    mouthIntensity(nx, ny, m),
  ));
}

function clampGridDim(value: unknown, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.max(4, Math.min(48, n));
}

export function sampleMatrixDots(
  muscles: FacsVector,
  gaze: { x: number; y: number },
  cols = MATRIX_COLS,
  rows = MATRIX_ROWS,
): MatrixDot[] {
  const cleanMuscles = sanitizeFacsVector(muscles);
  const c = clampGridDim(cols, MATRIX_COLS);
  const r = clampGridDim(rows, MATRIX_ROWS);
  const gx = clampSigned(ownProp(gaze, 'x'));
  const gy = clampSigned(ownProp(gaze, 'y'));
  const out: MatrixDot[] = [];
  for (let row = 0; row < r; row += 1) {
    const ny = (row / (r - 1)) * 2 - 1;
    for (let col = 0; col < c; col += 1) {
      const nx = (col / (c - 1)) * 2 - 1;
      const intensity = dotFeatureIntensity(nx, ny, cleanMuscles, gx, gy);
      if (intensity > 0) out.push({ col, row, intensity });
    }
  }
  return out;
}

function clampCanvasDim(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(MAX_CANVAS_DIM, Math.max(1, value));
}

export function drawMatrixFace(
  ctx: CanvasRenderingContext2D,
  muscles: FacsVector,
  gaze: { x: number; y: number },
  width: number,
  height: number,
): void {
  if (!ctx || typeof ctx !== 'object') return;
  const w = clampCanvasDim(width, 160);
  const h = clampCanvasDim(height, 192);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#03100a';
  ctx.fillRect(0, 0, w, h);
  const cellW = w / MATRIX_COLS;
  const cellH = h / MATRIX_ROWS;
  const maxR = Math.min(cellW, cellH) * 0.42;
  for (const dot of sampleMatrixDots(muscles, gaze, MATRIX_COLS, MATRIX_ROWS)) {
    const radius = Math.max(0.8, maxR * (0.35 + dot.intensity * 0.65));
    ctx.fillStyle = `rgba(115, 224, 148, ${dot.intensity.toFixed(2)})`;
    ctx.beginPath();
    ctx.arc((dot.col + 0.5) * cellW, (dot.row + 0.5) * cellH, radius, 0, Math.PI * 2);
    ctx.fill();
  }
}
