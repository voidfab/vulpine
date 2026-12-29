/**
 * A panel that arrives while the place it draws is closed opens that place. In Vigil the one closed place
 * is the conversation log: with Session → Panel → Panels "in the conversation", a panel draws under its turn in the
 * log only (no floating panel), so a show into a closed log reached nobody. Now a new panel opens the log. "Both" and
 * "floating" draw the floating panel at once, so nothing needs opening there.
 *
 * Session → Panel → "Open on a show" turns it off (the log stays closed; the panel waits in it). It ships on; `?openOnShow=0` turns it off for one load.
 */
import { useEffect, useRef } from 'react';
import { parseBooleanQueryParam } from '../session/sessionChoices';
import type { PanelPlacement } from '../settings';

/** `?openOnShow=0|1` (also false/true, off/on); null when absent or another word. */
export function openOnShowParam(search: string): boolean | null {
  return parseBooleanQueryParam(search, 'openOnShow');
}

/** What a newly arrived panel opens: the conversation log, or nothing (it is drawn where it can be seen, or the switch is off). */
export function showOpens({ openOnShow, placement, logOpen }: { openOnShow: boolean; placement: PanelPlacement; logOpen: boolean }): 'log' | null {
  if (!openOnShow || logOpen) return null;
  return placement === 'inline' ? 'log' : null;
}

type ShowState = Parameters<typeof showOpens>[0];

/**
 * Opens the log (`open`) once per new render id when [`showOpens`] says so. Only a new id counts: the same panel
 * redrawn in place, or the log closed again by hand, never reopens it. The state is read when the id arrives.
 */
export function useShowOpens(renderId: string | null, state: ShowState, open: () => void): void {
  const latest = useRef({ state, open });
  latest.current = { state, open };
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (!renderId || renderId === seen.current) return;
    seen.current = renderId;
    if (showOpens(latest.current.state) === 'log') latest.current.open();
  }, [renderId]);
}

/** The caption under the switch, by position. */
export function openOnShowLine(on: boolean): string {
  return on
    ? 'A new panel opens the conversation log when panels draw only there and the log is closed.'
    : 'Off: a new panel waits in the closed conversation log until you open it.';
}
