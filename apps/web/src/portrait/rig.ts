/**
 * Vigil's rig union. A portrait station draws one rig kind, and
 * every kind is fed the same presence inputs faceFrames.ts reads (the phase,
 * the played mouth, idle life, the tool activity):
 *
 * - `portrait`: today's faces (the sprite sets through the persona
 *   manifest and the lattice resolver) — the default, unchanged;
 * - `clip`: a whole-body rig drawn as one animated clip per rig state, picked by the presentation rig
 *   reducer (`@voidfab/vulpine-voice-client`). Its art is never in the
 *   repo: `baseUrl` is the folder holding the clips, given at run time.
 *
 * - `live2d`: a Live2D Cubism model (src/live2d), its
 *   expressions picked through a decision.v1-shaped driver and its mouth on the
 *   played level. Its model and Cubism Core load from the operator's disk.
 *
 * Later kinds (a sheet atlas, an SVG region rig, a matrix face) join the union
 * with the same inputs.
 */
import type { AvatarRequest } from './avatarRequest';
import type { RigInput, RigReport, ToolActivityKind } from '@voidfab/vulpine-voice-client/presentation';
import type { AvatarRigDecode } from '@voidfab/vulpine-protocol';
import type { ClipDecoderKind } from './clipFrames';
import type { PersonaPortraitManifest } from './manifest';
import type { Live2DRig } from '../live2d/Live2DPortrait';
import { hasLoneSurrogate, stripUnsafeEscapesAndInvisibles } from '@voidfab/vulpine-voice-client';
import { hasUnsafeControlOrInvisible, ownProp } from './webpSidecar';

export type VigilRig =
  | { kind: 'portrait' }
  | {
    kind: 'clip'; manifest: PersonaPortraitManifest; baseUrl: string;
    /**
     * Per clip file, the q80 WebP copy the folder's `vulpine-webp.json` lists
     * (webpSidecar.ts), which the `<img>` and its blob show; a clip absent here shows its APNG. The pass always
     * decodes the APNG (`clipFiles`).
     */
    pictures?: Readonly<Record<string, string>>;
  }
  | { kind: 'atlas'; manifest: PersonaPortraitManifest; baseUrl: string }
  | { kind: 'canvas'; id?: string }
  | { kind: 'matrix'; id?: string }
  | Live2DRig;

export const PORTRAIT_RIG: VigilRig = { kind: 'portrait' };
export const CANVAS_FOX_RIG: VigilRig = { kind: 'canvas', id: 'fox-canvas' };
export const MATRIX_FACE_RIG: VigilRig = { kind: 'matrix', id: 'matrix-face' };

/** The presence a rig reads from a portrait reading. */
export type RigReadingInput = {
  state: string;
  /** The clip the last routed `avatar_action` asked for (avatarRequest.ts). */
  avatar?: AvatarRequest | null;
  tool?: 'running' | 'success' | 'error' | null;
  activity?: ToolActivityKind | null;
};

type ToolOutcome = NonNullable<RigReadingInput['tool']>;

const TOOL_OUTCOMES: readonly ToolOutcome[] = ['running', 'success', 'error'];
const TOOL_OUTCOME_MAP: ReadonlyMap<string, ToolOutcome> = new Map(TOOL_OUTCOMES.map((o) => [o, o]));

const TOOL_ACTIVITIES = [
  'editing',
  'running',
  'testing',
  'searching',
  'home',
  'asking',
  'approval_wait',
  'working',
] as const satisfies readonly ToolActivityKind[];
const _EXHAUSTIVE_TOOL_ACTIVITIES: Record<ToolActivityKind, true> = {
  editing: true,
  running: true,
  testing: true,
  searching: true,
  home: true,
  asking: true,
  approval_wait: true,
  working: true,
};
void _EXHAUSTIVE_TOOL_ACTIVITIES;
const TOOL_ACTIVITY_MAP: ReadonlyMap<string, ToolActivityKind> = new Map(TOOL_ACTIVITIES.map((a) => [a, a]));

const RIG_WORD_MAX_CHARS = 64;
const RIG_DECODE_MAX_MS = 600_000;
const RIG_HELD_BYTES_MAX = 2 ** 32;
const MAX_CLIP_URL_PART_CHARS = 256;
const MAX_DECODE_PASSES = 4;
const SCHEME_PREFIX = /^[a-zA-Z][a-zA-Z\d+\-.]*:/;
const HTTP_ORIGIN_PREFIX = /^https?:\/\/[^/]/i;
const ENCODED_TRAVERSAL_OR_BACKSLASH = /%(?:2e|5c)/i;
const ENCODED_FILE_SEP = /%(?:2e|2f|5c)/i;
const QUERY_OR_FRAGMENT = /[?#]|%(?:3f|23)/i;
const FALLBACK_CLIP_ORIGIN = 'https://vulpine.invalid';

function safeReadingOutcome(raw: unknown): ToolOutcome | null {
  return typeof raw === 'string' ? TOOL_OUTCOME_MAP.get(raw) ?? null : null;
}

function safeReadingActivity(raw: unknown): ToolActivityKind | null {
  return typeof raw === 'string' ? TOOL_ACTIVITY_MAP.get(raw) ?? null : null;
}

function safeReadingPhase(raw: unknown): string {
  return sanitizeRigWord(raw) ?? 'idle';
}

/**
 * The rig reducer's input from a portrait reading. A reading with a tool tone
 * but no activity (an older caller) reads as general `working`.
 */
export function rigInputFor(reading: RigReadingInput): RigInput {
  const outcome = safeReadingOutcome(ownProp(reading, 'tool'));
  const activity = safeReadingActivity(ownProp(reading, 'activity')) ?? (outcome ? 'working' : null);
  return { phase: safeReadingPhase(ownProp(reading, 'state')), activity, outcome };
}

function decodeOnce(text: string): string | null {
  try {
    return decodeURIComponent(text);
  } catch {
    // REASON: raw string may contain literal '%' sequences that are not valid URI escapes; raw checks still apply
    return null;
  }
}

function decodePasses(text: string): string[] {
  const passes = [text];
  let current = text;
  for (let pass = 0; pass < MAX_DECODE_PASSES; pass += 1) {
    const next = decodeOnce(current);
    if (next === null || next === current) break;
    passes.push(next);
    current = next;
  }
  return passes;
}

export function hasClipQueryOrFragment(text: string): boolean {
  if (typeof text !== 'string') return true;
  return decodePasses(text).some((pass) => QUERY_OR_FRAGMENT.test(pass));
}

function hasUnsafeUrlCharsInPass(text: string, encodedPattern: RegExp): boolean {
  if (hasUnsafeControlOrInvisible(text) || hasLoneSurrogate(text)) return true;
  return text.includes('\\') || text.includes('..') || encodedPattern.test(text) || QUERY_OR_FRAGMENT.test(text);
}

function hasUnsafeUrlPart(text: string, encodedPattern: RegExp): boolean {
  return decodePasses(text).some((pass) => hasUnsafeUrlCharsInPass(pass, encodedPattern));
}

function hasDisallowedBasePass(pass: string): boolean {
  const trimmed = pass.replace(/^ +| +$/g, '');
  if (!trimmed || trimmed.startsWith('//')) return true;
  return SCHEME_PREFIX.test(trimmed) && !HTTP_ORIGIN_PREFIX.test(trimmed);
}

function isValidClipOrigin(trimmed: string): boolean {
  if (typeof URL !== 'function') return true;
  try {
    const parsed = new URL(trimmed, FALLBACK_CLIP_ORIGIN);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return !parsed.username && !parsed.password;
  } catch {
    // REASON: malformed clip baseUrl is rejected by failing closed
    return false;
  }
}

function sanitizeClipUrlBase(baseUrl: string): string | null {
  if (typeof baseUrl !== 'string' || baseUrl.length > MAX_CLIP_URL_PART_CHARS) return null;
  if (hasUnsafeUrlPart(baseUrl, ENCODED_TRAVERSAL_OR_BACKSLASH)) return null;
  if (decodePasses(baseUrl).some(hasDisallowedBasePass)) return null;
  const trimmed = baseUrl.replace(/^ +| +$/g, '');
  if (!isValidClipOrigin(trimmed)) return null;
  return trimmed.replace(/\/+$/, '');
}

function hasDisallowedFilePass(pass: string): boolean {
  const trimmed = pass.replace(/^ +| +$/g, '');
  if (!trimmed || trimmed.startsWith('/') || SCHEME_PREFIX.test(trimmed)) return true;
  const relative = trimmed.startsWith('./') ? trimmed.slice(2) : trimmed;
  return !relative || relative.startsWith('/') || SCHEME_PREFIX.test(relative);
}

function hasInvalidFileSegment(relative: string): boolean {
  return relative.split('/').some((part) => part === '' || part === '.' || part === '..');
}

function sanitizeClipFile(file: string): string | null {
  if (typeof file !== 'string' || file.length > MAX_CLIP_URL_PART_CHARS) return null;
  if (hasUnsafeUrlPart(file, ENCODED_FILE_SEP)) return null;
  if (decodePasses(file).some(hasDisallowedFilePass)) return null;
  const trimmed = file.replace(/^ +| +$/g, '');
  const relative = trimmed.startsWith('./') ? trimmed.slice(2) : trimmed;
  return hasInvalidFileSegment(relative) ? null : relative;
}

/** A clip's URL: the rig folder joined with the clip's relative file (empty string when unsafe). */
export function clipUrl(baseUrl: string, file: string): string {
  const safeBase = sanitizeClipUrlBase(baseUrl);
  const safeFile = sanitizeClipFile(file);
  if (safeBase === null || safeFile === null) return '';
  return `${safeBase}/${safeFile}`;
}

/**
 * A clip's two
 * URLs: `picture`, what the `<img>` and its blob show (the q80 WebP copy
 * when the folder's sidecar lists one, else the clip), and `decode`, what
 * the effects pass decodes into frames (always the clip itself, the APNG).
 */
export type ClipFiles = { picture: string; decode: string };

/** The picture and decode URLs of a clip file on a clip rig. Pure. */
export function clipFiles(rig: Pick<Extract<VigilRig, { kind: 'clip' }>, 'baseUrl' | 'pictures'>, file: string): ClipFiles {
  const baseUrl = ownProp(rig, 'baseUrl');
  if (typeof baseUrl !== 'string') return { picture: '', decode: '' };
  const decode = clipUrl(baseUrl, file);
  if (!decode) return { picture: '', decode: '' };
  const webp = ownProp(ownProp(rig, 'pictures'), file);
  const picture = typeof webp === 'string' && webp ? clipUrl(baseUrl, webp) : '';
  return { picture: picture || decode, decode };
}

/**
 * How a clip rig turns the drawn clip into pixels: `img`
 * (the browser plays the `<img>`), `still` (reduced motion's one frame), or
 * the frame decoder the pass reads (clipFrames.ts's kinds). `img_under_pass` is the `<img>` still showing under the effects
 * pass while its frames decode, so the Admin tells it from a plain playing
 * `<img>`.
 */
export type RigDecodePath = 'img' | 'img_under_pass' | 'still' | ClipDecoderKind;

const RIG_DECODE_PATHS = ['img', 'img_under_pass', 'still', 'image-decoder', 'atlas', 'snapshots'] as const satisfies readonly RigDecodePath[];
const _EXHAUSTIVE_RIG_DECODE_PATHS: Record<RigDecodePath, true> = {
  img: true,
  img_under_pass: true,
  still: true,
  'image-decoder': true,
  atlas: true,
  snapshots: true,
};
void _EXHAUSTIVE_RIG_DECODE_PATHS;

const RIG_DECODE_PATH_MAP: ReadonlyMap<string, RigDecodePath> = new Map(RIG_DECODE_PATHS.map((d) => [d, d]));
const WIRE_DECODE_MAP: ReadonlyMap<string, AvatarRigDecode> = new Map([
  ['img', 'img'],
  ['img_under_pass', 'img_under_pass'],
  ['still', 'still'],
  ['image-decoder', 'image_decoder'],
  ['atlas', 'atlas'],
  ['snapshots', 'snapshots'],
]);

/** What a clip rig draws now: the state (or the requested clip), its decode path and the decode's time. While decoded frames are drawn, the bytes they hold and the scale they are kept at. */
export type RigDraw = { state: string; decode: RigDecodePath; decodeMs: number | null; heldBytes?: number | null; scale?: number | null };

/** The row a rig reports to the Admin's presentation panel. */
export type VigilRigReport = {
  manifestId: string | null;
  kind: VigilRig['kind'];
  state: string | null;
  decode: RigDecodePath | null;
  decodeMs: number | null;
  /** The decoded frames' bytes (the reliable memory number), when frames are drawn. */
  heldBytes?: number | null;
  /** The snapshot scale the frames are kept at (0.25, 0.5, 1). */
  scale?: number | null;
};

function sanitizeRigWord(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = stripUnsafeEscapesAndInvisibles(value, 'space').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  const bounded = [...cleaned].slice(0, RIG_WORD_MAX_CHARS).join('').trim();
  return bounded || null;
}

function safeDecodePath(value: unknown): RigDecodePath | null {
  return typeof value === 'string' ? RIG_DECODE_PATH_MAP.get(value) ?? null : null;
}

function safeWireDecode(value: unknown): AvatarRigDecode | null {
  return typeof value === 'string' ? WIRE_DECODE_MAP.get(value) ?? null : null;
}

function safeDecodeMs(ms: unknown): number | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return null;
  const capped = Math.min(RIG_DECODE_MAX_MS, ms);
  return capped === 0 ? 0 : capped;
}

function safeHeldBytes(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const rounded = Math.round(value);
  return Number.isSafeInteger(rounded) && rounded >= 1 && rounded <= RIG_HELD_BYTES_MAX ? rounded : null;
}

function safeScale(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1) return null;
  return value;
}

/** A draw's decoded memory for the report, only when frames are held. */
function memory(draw: unknown): Pick<VigilRigReport, 'heldBytes' | 'scale'> {
  const heldBytes = safeHeldBytes(ownProp(draw, 'heldBytes'));
  if (heldBytes === null) return {};
  return { heldBytes, scale: safeScale(ownProp(draw, 'scale')) };
}

function reportForLive2d(rig: unknown, state: string | null): VigilRigReport {
  const planName = sanitizeRigWord(ownProp(ownProp(rig, 'plan'), 'name'));
  const manifestId = planName ? sanitizeRigWord(`live2d ${planName}`) : null;
  return { manifestId, kind: 'live2d', state, decode: null, decodeMs: null };
}

function reportForNamedRig(
  rig: unknown,
  kind: 'canvas' | 'matrix',
  defaultId: string,
  state: string | null,
  draw: unknown,
): VigilRigReport {
  const manifestId = sanitizeRigWord(ownProp(rig, 'id')) ?? defaultId;
  return { manifestId, kind, state, decode: safeDecodePath(ownProp(draw, 'decode')), decodeMs: null };
}

function reportForAtlas(rig: unknown, state: string | null, draw: unknown): VigilRigReport {
  const manifestId = sanitizeRigWord(ownProp(ownProp(rig, 'manifest'), 'id'));
  const decode = safeDecodePath(ownProp(draw, 'decode')) ?? 'atlas';
  return { manifestId, kind: 'atlas', state, decode, decodeMs: safeDecodeMs(ownProp(draw, 'decodeMs')) };
}

function reportForClip(rig: unknown, state: string | null, draw: unknown): VigilRigReport {
  const manifestId = sanitizeRigWord(ownProp(ownProp(rig, 'manifest'), 'id'));
  const decode = safeDecodePath(ownProp(draw, 'decode'));
  return { manifestId, kind: 'clip', state, decode, decodeMs: safeDecodeMs(ownProp(draw, 'decodeMs')), ...memory(draw) };
}

/**
 * The row a rig reports to the Admin (the presentation panel's rig line): the persona manifest id and the rig kind, plus the state drawn and,
 * for a clip rig, how it is decoded and how long that took. A portrait rig
 * has no manifest of its own here (its faces are the station's sprite set).
 */
export function rigReport(rig: VigilRig, state: string | null = null, draw: Omit<RigDraw, 'state'> | null = null): VigilRigReport {
  const safeState = sanitizeRigWord(state);
  const kind = ownProp(rig, 'kind');
  if (kind === 'live2d') return reportForLive2d(rig, safeState);
  if (kind === 'atlas') return reportForAtlas(rig, safeState, draw);
  if (kind === 'canvas') return reportForNamedRig(rig, 'canvas', 'fox-canvas', safeState, draw);
  if (kind === 'matrix') return reportForNamedRig(rig, 'matrix', 'matrix-face', safeState, draw);
  if (kind === 'clip') return reportForClip(rig, safeState, draw);
  return { manifestId: null, kind: 'portrait', state: safeState, decode: null, decodeMs: null };
}

function safeScalePct(value: unknown): number | null {
  const scale = safeScale(value);
  if (scale === null) return null;
  const pct = Math.round(scale * 100);
  return pct >= 1 && pct <= 100 ? pct : null;
}

/**
 * The report as the Client Core's `reportRig` takes it (the wire's decode words). The scale in
 * percent. The wire has no Live2D kind yet (a protocol change), so a Live2D rig reports as a portrait whose
 * manifest id names the model (`live2d <name>`) and whose state is the expression worn (`rest` with none).
 */
export function rigReportWire(report: VigilRigReport): RigReport {
  const wireKind: RigReport['kind'] = ownProp(report, 'kind') === 'clip' ? 'clip' : 'portrait';
  const wire: RigReport = {
    kind: wireKind,
    manifestId: sanitizeRigWord(ownProp(report, 'manifestId')),
    state: sanitizeRigWord(ownProp(report, 'state')),
    decode: safeWireDecode(ownProp(report, 'decode')),
    decodeMs: safeDecodeMs(ownProp(report, 'decodeMs')),
  };
  const heldBytes = safeHeldBytes(ownProp(report, 'heldBytes'));
  if (heldBytes !== null) {
    wire.heldBytes = heldBytes;
    const scalePct = safeScalePct(ownProp(report, 'scale'));
    if (scalePct !== null) wire.scalePct = scalePct;
  }
  return wire;
}
