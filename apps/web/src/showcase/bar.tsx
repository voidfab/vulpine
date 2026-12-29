import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ToolActivityKind } from '@voidfab/vulpine-voice-client/presentation';
import { useDisplayFaceReady } from '../fonts/useDisplayFaceReady';
import type { VigilFrameId } from '../frame/types';
import type { VigilRigReport } from '../portrait/rig';

/**
 * The showcase's bar. Below 1200 px the events, effects, rig and meters wait behind "more".
 * On a phone (640 px and narrower) the frame chooser waits there too; the closed bar keeps its title and phases,
 * with wrapped 44px controls. Wider than 1200 px, "more" is not drawn and every group shows.
 * The title is set in the display face (Michroma), so once the face has loaded the bar carries data-display-ready and the title is lifted
 * to its ink by the shared helper (fonts/display.css, fonts/useDisplayFaceReady.ts).
 */
/** The "more" state per viewer, under a versioned key (a later shape takes a new one). */
export const MORE_KEY = 'vigil.showcaseMore.v1';

/** The remembered "more" (closed when nothing is stored, or the browser refuses storage). */
export function storedMore(storage: Pick<Storage, 'getItem'> | null): boolean {
  try {
    return storage?.getItem(MORE_KEY) === 'open';
  } catch {
    // REASON: restricted storage access defaults showcase more drawer to closed
    return false;
  }
}

/** Remember "more" for this viewer (a private window that refuses it keeps the state for the page). */
export function rememberMore(storage: Pick<Storage, 'setItem'> | null, open: boolean): void {
  try {
    storage?.setItem(MORE_KEY, open ? 'open' : 'closed');
  } catch { /* REASON: private window denies localStorage write; state lasts this page */ }
}

function viewerStorage(): Storage | null {
  try {
    return typeof window === 'object' ? window.localStorage : null;
  } catch {
    // REASON: restricted browser security context denies localStorage access
    return null;
  }
}

/** A phone's width (showcase.css draws the bar as rows of groups at and under it). */
export const PHONE_QUERY = '(max-width: 640px)';

type ShowcaseFocus = VigilFrameId | 'all' | 'panels';

/** Keep new registry entries in one native chooser instead of adding toolbar rows above the actual stages. */
export function FrameNav({ frames, value, onChange }: {
  frames: readonly { id: VigilFrameId; label: string }[];
  value: ShowcaseFocus;
  onChange: (value: ShowcaseFocus) => void;
}) {
  return <nav aria-label="Frames">
    <select aria-label="Frame" value={value} onChange={(event) => {
      const choice = event.currentTarget.value;
      if (choice === 'all' || choice === 'panels') onChange(choice);
      else {
        const frame = frames.find(entry => entry.id === choice);
        if (frame) onChange(frame.id);
      }
    }}>
      <option value="all">All frames</option>
      {frames.map(frame => <option key={frame.id} value={frame.id}>{frame.label}</option>)}
      <option value="panels">Panels gallery</option>
    </select>
  </nav>;
}

export function ShowcaseBar({ title, always, more, collapseOn }: { title: string; always: ReactNode; more: ReactNode; collapseOn?: unknown }) {
  const bar = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  // One click keeps the full bar on a laptop under 1200 px, across loads
  const [open, setOpenState] = useState(() => storedMore(viewerStorage()));
  const setOpen = (next: boolean) => {
    setOpenState(next);
    rememberMore(viewerStorage(), next);
  };
  // On a phone the open bar is most of the screen, so choosing a view (a frame, the Panels gallery: `collapseOn`
  // changes) folds "more" away for this page; the remembered choice is left as it was
  const seen = useRef(collapseOn);
  useEffect(() => {
    if (Object.is(seen.current, collapseOn)) return;
    seen.current = collapseOn;
    if (typeof window === 'object' && window.matchMedia?.(PHONE_QUERY).matches) {
      const active = bar.current?.ownerDocument.activeElement;
      // Only restore focus if this fold would hide it; never steal focus from the page or the visible phases.
      if (active && bar.current?.contains(active) && active.closest('nav[aria-label="Frames"], .scBarMore')) toggle.current?.focus();
      setOpenState(false);
    }
  }, [collapseOn]);
  const faceReady = useDisplayFaceReady();
  return <header ref={bar} className={open ? 'scBar scMore' : 'scBar'} data-display-ready={faceReady ? '' : undefined}>
    <div className="scBarHead">
      <h1 className="displayLift">{title}</h1>
      <button ref={toggle} type="button" className={open ? 'scMoreToggle on' : 'scMoreToggle'} aria-expanded={open} aria-controls="scBarMore" onClick={() => setOpen(!open)}>more</button>
    </div>
    {always}
    <div className="scBarMore" id="scBarMore">{more}</div>
  </header>;
}

/** What the Rig group's buttons do (main.tsx keeps the tool state and the roam switch). */
type RigActions = { run: (activity: ToolActivityKind) => void; end: (ok: boolean) => void; clear: () => void; roam: () => void };

/**
 * The Rig group, drawn while a rig is loaded. Its words in the bar's monospace face, and where the rig
 * came from (theme.json, or the committed table and any problems) as words beside them, not only on hover.
 */
export function RigNav({ report, note, roaming, actions }: { report: Pick<VigilRigReport, 'manifestId' | 'kind'>; note: string; roaming: boolean; actions: RigActions }) {
  return <nav aria-label="Rig">
    <span className="scRigLabel" title={note}>rig {report.manifestId} · {report.kind}</span>
    {note && <span className="scRigNote">{note}</span>}
    <button onClick={() => actions.run('editing')}>tool works</button>
    <button onClick={() => actions.run('searching')}>tool searches</button>
    <button onClick={() => actions.run('approval_wait')}>approval</button>
    <button onClick={() => actions.end(true)}>tool ok</button>
    <button onClick={() => actions.end(false)}>tool fails</button>
    <button onClick={actions.clear}>clear tool</button>
    <button className={roaming ? 'on' : ''} onClick={actions.roam} title="Pin idle and roam a second after the fox stands still (?roamAfter=<s> sets the wait for the page)">roam</button>
  </nav>;
}
