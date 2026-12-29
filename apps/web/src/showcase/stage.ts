// The showcase's stages as pure functions. main.tsx mounts the
// page on import, so tests lay the page out from here. A stage is the screen of one device a frame says it fits; the
// frames lay out by their own screen (container queries, frames.css and styles.css), so a phone stage draws the phone
// layout at any window width, and a desk stage the desk layout.
import type { VigilDevice, VigilFrameDefinition, VigilFrameId } from '../frame/types';

/** A stage's screen, in CSS pixels. */
export type StageSize = { width: number; height: number };

/** The screen each device is drawn at: a desk and a second screen 1280×800, a phone 390×844. */
export const DEVICE_STAGES: Readonly<Record<VigilDevice, StageSize>> = {
  desk: { width: 1280, height: 800 },
  phone: { width: 390, height: 844 },
  'second-screen': { width: 1280, height: 800 },
};

const DEVICE_WORDS: Readonly<Record<VigilDevice, string>> = { desk: 'desk', phone: 'phone', 'second-screen': 'second screen' };

/** A device's stage in words: "phone 390×844". */
export function stageLabel(device: VigilDevice): string {
  const size = DEVICE_STAGES[device];
  return `${DEVICE_WORDS[device]} ${size.width}×${size.height}`;
}

/** The caption's fits line: every device the frame says it fits, each with the stage its card draws for it, in the stages' order. */
export function fitsLine(fits: readonly VigilDevice[]): string {
  return `fits: ${fits.map(stageLabel).join(' · ')}`;
}

/** Which page the grid draws: every frame, or one (the URL's #<frame>). */
export type ShowcaseView = 'all' | 'single';

/** The gap between cards (px; showcase.css's .scGrid gap). */
const CARD_GAP = 28;

/** The narrowest column the all view splits the grid into two of (px). */
const MIN_COLUMN = 440;

/**
 * The largest a stage is drawn. A single view's desk at 85 % and its phone at 90 % (the sizes, so the
 * site's recorded clip is framed as before); the all view's desk fills its column, its phone stops at half size.
 */
const MAX_SCALE: Readonly<Record<ShowcaseView, Readonly<Record<VigilDevice, number>>>> = {
  single: { desk: 0.85, phone: 0.9, 'second-screen': 0.85 },
  all: { desk: 1, phone: 0.5, 'second-screen': 1 },
};

/** One stage as drawn: its device, its screen, the scale and the size it takes on the page. */
export type PlacedStage = { device: VigilDevice; size: StageSize; scale: number; width: number; height: number };

/** One frame's card: the columns it spans and a stage per device it fits. */
export type PlacedCard = { id: VigilFrameId; span: number; stages: PlacedStage[] };

/** The grid's columns and its cards. */
export type ShowcaseLayout = { columns: number; cards: PlacedCard[] };

/**
 * The page's stages for a grid `width` px wide. The all view splits into two columns once each is at
 * least 440 px, and a desk stage fills its column, so two desks sit side by side at 1024 px and up; a card with more
 * than one stage (a desk and a phone) spans both. A single view draws each stage as large as its cap and the
 * grid allow. Every scale comes from the width, so no stage is wider than the grid at any window size.
 */
export function showcaseLayout(view: ShowcaseView, width: number, frames: readonly Pick<VigilFrameDefinition, 'id' | 'fits'>[]): ShowcaseLayout {
  const grid = Number.isFinite(width) ? Math.max(1, width) : 1;
  const columns = view === 'all' && grid >= MIN_COLUMN * 2 + CARD_GAP ? 2 : 1;
  const room = view === 'all' ? (grid - CARD_GAP * (columns - 1)) / columns : grid;
  const cards = frames.map((frame) => ({
    id: frame.id,
    span: Math.max(1, Math.min(columns, frame.fits.length)),
    stages: frame.fits.map((device) => {
      const size = DEVICE_STAGES[device];
      const scale = Math.min(MAX_SCALE[view][device], room / size.width);
      return { device, size, scale, width: size.width * scale, height: size.height * scale };
    }),
  }));
  return { columns, cards };
}
