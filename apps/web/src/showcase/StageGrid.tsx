import { useLayoutEffect, useRef, useState } from 'react';
import { frameFor } from '../frame/registry';
import type { VigilFrameDefinition, VigilFrameId, VigilFrameProps } from '../frame/types';
import { ErrorBoundary } from '../ErrorBoundary';
import { fitsLine, showcaseLayout, stageLabel, type PlacedStage, type ShowcaseView } from './stage';

/** The page's side gutters (showcase.css's .scPage padding): the grid's width before it is measured. */
const PAGE_GUTTERS = 32;

/** The content width of the element `ref` is put on, read where the browser lays it out and again whenever it changes
 * (the Panels gallery deals its columns from it too). */
export function useContentWidth() {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(() => (typeof window === 'object' ? Math.max(0, window.innerWidth - PAGE_GUTTERS) : 1280 - PAGE_GUTTERS));
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const read = () => {
      const style = getComputedStyle(el);
      const inner = el.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
      if (inner > 0) setWidth(inner);
    };
    read();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

/** One stage: the frame drawn on its device's screen, scaled to the size the layout gave it. */
function Stage({ id, stage, props }: { id: VigilFrameId; stage: PlacedStage; props: VigilFrameProps }) {
  return <div className="scStage" data-device={stage.device} style={{ width: stage.width, height: stage.height }}>
    <div className="scScreen" style={{ width: stage.size.width, height: stage.size.height, transform: `scale(${stage.scale})` }}>
      <main className={`shell frame-${id}`} data-frame={id} data-device={stage.device}>{frameFor(id).render(props)}</main>
    </div>
  </div>;
}

/**
 * The frames' cards. Each card draws one stage per device its frame says it
 * fits, in the order its caption lists them, each scaled from the grid's measured width.
 * Every stage sits inside its own ErrorBoundary: a stage that throws says so in place.
 */
export function StageGrid({ view, frames, props }: { view: ShowcaseView; frames: readonly VigilFrameDefinition[]; props: VigilFrameProps }) {
  const { ref, width } = useContentWidth();
  const layout = showcaseLayout(view, width, frames);
  return <div ref={ref} className={`scGrid ${view}`} data-columns={layout.columns} style={view === 'all' ? { gridTemplateColumns: `repeat(${layout.columns}, minmax(0, 1fr))` } : undefined}>
    {layout.cards.map((card) => {
      const frame = frameFor(card.id);
      return <figure key={card.id} className="scCard" style={card.span > 1 ? { gridColumn: `span ${card.span}` } : undefined}>
        <div className="scStages">
          {card.stages.map((stage) => <ErrorBoundary key={stage.device} name={`${frame.label} (${stageLabel(stage.device)})`}>
            <Stage id={card.id} stage={stage} props={props} />
          </ErrorBoundary>)}
        </div>
        <figcaption><b>{frame.label}</b> {frame.tagline} <span>{fitsLine(frame.fits)}</span></figcaption>
      </figure>;
    })}
  </div>;
}
