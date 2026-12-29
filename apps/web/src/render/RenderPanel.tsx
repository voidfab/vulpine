// The render panel slot — hidden until a `render` arrives, one
// component at a time (a later frame with the same id replaces it in place; a
// new id replaces the panel), dismissable, and gone after the frame's ttl. It
// adds nothing to what is spoken.
//
// While the pointer is on the panel or the keys' focus is in it, its ttl
// does not run out (`data-held`); let go, it stays at least the hold's grace
// more (`panelTimerDelay`, @voidfab/vulpine-voice-ui-state, the Glyph's rule).
import { useCallback, useEffect, useState, type FocusEvent } from 'react';
import type { PanelPendingReading, RenderFrame } from '@voidfab/vulpine-voice-client/presentation';
import { PanelSkeleton } from '@voidfab/vulpine-voice-ui';
import { holdPanel, NO_PANEL_HOLD, panelTimerDelay, releasePanel, type PanelHold } from '@voidfab/vulpine-voice-ui-state';
import { cleanDisplayText } from '../displaySanitize';
import { safeWallNowMs } from '../safeClock';
import { drawRender, renderTitle } from './registry';
import { renderKindWords } from './panelWords';
import type { PanelHome } from '../frame/types';

// `home` is the frame's panel home (src/frame/registry.tsx panelHomeFor), where the stylesheet
// places it; absent (the showcase's own stage) it floats at the top right as before.
// `pending`, a panel on its way (the Client Core's `readPanelPending`): with no frame up, its
// skeleton (or, when it never came, its error words) in this same aside, so the panel replaces it in place.
const PENDING_TITLE: Readonly<Record<'card' | 'chart' | 'page', string>> = { card: 'Panel', chart: 'Chart', page: 'Web page' };
const MAX_TIMEOUT_MS = 2_147_483_647;

export function RenderPanel({ frame, onDismiss, home, pending }: { frame: RenderFrame | null; onDismiss: () => void; home?: PanelHome; pending?: PanelPendingReading }) {
  // the frame shown, when it arrived (its ttl counts from there) and the hand on it; a new frame starts its own
  const [shown, setShown] = useState<{ frame: RenderFrame | null; at: number; hold: PanelHold }>(() => ({ frame, at: safeWallNowMs(), hold: NO_PANEL_HOLD }));
  const [timerTick, setTimerTick] = useState(0);
  if (shown.frame !== frame) setShown({ frame, at: safeWallNowMs(), hold: NO_PANEL_HOLD });
  const { at: shownAt, hold } = shown;
  const holdOn = useCallback(() => setShown((was) => ({ ...was, hold: holdPanel(was.hold) })), []);
  const holdOff = useCallback(() => setShown((was) => ({ ...was, hold: releasePanel(was.hold, safeWallNowMs()) })), []);
  useEffect(() => {
    const ttlMs = frame?.ttlMs;
    if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs <= 0) return;
    const delay = panelTimerDelay(shownAt + ttlMs, safeWallNowMs(), hold);
    if (delay === null) return;
    if (delay > MAX_TIMEOUT_MS) {
      const timer = window.setTimeout(() => setTimerTick((n) => n + 1), MAX_TIMEOUT_MS);
      return () => window.clearTimeout(timer);
    }
    const timer = window.setTimeout(onDismiss, delay);
    return () => window.clearTimeout(timer);
  }, [frame, onDismiss, shownAt, hold, timerTick]);
  if (!frame) {
    if (!pending || pending.show === 'none') return null;
    const words = pending.show === 'failed' && pending.words ? cleanDisplayText(pending.words) || undefined : undefined;
    return <aside className="renderPanel" aria-label={PENDING_TITLE[pending.shape]} data-kind={pending.shape === 'page' ? 'page.v1' : 'card.v1'} data-pending={pending.show} data-panel-home={home}>
      <header>
        <span className="renderTitle">{PENDING_TITLE[pending.shape]}</span>
      </header>
      <div className="renderBody"><PanelSkeleton shape={pending.shape} words={words} /></div>
    </aside>;
  }
  const rawTitle = renderTitle(frame.data);
  const title = (rawTitle ? cleanDisplayText(rawTitle) : '') || cleanDisplayText(renderKindWords(frame.kind));
  const kind = cleanDisplayText(frame.kind);
  return <aside className="renderPanel" aria-label={title} data-kind={kind} data-status={frame.status} data-panel-home={home}
    data-held={hold.held ? 'true' : 'false'}
    onPointerEnter={holdOn} onPointerLeave={holdOff} onFocus={holdOn}
    onBlur={(event: FocusEvent<HTMLElement>) => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) holdOff(); }}>
    <header>
      <span className="renderTitle">{title}</span>
      <button type="button" className="renderDismiss" onClick={onDismiss} aria-label="Dismiss panel">×</button>
    </header>
    <div className="renderBody">{drawRender(frame)}</div>
  </aside>;
}
