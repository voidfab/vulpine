import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';
import { cleanDisplayText } from '../displaySanitize';
import type { ParticipantParty, WorkspaceMode } from '../frame/types';
import { useModalScope } from '../useModalScope';

/** A viewport surface, outside the narrow portrait track; the existing modal stack owns keyboard and return focus. */
export function WorkspaceProfileDialog({ id, label, party, mode, onClose, children }: {
  id: string; label: string; party: ParticipantParty; mode: WorkspaceMode; onClose: () => void; children: ReactNode;
}) {
  const ref = useModalScope<HTMLElement>(onClose);
  const cleanLabel = cleanDisplayText(label) || 'Settings';
  return createPortal(<div className="frame-eros workspaceProfileOverlay" data-workspace-profile={party} data-mode={mode} onPointerDown={(event) => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section ref={ref} id={id} className="workspaceProfile workspaceProfilePanel" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`}>
      <header className="workspaceProfileHeader"><h2 id={`${id}-title`}>{cleanLabel}</h2><button className="workspaceProfileButton" type="button" aria-label={`Close ${cleanLabel.toLowerCase()}`} onClick={onClose}>Close</button></header>
      <div className="workspaceProfileBody">{children}</div>
    </section>
  </div>, document.body);
}
