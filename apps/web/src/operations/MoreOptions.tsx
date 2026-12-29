// The controls that are changed rarely sit behind one "more" key per section, closed on every opening of Operations. Each
// stays one press away (the key names what it holds), and its markup is always on the page (hidden, not unmounted),
// so a search, a test or the visual gate's reveal step (an `aria-controls` key pressed as a hand would) still finds it.
import { useState, type ReactNode } from 'react';

/** A "more" key and the rarely-changed controls it shows; `holds` names them on the key ("clip folder, roam"). */
export function MoreOptions({ id, holds, children }: { id: string; holds: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="opsMoreKey" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
      {open ? 'fewer' : 'more'}<span className="opsMoreHolds"> · {holds}</span>
    </button>
    <div id={id} className="opsMore" hidden={!open}>{children}</div>
  </>;
}
