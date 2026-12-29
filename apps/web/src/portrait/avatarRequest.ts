/**
 * What
 * Vigil's bind declares it renders, and how a routed `avatar_action` becomes
 * a clip on the vulpi rig. The gateway carries names; the presets stay here
 * (the doctrine's anchor-point rule): `set_state` maps `thinking` to the
 * thinking clip, `reacting` to attention and the rest to idle, and a
 * `play_animation` name is one of the rig's clips, played once over the
 * presence-driven state, then released.
 */
import { clipFor, type ClipEntry, type ClipSet } from './manifest';
import { isPlainObject, ownProp } from './webpSidecar';
import { CANVAS_FOX_STATES } from './canvasFox';
import { MATRIX_EXPRESSIONS } from './matrixFace';
import vulpiV4 from './rigs/vulpi-v4.json';
import type { VigilRig } from './rig';

/** The committed vulpi v4 table (clipRigLoad.ts's VULPI_MANIFEST; no asset bytes). */
// SAFETY: committed vulpi-v4.json carries optional clips table matching ClipSet
const VULPI_TABLE = vulpiV4 as { clips?: ClipSet };

/**
 * The verbs Vigil's rigs render: the clip rig's three, and `set_expression`, which the Live2D
 * portrait wears. The fox publishes an empty `set_expression` list (empty means none: the gateway routes it no
 * expression); a loaded Live2D model re-declares its emote names (`live2dAvatarVocabulary`).
 */
export const VIGIL_AVATAR_ACTIONS = ['set_expression', 'set_state', 'play_animation', 'clear'] as const;

/**
 * The names a clip rig declares for `play_animation` — its
 * clip states in the manifest's order, then each reaction clip whose file is
 * not already a state's (named for its file, as `requestedClipEntry` finds
 * it). Fallback names (sweeping, carrying) borrow another state's clip and
 * are not declared.
 */
export function rigClipNames(set: ClipSet | undefined): string[] {
  const rawStates = ownProp(set, 'states');
  if (!isPlainObject(rawStates)) return [];
  const names = Object.keys(rawStates);
  const stateFiles = new Set<string>();
  for (const clip of Object.values(rawStates)) {
    const file = ownProp(clip, 'file');
    if (typeof file === 'string') stateFiles.add(file);
  }
  const rawReactions = ownProp(set, 'reactions');
  if (isPlainObject(rawReactions)) {
    for (const clip of Object.values(rawReactions)) {
      const file = ownProp(clip, 'file');
      if (typeof file !== 'string') continue;
      const name = baseName(file);
      if (!stateFiles.has(file) && !names.includes(name)) names.push(name);
    }
  }
  return names;
}

/**
 * The vulpi clip rig's ten names, read from the committed table
 * (rigs/vulpi-v4.json, nine states and the affection reaction;
 * v4 has no waking clip, and attention is the completion pose). The declaration is the rig's own clip states, not a second list.
 */
export const VULPI_AVATAR_CLIPS: readonly string[] = rigClipNames(VULPI_TABLE.clips);

/**
 * The `avatar_vocabulary` a clip rig publishes: its clip names, and `presence_draws_tools`: the rig reducer already draws
 * working, attention and error from presence, so the
 * gateway's tool-receipt reactor sends it nothing.
 */
export function rigAvatarVocabulary(names: readonly string[]): VigilAvatarVocabulary {
  return { set_expression: [], play_animation: [...names], presence_draws_tools: true };
}

/** What a Vigil rig publishes: its expression names, its clip names, and that presence draws its tool outcomes. */
export type VigilAvatarVocabulary = { set_expression: string[]; play_animation: string[]; presence_draws_tools: true };

/**
 * The vocabulary a loaded Live2D model re-declares: its emote names for `set_expression` (what
 * the decision model's `motion_plan` question picks among) and no clips.
 */
export function live2dAvatarVocabulary(emotes: readonly string[]): VigilAvatarVocabulary {
  return { set_expression: [...emotes], play_animation: [], presence_draws_tools: true };
}

/** The `avatar_vocabulary` Vigil publishes at bind (the committed table's names). */
export const VIGIL_AVATAR_VOCABULARY = rigAvatarVocabulary(VULPI_AVATAR_CLIPS);

/**
 * The vocabulary to re-declare once a clip rig loaded,
 * or null when its names are the committed table's (what the bind already
 * declared). A theme.json with other clip names (a new fox) re-declares
 * them, so the gateway's producers pick the names this rig draws.
 */
export function redeclaredVocabulary(set: ClipSet | undefined): ReturnType<typeof rigAvatarVocabulary> | null {
  if (!set) return null;
  const names = rigClipNames(set);
  if (!names.length) return null;
  const same = names.length === VULPI_AVATAR_CLIPS.length && names.every((name, i) => name === VULPI_AVATAR_CLIPS[i]);
  return same ? null : rigAvatarVocabulary(names);
}

/**
 * The vocabulary the support rig on screen publishes: a loaded Live2D model's emotes, a clip rig's
 * own names when they differ from the committed table, else the committed table (what the bind declared). Pure.
 */
export function vocabularyFor(rig: VigilRig | undefined): VigilAvatarVocabulary {
  if (rig?.kind === 'live2d') return rig.plan ? live2dAvatarVocabulary(rig.plan.emotes) : VIGIL_AVATAR_VOCABULARY;
  if (rig?.kind === 'canvas') return rigAvatarVocabulary(CANVAS_FOX_STATES);
  if (rig?.kind === 'matrix') return { set_expression: [...MATRIX_EXPRESSIONS], play_animation: [], presence_draws_tools: true };
  if (rig?.kind === 'atlas') {
    const atlasStates = ownProp(ownProp(rig.manifest, 'atlas'), 'states');
    return rigAvatarVocabulary(isPlainObject(atlasStates) ? Object.keys(atlasStates) : []);
  }
  return (rig?.kind === 'clip' && ownProp(rig.manifest, 'clips') ? redeclaredVocabulary(rig.manifest.clips) : null) ?? VIGIL_AVATAR_VOCABULARY;
}

/** A looping clip requested by name holds this long before presence takes the rig back. */
export const AVATAR_LOOP_HOLD_MS = 4_000;

/** One requested clip and when it was asked for (performance-clock ms). */
export type AvatarRequest = { clip: string; at: number };

const STATE_CLIPS: Record<string, string> = { thinking: 'thinking', reacting: 'attention' };

export type AvatarActionPayload = {
  readonly type?: unknown;
  readonly state?: unknown;
  readonly animation?: unknown;
  readonly name?: unknown;
  readonly expression?: unknown;
  readonly intensity?: unknown;
  readonly hold_ms?: unknown;
  readonly source?: unknown;
};

/**
 * The request one routed action makes: a clip, `clear` (drop the held one),
 * or `null` (nothing this rig draws; ignored).
 */
export function avatarRequestFor(action: AvatarActionPayload, nowMs: number, names: readonly string[] = VULPI_AVATAR_CLIPS): AvatarRequest | 'clear' | null {
  if (!isPlainObject(action)) return null;
  const type = ownProp(action, 'type');
  if (type === 'clear') return 'clear';
  if (type === 'set_state') {
    const state = ownProp(action, 'state');
    if (typeof state !== 'string') return null;
    const clip = Object.hasOwn(STATE_CLIPS, state) ? STATE_CLIPS[state]! : 'idle';
    return { clip, at: nowMs };
  }
  const name = type === 'play_animation' ? ownProp(action, 'animation') ?? ownProp(action, 'name') : null;
  // The names the rig declared (re-declared after a theme.json loaded).
  if (typeof name === 'string' && names.includes(name)) return { clip: name, at: nowMs };
  return null;
}

function baseName(file: string): string {
  const last = file.split('/').pop() ?? file;
  return last.replace(/\.[^.]+$/, '');
}

/** The clip a name draws on this set: a state (or its fallback), else a reaction whose file is named for it. */
export function requestedClipEntry(set: ClipSet, name: string): ClipEntry | null {
  const states = ownProp(set, 'states');
  const fallbacks = ownProp(set, 'fallbacks');
  const hasState = isPlainObject(states) && Object.hasOwn(states, name);
  const hasFallback = isPlainObject(fallbacks) && Object.hasOwn(fallbacks, name);
  if (hasState || hasFallback) return clipFor(set, name);
  const reactions = ownProp(set, 'reactions');
  if (!isPlainObject(reactions)) return null;
  for (const clip of Object.values(reactions)) {
    const file = ownProp(clip, 'file');
    if (typeof file === 'string' && baseName(file) === name) {
      // SAFETY: clip is an own value of reactions verified to carry an own string file property
      return clip as ClipEntry;
    }
  }
  return null;
}

/** How long the request holds the rig: the clip's own length, its auto-return, or the loop hold. */
function requestHoldMs(set: ClipSet, name: string, clip: ClipEntry): number {
  if (ownProp(clip, 'loop') === true) return AVATAR_LOOP_HOLD_MS;
  const duration = ownProp(clip, 'durationMs');
  if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) return duration;
  const fallback = ownProp(ownProp(ownProp(set, 'timings'), 'autoReturnMs'), name);
  return typeof fallback === 'number' && Number.isFinite(fallback) && fallback > 0 ? fallback : AVATAR_LOOP_HOLD_MS;
}

/** The clip the request still holds at `nowMs`, with when it ends; null when none (or it ran out). */
export function heldRequest(set: ClipSet | undefined, request: AvatarRequest | null | undefined, nowMs: number):
  { name: string; clip: ClipEntry; until: number } | null {
  if (!isPlainObject(set) || !isPlainObject(request) || !Number.isFinite(nowMs)) return null;
  const clipName = ownProp(request, 'clip');
  const at = ownProp(request, 'at');
  if (typeof clipName !== 'string' || typeof at !== 'number' || !Number.isFinite(at)) return null;
  const clip = requestedClipEntry(set, clipName);
  if (!clip) return null;
  const until = at + requestHoldMs(set, clipName, clip);
  return Number.isFinite(until) && nowMs >= at && nowMs < until ? { name: clipName, clip, until } : null;
}
