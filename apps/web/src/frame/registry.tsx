import { MinimalFrame } from './MinimalFrame';
import { ErosFrame } from './ErosFrame';
import { RestoredFrame } from './RestoredFrame';
import { VIGIL_FRAME_IDS, type VigilDevice, type VigilFrameDefinition, type VigilFrameId, type PanelHome } from './types';

// Each frame's panel home, picked by hand (the floating panel at the top right
// covered the You portrait on Restored).
const FRAMES: Record<VigilFrameId, VigilFrameDefinition> = {
  eros: { id: 'eros', label: 'Eros', tagline: 'A conversation workspace with optional participant profiles.', fits: ['desk', 'phone', 'second-screen'], panelHome: { desk: 'rail', phone: 'rail' }, render: (props) => <ErosFrame {...props} /> },
  minimal: { id: 'minimal', label: 'Minimal', tagline: 'A quiet workspace for the conversation.', fits: ['desk', 'phone', 'second-screen'], portraits: false, panelHome: { desk: 'rail', phone: 'rail' }, render: (props) => <MinimalFrame {...props} /> },
  restored: { id: 'restored', label: 'Restored', tagline: 'The radio call, done properly.', fits: ['desk'], panelHome: { desk: 'center', phone: 'mid-sheet' }, render: (props) => <RestoredFrame {...props} /> },
};

export const VIGIL_FRAMES: readonly VigilFrameDefinition[] = VIGIL_FRAME_IDS.map((id) => FRAMES[id]);

export type VigilFrameChoice = VigilFrameId | 'auto';

export function isVigilFrameChoice(value: string | null | undefined): value is VigilFrameChoice {
  return value === 'auto' || VIGIL_FRAME_IDS.some((id) => id === value);
}

/** Preserve an explicit URL or browser choice when the application's auto default changes. */
export function initialFramePreference(search: string, stored: string | null | undefined): VigilFrameChoice {
  const fromUrl = new URLSearchParams(search).get('frame');
  if (isVigilFrameChoice(fromUrl)) return fromUrl;
  return isVigilFrameChoice(stored) ? stored : 'auto';
}

export function frameFor(id: VigilFrameId): VigilFrameDefinition {
  return Object.hasOwn(FRAMES, id) ? FRAMES[id] : FRAMES.eros;
}

/** `auto` starts with Eros on every device; every valid explicit preference stays explicit. */
export function resolveFrame(choice: VigilFrameChoice, _device: VigilDevice): VigilFrameId {
  if (choice !== 'auto') return choice;
  return 'eros';
}

/**
 * Where the render panel lives on this frame: its phone home on a portrait phone, else its desk
 * home (a second screen is a desk). Every frame has both, so a panel that arrives always has a place on screen.
 */
export function panelHomeFor(id: VigilFrameId, device: VigilDevice): PanelHome {
  const home = frameFor(id).panelHome;
  return device === 'phone' ? home.phone : home.desk;
}

/** A home the frame draws in its own layout (it takes the panel as `props.panel`), not one floated over it. */
export function panelHomeInline(home: PanelHome): boolean {
  return home === 'rail';
}
