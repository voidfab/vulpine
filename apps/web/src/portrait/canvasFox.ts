import type { IdleLife, RigInput } from '@voidfab/vulpine-voice-client/presentation';
import type { AvatarRequest } from './avatarRequest';

export const CANVAS_FOX_STATES = ['idle', 'listening', 'thinking', 'speaking', 'happy', 'surprised', 'sleeping'] as const;
export type CanvasFoxAnimState = (typeof CANVAS_FOX_STATES)[number];

export type CanvasFoxEyeMode = 'normal' | 'happy' | 'surprised' | 'sleeping' | 'thinking';

export type DrawState = {
  eyeOffsetX: number;
  eyeOffsetY: number;
  bodyTilt: number;
  bodySquash: number;
  bodyStretch: number;
  animState: CanvasFoxAnimState;
  time: number;
};

const EYE_MODES: Record<CanvasFoxAnimState, CanvasFoxEyeMode> = {
  idle: 'normal',
  listening: 'normal',
  thinking: 'thinking',
  speaking: 'normal',
  happy: 'happy',
  surprised: 'surprised',
  sleeping: 'sleeping',
};

const STATE_SET: ReadonlySet<string> = new Set(CANVAS_FOX_STATES);

function clamp(v: number, lo: number, hi: number): number {
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo;
}

function isCanvasFoxState(name: string | undefined | null): name is CanvasFoxAnimState {
  return typeof name === 'string' && STATE_SET.has(name);
}

export function eyeModeForAnimState(animState: CanvasFoxAnimState): CanvasFoxEyeMode {
  return EYE_MODES[animState];
}

export function resolveCanvasFoxState(input: RigInput, avatar?: AvatarRequest | null): CanvasFoxAnimState {
  if (avatar && isCanvasFoxState(avatar.clip)) return avatar.clip;
  if (input.phase === 'asleep') return 'sleeping';
  if (input.activity === 'approval_wait' || input.outcome === 'error') return 'surprised';
  if (input.outcome === 'success') return 'happy';
  if (input.phase === 'thinking' || (input.outcome === 'running' && input.activity)) return 'thinking';
  if (input.phase === 'speaking') return 'speaking';
  if (input.phase === 'listening' || input.phase === 'armed') return 'listening';
  return 'idle';
}

export function buildFoxDrawState(
  animState: CanvasFoxAnimState,
  life: IdleLife,
  level: number,
  timeSec: number,
  reducedMotion: boolean,
): DrawState {
  const t = reducedMotion || !Number.isFinite(timeSec) ? 0 : Math.max(0, timeSec);
  const amp = reducedMotion ? 0 : clamp(level, 0, 1);
  const eyeOffsetX = reducedMotion ? 0 : clamp(life.gaze.x, -1, 1);
  const eyeOffsetY = reducedMotion ? 0 : clamp(life.gaze.y, -1, 1);
  const breath = reducedMotion ? 0 : clamp(life.breath, -1, 1);
  const speakingPulse = animState === 'speaking' ? amp * 0.14 : 0;
  const bodyStretch = 1 + breath * 0.03 + speakingPulse;
  const bodySquash = 1 - breath * 0.02 - speakingPulse * 0.6;
  const bodyTilt = reducedMotion ? 0 : animState === 'thinking' ? -0.08 : animState === 'listening' ? 0.06 : life.sway * 0.06;
  return { eyeOffsetX, eyeOffsetY, bodyTilt, bodySquash, bodyStretch, animState, time: t };
}

function drawEar(ctx: CanvasRenderingContext2D, side: -1 | 1, twitch: number) {
  ctx.save();
  ctx.translate(side * 22, -24);
  ctx.rotate(side * (0.22 + twitch));
  ctx.fillStyle = '#d96b27';
  ctx.beginPath();
  ctx.moveTo(0, -18);
  ctx.lineTo(side * 12, 8);
  ctx.lineTo(-side * 8, 6);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#f6d6b8';
  ctx.beginPath();
  ctx.moveTo(0, -11);
  ctx.lineTo(side * 7, 4);
  ctx.lineTo(-side * 4, 3);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawEye(ctx: CanvasRenderingContext2D, x: number, y: number, mode: CanvasFoxEyeMode, ox: number, oy: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = '#1b1410';
  ctx.fillStyle = '#1b1410';
  ctx.lineWidth = 2.2;
  if (mode === 'sleeping') {
    ctx.beginPath();
    ctx.moveTo(-5, 0);
    ctx.quadraticCurveTo(0, 4, 5, 0);
    ctx.stroke();
  } else if (mode === 'happy') {
    ctx.beginPath();
    ctx.moveTo(-5, 2);
    ctx.quadraticCurveTo(0, -5, 5, 2);
    ctx.stroke();
  } else {
    const r = mode === 'surprised' ? 5.2 : 4;
    ctx.beginPath();
    ctx.arc(ox * 2.5, -oy * 2, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(ox * 2.5 + 1.3, -oy * 2 - 1.3, 1.3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

export function drawFox(ctx: CanvasRenderingContext2D, state: DrawState, width: number, height: number): void {
  const w = Number.isFinite(width) && width > 0 ? width : 96;
  const h = Number.isFinite(height) && height > 0 ? height : 96;
  const scale = Math.min(w, h) / 110;
  const tailSwish = Math.sin(state.time * 3.2) * (state.animState === 'happy' ? 0.35 : 0.14);
  const earTwitch = state.eyeOffsetX * 0.14 + Math.sin(state.time * 2.1) * 0.03;
  const eyeMode = eyeModeForAnimState(state.animState);
  const mouthOpen = state.animState === 'speaking' ? Math.max(0.2, (state.bodyStretch - 1) * 5) : state.animState === 'surprised' ? 0.7 : 0;

  ctx.clearRect(0, 0, w, h);
  ctx.save();
  ctx.translate(w / 2, h * 0.58);
  ctx.scale(scale * state.bodySquash, scale * state.bodyStretch);
  ctx.rotate(state.bodyTilt);

  // Tail behind body
  ctx.save();
  ctx.translate(18, 22);
  ctx.rotate(tailSwish);
  ctx.fillStyle = '#d96b27';
  ctx.beginPath();
  ctx.ellipse(14, -4, 16, 9, -0.35, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fff5ea';
  ctx.beginPath();
  ctx.ellipse(24, -8, 6, 4.5, -0.35, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Torso
  ctx.fillStyle = '#d96b27';
  ctx.beginPath();
  ctx.ellipse(0, 20, 22, 18, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fff5ea';
  ctx.beginPath();
  ctx.ellipse(0, 23, 12, 11, 0, 0, Math.PI * 2);
  ctx.fill();

  // Ears + Head
  drawEar(ctx, -1, earTwitch);
  drawEar(ctx, 1, -earTwitch * 0.6);
  ctx.fillStyle = '#e6762e';
  ctx.beginPath();
  ctx.ellipse(0, -6, 28, 22, 0, 0, Math.PI * 2);
  ctx.fill();

  // Cheeks + Snout
  ctx.fillStyle = '#fff5ea';
  ctx.beginPath();
  ctx.ellipse(-13, 3, 12, 9, -0.2, 0, Math.PI * 2);
  ctx.ellipse(13, 3, 12, 9, 0.2, 0, Math.PI * 2);
  ctx.ellipse(0, 5, 11, 8, 0, 0, Math.PI * 2);
  ctx.fill();

  drawEye(ctx, -11, -8, eyeMode, state.eyeOffsetX, state.eyeOffsetY);
  drawEye(ctx, 11, -8, eyeMode, state.eyeOffsetX, state.eyeOffsetY);

  // Nose
  ctx.fillStyle = '#1b1410';
  ctx.beginPath();
  ctx.ellipse(0, 2, 4.2, 3, 0, 0, Math.PI * 2);
  ctx.fill();

  // Mouth
  if (mouthOpen > 0.05) {
    ctx.fillStyle = '#7a2323';
    ctx.beginPath();
    ctx.ellipse(0, 9, 5, Math.min(7, 2 + mouthOpen * 5), 0, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.strokeStyle = '#1b1410';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(-4, 8);
    ctx.quadraticCurveTo(0, 11, 4, 8);
    ctx.stroke();
  }

  ctx.restore();
}
