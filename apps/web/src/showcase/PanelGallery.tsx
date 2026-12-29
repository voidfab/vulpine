// The showcase's Panels view: every card in panelGallery.json
// (one per block kind and a four-block card; synthetic) drawn by the panel kit through Vigil's render registry, in the
// look the labeled **Panel look** control picks (remembered per viewer). Each card's caption carries its serial, its
// block kinds and the line the voice says with it (its summary). The cards are dealt into columns in reading order
// (card i to column i mod n), so the first row is the first n cards at any width.
import { useState } from 'react';
import { PanelLookControl } from '@voidfab/vulpine-voice-ui';
import { isCardSpec, isPanelLook, type CardSpec, type PanelLook } from '@voidfab/vulpine-voice-ui-state';
import { drawRenderReceipt } from '../render/registry';
import gallery from './panelGallery.json';
import { useContentWidth } from './StageGrid';
import './panelGallery.css';

/** The gallery's cards (the same bodies a Rust test validates against the contract at the join). */
function loadGalleryCards(entries: readonly unknown[]): readonly CardSpec[] {
  return entries.filter(isCardSpec);
}

export const GALLERY_CARDS: readonly CardSpec[] = loadGalleryCards(gallery);

/** The look per viewer, under a versioned key (a later shape takes a new one). */
export const LOOK_KEY = 'vigil.panelLook.v1';

/** The remembered look (graphite when nothing is stored, or the browser refuses storage). */
export function storedLook(storage: Pick<Storage, 'getItem'> | null): PanelLook {
  try {
    const value = storage?.getItem(LOOK_KEY);
    return isPanelLook(value) ? value : 'graphite';
  } catch {
    // REASON: restricted storage in sandboxed or private context defaults to graphite
    return 'graphite';
  }
}

export function rememberLook(storage: Pick<Storage, 'setItem'> | null, look: PanelLook): void {
  try {
    storage?.setItem(LOOK_KEY, look);
  } catch { /* REASON: private window blocks localStorage write; look lasts this page */ }
}

function viewerStorage(): Storage | null {
  try {
    return typeof window === 'object' ? window.localStorage : null;
  } catch {
    // REASON: restricted storage access in sandboxed iframe returns null
    return null;
  }
}

/** A card's serial in the gallery (`P-01`). */
export const serialOf = (index: number) => {
  const safe = Number.isFinite(index) && index >= 0 ? Math.floor(index) : 0;
  return `P-${String(safe + 1).padStart(2, '0')}`;
};

/** The narrowest column the gallery splits into two (px), and the most columns. */
const MIN_COLUMN = 340;
const MAX_COLUMNS = 3;
const MAX_DEAL_COLUMNS = 64;
const GAP = 22;

/** How many columns a gallery `width` px wide holds. */
export function galleryColumns(width: number): number {
  if (!Number.isFinite(width) || width <= 0) return 1;
  return Math.max(1, Math.min(MAX_COLUMNS, Math.floor((width + GAP) / (MIN_COLUMN + GAP))));
}

/** The cards dealt into `columns` stacks in reading order: card i goes to stack i mod columns. */
export function dealCards<T>(cards: readonly T[], columns: number): T[][] {
  const count = Number.isFinite(columns) ? Math.max(1, Math.min(MAX_DEAL_COLUMNS, Math.floor(columns))) : 1;
  const stacks: T[][] = Array.from({ length: count }, () => []);
  cards.forEach((card, i) => stacks[i % stacks.length]!.push(card));
  return stacks;
}

function GalleryCard({ spec, index }: { spec: CardSpec; index: number }) {
  // SAFETY: CardSpec is a validated card.v1 RenderData payload for drawRenderReceipt
  const { element, receipt } = drawRenderReceipt({ kind: 'card.v1', data: spec as never });
  return <figure className="pgItem" data-receipt={receipt.outcome}>
    <figcaption className="pgCaption">
      <span className="pgSerial">{serialOf(index)}</span>
      <span className="pgKinds">{spec.blocks.map((block) => block.type).join(' · ')}</span>
    </figcaption>
    {element}
    <p className="pgSays"><span className="pgSaysLabel">says</span> {spec.summary}</p>
  </figure>;
}

export function PanelGallery({ cards = GALLERY_CARDS, initialLook }: { cards?: readonly CardSpec[]; initialLook?: PanelLook }) {
  const [look, setLookState] = useState<PanelLook>(() => initialLook ?? storedLook(viewerStorage()));
  const setLook = (next: PanelLook) => {
    setLookState(next);
    rememberLook(viewerStorage(), next);
  };
  const { ref, width } = useContentWidth();
  const columns = galleryColumns(width);
  const indexed = cards.map((spec, index) => ({ spec, index }));
  return <section className="pgGallery" data-panel-look={look} aria-labelledby="pg-title">
    <header className="pgHead">
      <div className="pgTitles">
        <h2 id="pg-title">Panels</h2>
        <p className="pgLede"><span className="pgMono">card.v1</span> · {cards.length} cards, every block the contract has · synthetic data. Vigil draws cards and declares them to the gateway at hello.</p>
      </div>
      <PanelLookControl value={look} onChange={setLook} name="panel-look" />
    </header>
    <div ref={ref} className="pgColumns" data-columns={columns}>
      {dealCards(indexed, columns).map((stack, c) => <div key={c} className="pgColumn">
        {stack.map(({ spec, index }) => <GalleryCard key={index} spec={spec} index={index} />)}
      </div>)}
    </div>
  </section>;
}
