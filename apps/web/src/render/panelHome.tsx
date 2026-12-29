/**
 * Where a panel that arrives is drawn on the
 * frame on screen. Each frame names its home in src/frame/registry.tsx (panelHome, desk and phone); a floating home is
 * a place the stylesheet keeps clear of that frame's controls and portraits (frames.css `[data-panel-home]`), an
 * inline home (the Eros and Minimal rail) is drawn by the frame itself from `props.panel`. Session → Panel → Panels "in the
 * conversation" still keeps a panel in the log only (opens the log for it).
 */
import type { ReactNode } from 'react';
import type { PanelPendingReading, RenderFrame } from '@voidfab/vulpine-voice-client/presentation';
import { panelsFloat } from '../ConversationLog';
import { panelHomeFor, panelHomeInline } from '../frame/registry';
import type { VigilDevice, VigilFrameId, PanelHome } from '../frame/types';
import type { PanelPlacement } from '../settings';
import { RenderPanel } from './RenderPanel';

export type PanelSlot = {
  home: PanelHome;
  /** For the frame's `panel` prop (an inline home), else undefined. */
  inline: ReactNode | undefined;
  /** Drawn over the frame (a floating home), else null. */
  floating: ReactNode | null;
};

/** The panel's place on `frame`: inline in the frame, floating in its home, or (placement "in the conversation") neither. */
export function panelSlot({ frame, device, render, pending, placement, onDismiss }: {
  frame: VigilFrameId; device: VigilDevice; render: RenderFrame | null; placement: PanelPlacement; onDismiss: () => void;
  /** A panel on its way, drawn in the same home until it lands. */
  pending?: PanelPendingReading;
}): PanelSlot {
  const home = panelHomeFor(frame, device);
  const waiting = !render && pending !== undefined && pending.show !== 'none';
  if ((!render && !waiting) || !panelsFloat(placement)) return { home, inline: undefined, floating: null };
  const panel = render ? <RenderPanel frame={render} onDismiss={onDismiss} home={home} /> : <RenderPanel frame={null} onDismiss={onDismiss} home={home} pending={pending} />;
  return panelHomeInline(home) ? { home, inline: panel, floating: null } : { home, inline: undefined, floating: panel };
}
