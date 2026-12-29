// The showcase's switches as pure functions (main.tsx mounts the page on import, so tests read these here):
// the roam button and `?roamAfter=`, and the panel's declared kinds (`?declare=heatmap`).
import { withRoamAfter, type ClipRigLoad } from '../portrait/clipRigLoad';
import type { BackgroundWorkReceipt } from '@voidfab/vulpine-voice-client/presentation';
import { hasLoneSurrogate } from '@voidfab/vulpine-voice-client';
import type { VigilFrameId } from '../frame/types';
import type { VigilRig } from '../portrait/rig';
import { hasUnsafeControlOrInvisible } from '../portrait/webpSidecar';

/** The roam button's idle wait (ms): the fox crosses the stage a second after it stands idle. */
const ROAM_NOW_MS = 1_000;

/**
 * The rig the showcase draws: the loaded one, its roam wait
 * from `?roamAfter=` when given, and a second's wait while the roam button
 * is on. Pure.
 */
export function showcaseRig(loaded: ClipRigLoad['rig'] | null, roamAfterMs: number | null, roamNow: boolean): VigilRig | null {
  if (!loaded) return null;
  if (roamNow) return withRoamAfter(loaded, ROAM_NOW_MS);
  return roamAfterMs === null ? loaded : withRoamAfter(loaded, roamAfterMs);
}

/** The panel button's words: the sample's kind, marked when this page does not declare it (`?declare=heatmap`). */
export function panelLabel(kind: string | null, declared: readonly string[]): string {
  if (!kind) return 'panel';
  return declared.includes(kind) ? `panel ${kind}` : `panel ${kind} (undeclared)`;
}

/**
 * The panel button's width in characters: its longest label over every sample it steps through, so the
 * button (in the bar's monospace face, where a `ch` is a character) keeps one width and the bar never reflows.
 */
export function panelLabelChars(kinds: readonly string[], declared: readonly string[]): number {
  let max = panelLabel(null, declared).length;
  for (const kind of kinds) {
    const len = panelLabel(kind, declared).length;
    if (len > max) max = len;
  }
  return max;
}

/**
 * The showcase's "work settles" list (keyed by its count): the newest receipt first, at most
 * eight; its id is the press's running count `seq`, so a capped list never hands two rows the same key.
 */
export function settleReceipt(list: readonly BackgroundWorkReceipt[], seq: number, now: number): BackgroundWorkReceipt[] {
  const safeSeq = Number.isFinite(seq) ? seq : 0;
  const settled: BackgroundWorkReceipt = {
    eventId: `e${safeSeq}`,
    workId: 'tier-2 sweep',
    state: 'completed',
    generation: 1,
    settledAtMs: Number.isFinite(now) ? now : 0,
    payloadRetained: false,
  };
  return [settled, ...list].slice(0, 8);
}

export function parseShowcaseFocus(hash: string, frameIds: readonly VigilFrameId[]): VigilFrameId | 'all' | 'panels' {
  if (typeof hash !== 'string' || !hash) return 'all';
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!raw || hasUnsafeControlOrInvisible(raw) || hasLoneSurrogate(raw)) return 'all';
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // REASON: malformed percent-encoding in location.hash falls back to all frames
    return 'all';
  }
  if (hasUnsafeControlOrInvisible(decoded) || hasLoneSurrogate(decoded)) return 'all';
  if (decoded === 'panels') return 'panels';
  return frameIds.find((id) => id === decoded) ?? 'all';
}
