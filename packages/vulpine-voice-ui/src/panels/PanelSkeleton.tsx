// A
// panel on its way, drawn in that panel's own frame so nothing jumps when the real one takes its place. A card is the
// card's header (its glyph tile, title and subtitle) over a well with a headline and three block lines; a chart is the
// same header over a row of still bars; a page is the page panel's header over a well as tall as the page's frame.
// With `words` it is a panel that did not load: the same frame, the well holding the panel's error words.
//
// Hook-free like PanelCard: a host may call it as a function. No element carries a color: panels.css maps the
// placeholders per look, and their shimmer rests under reduced motion.
import type { ReactElement } from 'react';
import { isPanelLook, type PanelLook } from '@voidfab/vulpine-voice-ui-state';
import { sanitizeUiText } from '../textSanitize';

/** The shape of the panel on its way (the protocol's `PanelShape`). */
export type PanelSkeletonShape = 'card' | 'chart' | 'page';

export type PanelSkeletonProps = {
  shape: PanelSkeletonShape;
  /** The panel did not load: its error words, drawn in the well instead of the placeholders. */
  words?: string;
  look?: PanelLook;
};

/** A still chart's bar heights (percent of the well's bar row). */
const BARS = [46, 68, 38, 82, 57, 74, 50];

function wellContent(shape: PanelSkeletonShape): ReactElement {
  if (shape === 'page') return <span className="pnlSkelPage" />;
  if (shape === 'chart') {
    return <>
      <span className="pnlSkelLine" data-w="headline" />
      <span className="pnlSkelBars">{BARS.map((height, index) => <span key={index} className="pnlSkelBar" style={{ height: `${height}%` }} />)}</span>
    </>;
  }
  return <>
    <span className="pnlSkelLine" data-w="headline" />
    <span className="pnlSkelLine" data-w="block" />
    <span className="pnlSkelLine" data-w="block" />
    <span className="pnlSkelLine" data-w="block" />
  </>;
}

/** A panel on its way (or, with `words`, one that did not load), in that panel's frame. */
export function PanelSkeleton({ shape, words, look }: PanelSkeletonProps): ReactElement {
  const safeShape: PanelSkeletonShape = shape === 'page' || shape === 'chart' ? shape : 'card';
  const safeLook = isPanelLook(look) ? look : undefined;
  const safeWords = typeof words === 'string' ? sanitizeUiText(words, true).trim() : '';
  const failed = safeWords !== '';
  const page = safeShape === 'page';
  return <article
    className={page ? 'pnlCard pnlPage pnlSkeleton' : 'pnlCard pnlSkeleton'}
    data-kind={page ? 'page.v1' : 'card.v1'}
    data-shape={safeShape}
    data-state={failed ? 'failed' : 'loading'}
    data-panel-look={safeLook}
    aria-busy={failed ? undefined : true}
    aria-label={failed ? safeWords : 'Loading the panel'}
  >
    <span className="pnlBrackets" aria-hidden="true" />
    <header className="pnlHead" aria-hidden="true">
      <span className="pnlGlyphTile pnlSkelTile" />
      <div className="pnlTitles">
        <span className="pnlSkelLine" data-w="title" />
        <span className="pnlSkelLine" data-w="subtitle" />
      </div>
    </header>
    <div className={page ? 'pnlWell pnlPageWell pnlSkelWell' : 'pnlWell pnlSkelWell'}>
      {failed ? <p className="pnlSkelWords" role="status">{safeWords}</p> : wellContent(safeShape)}
    </div>
  </article>;
}
