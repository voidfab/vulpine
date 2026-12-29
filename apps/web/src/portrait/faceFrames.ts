import { mouthShape, type MouthShape } from '@voidfab/vulpine-voice-client/presentation';
import type { VigilCharacterInfo } from '../services/gatewayClient';
import { manifestFromFaceSet, resolveCell } from './manifest';
import { hasUnsafeControlOrInvisible, isUnsafeRelativePath } from './webpSidecar';

const SAFE_DATA_IMAGE_URL = /^data:image\/(?:png|jpeg|webp|gif|svg\+xml)(?:;charset=utf-8)?(?:;base64)?,/i;

function safeFaceSrc(src: unknown): string {
  if (typeof src !== 'string' || !src) return '';
  if (SAFE_DATA_IMAGE_URL.test(src)) {
    return hasUnsafeControlOrInvisible(src) ? '' : src;
  }
  // Vite static imports and import.meta.glob resolve to root-relative paths (/assets/..., /src/..., /@fs/...)
  const candidate = src.startsWith('/') && !src.startsWith('//') ? src.slice(1) : src;
  return isUnsafeRelativePath(candidate) ? '' : src;
}

function faceSlotManifest(set: FaceSet) {
  return manifestFromFaceSet('', {
    base: 'base',
    mouth1: 'mouth1',
    mouth2: 'mouth2',
    ...(set.eyes1 ? { eyes1: 'eyes1' } : {}),
    ...(set.eyes2 ? { eyes2: 'eyes2' } : {}),
  });
}

function faceSlotSrc(set: FaceSet, slot: string): string {
  if (slot === 'base' || slot === 'mouth1' || slot === 'mouth2' || slot === 'eyes1' || slot === 'eyes2') {
    return safeFaceSrc(set[slot]);
  }
  return '';
}

/** A persona's portrait art: a base frame, two mouth frames and an optional blink. */
export type FaceSet = { base: string; mouth1: string; mouth2: string; eyes1?: string; eyes2?: string };

/**
 * The gateway answers with the persona it bound (`[frontend] default_persona`, the Operator's package id
 * `vulpi-operator`), which the Vigil manifest does not list (its one row is the `operator` agent). The
 * persona id is a catalog key, never a name to show: it reads as the Operator.
 */
export const OPERATOR_PERSONA_IDS: readonly string[] = ['vulpi-operator'];
const OPERATOR_CHARACTER: VigilCharacterInfo = { id: 'operator', displayName: 'Operator', speakerName: 'Operator' };

/** The character an id names: its manifest row, the Operator's for the Operator's persona id, else none. */
export function characterFor(characterId: string, characters: readonly VigilCharacterInfo[]): VigilCharacterInfo | undefined {
  const own = characters.find((c) => c.id === characterId);
  if (own || !OPERATOR_PERSONA_IDS.includes(characterId.trim().toLowerCase())) return own;
  return characters.find((c) => c.id === OPERATOR_CHARACTER.id) ?? OPERATOR_CHARACTER;
}

export function displaySpeakerName(characterId: string, characters: readonly VigilCharacterInfo[]) {
  return characterFor(characterId, characters)?.speakerName || characterId;
}

/**
 * The frame to show and the mouth shape it came from. `open` is how open the
 * mouth is (0..1; Client Core's getMouth() for the support side); the shape
 * moves with hysteresis from `prior`, so a mouth hovering at a threshold holds
 * its frame. Pass the returned shape back as the next `prior`.
 * `blink` is the idle-life lid (0 open … 1 shut): the half-lid
 * frame (eyes2) on the way down and up when the set has one, eyes1 when shut.
 */
export function faceFor(set: FaceSet, open: number, active: boolean, blink: number, prior: MouthShape = 0): { src: string; shape: MouthShape } {
  const shape = active ? mouthShape(open, prior) : 0;
  // The sprite set is a manifest v1 with two mouths; the plan picks the frame
  // Through the lattice resolver, which is the v1 plan for a set with no axes block
  return { src: faceSlotSrc(set, resolveCell(faceSlotManifest(set), { mouth: shape, blink })), shape };
}

/**
 * A vigil face flaps its mouth at about 8–10 frames a
 * second; re-picking the frame on every ~30 Hz render made it flicker. A
 * mouth frame is held at least this long before the next one may show.
 * 90 ms, not 110: on the 33 ms poll 110 let a frame change only on the fourth
 * poll (132 ms, under 8 a second) and the mouth missed syllables it had just
 * closed between; 90 changes on the third (99 ms, up to 10 a second). The
 * replay: syllable nuclei shown open 84.5% -> 92.2%.
 */
export const MOUTH_MIN_HOLD_MS = 90;

/**
 * A new mouth frame dissolves in over this long — the outgoing
 * frame is drawn on top and fades out — so a flap no longer pops. Shorter than
 * the hold, so every fade finishes before the next change may start; the hold
 * alone still decides when the frame changes. Reduced motion draws no fade.
 */
export const MOUTH_CROSSFADE_MS = 80;

/** The mouth frame on screen, when it went up, and the shape it replaced. */
export type MouthHold = { shape: MouthShape; since: number; from?: MouthShape };

/** The outgoing frame to fade out over the new one; `key` restarts the fade per change. */
export type MouthFade = { src: string; key: number };

/**
 * `faceFor`, with the shown mouth held for `MOUTH_MIN_HOLD_MS` and the
 * outgoing mouth frame to crossfade (`fade`, null outside the 80 ms after a
 * mouth change; a blink alone never fades). Pass the returned hold back next render.
 */
export function faceAt(set: FaceSet, open: number, active: boolean, blink: number, hold: MouthHold, nowMs: number): { src: string; hold: MouthHold; fade: MouthFade | null } {
  const manifest = faceSlotManifest(set);
  if (!Number.isFinite(nowMs)) return { src: faceSlotSrc(set, resolveCell(manifest, { mouth: hold.shape, blink })), hold, fade: null };
  const wanted = active ? mouthShape(open, hold.shape) : 0;
  const next: MouthHold = wanted === hold.shape || (Number.isFinite(hold.since) && nowMs - hold.since < MOUTH_MIN_HOLD_MS)
    ? hold
    : { shape: wanted, since: nowMs, from: hold.shape };
  const src = faceSlotSrc(set, resolveCell(manifest, { mouth: next.shape, blink }));
  const elapsed = nowMs - next.since;
  const fading = next.from !== undefined && next.from !== next.shape && elapsed >= 0 && elapsed < MOUTH_CROSSFADE_MS;
  // SAFETY: next.from is tracked from valid MouthShape indices in stepMouthHold
  const fade = fading ? { src: faceSlotSrc(set, resolveCell(manifest, { mouth: next.from as MouthShape, blink })), key: next.since } : null;
  return { src, hold: next, fade: src && fade && fade.src && fade.src !== src ? fade : null };
}
