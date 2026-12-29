import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { IdleLife } from '@voidfab/vulpine-voice-client/presentation';
import { atlasStateFor, resolveAtlasFrame, type PortraitAtlas } from './manifest';
import { EMPTY_REACTION_SLOT, gaze9Cell, reactionForStatus, readReaction, showReaction, type ReactionSlotState } from './reactions';
import { clipUrl, rigInputFor, type RigDraw, type RigReadingInput, type VigilRig } from './rig';
import { hasUnsafeControlOrInvisible } from './webpSidecar';
import { safeMonoNowMs } from '../safeClock';

type AtlasRig = Extract<VigilRig, { kind: 'atlas' }>;

const UNSAFE_CSS_URL_CHARS = /['"()\\\u2028\u2029]/;
const SCHEME_PREFIX = /^[a-zA-Z][a-zA-Z\d+\-.]*:/;
const HTTP_ORIGIN_PREFIX = /^https?:\/\/[^/]/i;
const MAX_ATLAS_STEP_MS = 60_000;

function safeCssSheetUrl(sheetUrl: string): string {
  if (typeof sheetUrl !== 'string' || hasUnsafeControlOrInvisible(sheetUrl) || UNSAFE_CSS_URL_CHARS.test(sheetUrl)) return '';
  const trimmed = sheetUrl.replace(/^ +| +$/g, '');
  if (!trimmed || trimmed.startsWith('//')) return '';
  if (SCHEME_PREFIX.test(trimmed) && !HTTP_ORIGIN_PREFIX.test(trimmed)) return '';
  return trimmed;
}

export function atlasCellStyle(atlas: PortraitAtlas, sheetUrl: string, row: number, col: number): CSSProperties {
  const cols = Number.isFinite(atlas?.columns) && atlas.columns >= 1 ? Math.floor(atlas.columns) : 1;
  const rows = Number.isFinite(atlas?.rows) && atlas.rows >= 1 ? Math.floor(atlas.rows) : 1;
  const safeCol = Number.isFinite(col) ? Math.min(cols - 1, Math.max(0, col)) : 0;
  const safeRow = Number.isFinite(row) ? Math.min(rows - 1, Math.max(0, row)) : 0;
  const xPct = cols > 1 ? (safeCol / (cols - 1)) * 100 : 0;
  const yPct = rows > 1 ? (safeRow / (rows - 1)) * 100 : 0;
  const safeUrl = safeCssSheetUrl(sheetUrl);
  return {
    ...(safeUrl ? { backgroundImage: `url("${safeUrl}")` } : {}),
    backgroundRepeat: 'no-repeat',
    backgroundSize: `${cols * 100}% ${rows * 100}%`,
    backgroundPosition: `${xPct}% ${yPct}%`,
  };
}

export function AtlasPortrait({ rig, reading, life, reducedMotion, style, onDraw }: {
  rig: AtlasRig;
  reading: RigReadingInput;
  life: IdleLife;
  reducedMotion: boolean;
  style?: CSSProperties;
  onDraw?: (draw: RigDraw) => void;
}) {
  const atlas = rig.manifest.atlas;
  const input = rigInputFor(reading);
  const state = reading.avatar?.clip ?? atlasStateFor(input);
  const startedAt = useRef(safeMonoNowMs());
  const lastState = useRef(state);
  if (lastState.current !== state) {
    lastState.current = state;
    startedAt.current = safeMonoNowMs();
  }
  const [now, setNow] = useState(() => startedAt.current);
  const slotRef = useRef<ReactionSlotState>(EMPTY_REACTION_SLOT);
  const statusReaction = reactionForStatus(input);
  if (statusReaction) {
    slotRef.current = showReaction(slotRef.current, statusReaction.reaction, statusReaction.ms, statusReaction.priority, now, statusReaction.hold);
  }
  const activeReaction = readReaction(slotRef.current, now);
  const gazeDir = gaze9Cell(life.gaze);

  useEffect(() => {
    if (reducedMotion || !atlas) return;
    const entry = Object.hasOwn(atlas.states, state) ? atlas.states[state] : undefined;
    const frames = entry && Number.isFinite(entry.frames) && entry.frames > 1 ? Math.floor(entry.frames) : 1;
    if (frames <= 1) return;
    const durationMs = entry && Number.isFinite(entry.durationMs) && entry.durationMs > 0 ? entry.durationMs : frames * 100;
    const stepMs = Math.min(MAX_ATLAS_STEP_MS, Math.max(40, Math.round(durationMs / frames)));
    const timer = window.setInterval(() => setNow(safeMonoNowMs()), stepMs);
    return () => window.clearInterval(timer);
  }, [atlas, state, reducedMotion]);

  useEffect(() => {
    onDraw?.({ state, decode: reducedMotion ? 'still' : 'atlas', decodeMs: null });
  }, [onDraw, state, reducedMotion]);

  if (!atlas) return <span className="portraitBlank" data-rig="atlas" data-rig-state={state} />;
  const tMs = reducedMotion ? 0 : Math.max(0, now - startedAt.current);
  const cell = resolveAtlasFrame(rig.manifest, { state, tMs, gaze: reducedMotion ? null : life.gaze });
  const sheetUrl = clipUrl(rig.baseUrl, atlas.sheet);
  const spriteStyle: CSSProperties = { ...style, ...atlasCellStyle(atlas, sheetUrl, cell.row, cell.col) };
  return <span
    className="portraitArt rigAtlas"
    style={spriteStyle}
    data-rig="atlas"
    data-rig-state={state}
    data-atlas-row={String(cell.row)}
    data-atlas-col={String(cell.col)}
    data-gaze={gazeDir.name}
    data-reaction={activeReaction ?? undefined}
    aria-hidden="true"
  />;
}
