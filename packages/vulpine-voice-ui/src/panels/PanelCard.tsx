// The panel kit's drawer. A `card.v1` body is one frame with
// fixed slots: a header (a glyph tile, the title and subtitle, a state flag), an inner well (the headline number, then
// one to four blocks in order) and a footer note. BLOCK_RENDERERS is exhaustive over the block kinds (a kind added to
// the contract without a drawer fails tsc). Every drawer is a plain function, so a body it cannot draw throws while
// the card is being built: that block draws its one line of text and the card still draws. No element carries a
// color: panels.css owns color and the three looks (`[data-panel-look]`: graphite, field-kit, porcelain).
//
// PanelCard is hook-free: Vigil's render registry calls it as a function (`PanelCard({ spec })`) and draws the
// fallback card when it throws.
import type { ReactElement } from 'react';
import {
  cardModel,
  isPanelLook,
  type CardBlockModel,
  type CardSpec,
  type PanelBlock,
  type PanelBlockKind,
  type PanelLook,
} from '@voidfab/vulpine-voice-ui-state';
import { drawChartBlock, drawHeatmapBlock } from './blocks/chart';
import { drawProgressBlock, drawStatusBlock, drawTimelineBlock } from './blocks/flow';
import { drawBreakdownBlock, drawCompareBlock, drawForecastBlock } from './blocks/measure';
import { drawListBlock, drawStatsBlock, drawTableBlock, drawTextBlock } from './blocks/simple';
import { drawTemplateBlock } from './blocks/template';
import { DeltaChip, KindGlyph, StateDot, Value } from './parts';
import { ownProp, sanitizeUiText } from '../textSanitize';

/** A block's drawer: its body in, its elements out (throws on a body it cannot draw). */
export type BlockRenderer<K extends PanelBlockKind> = (block: Extract<PanelBlock, { type: K }>) => ReactElement;

/** One drawer per block kind. */
export const BLOCK_RENDERERS: { readonly [K in PanelBlockKind]: BlockRenderer<K> } = {
  'text.v1': drawTextBlock,
  'stats.v1': drawStatsBlock,
  'list.v1': drawListBlock,
  'chart.v1': drawChartBlock,
  'table.v1': drawTableBlock,
  'heatmap.v1': drawHeatmapBlock,
  'timeline.v1': drawTimelineBlock,
  'progress.v1': drawProgressBlock,
  'status.v1': drawStatusBlock,
  'compare.v1': drawCompareBlock,
  'breakdown.v1': drawBreakdownBlock,
  'forecast.v1': drawForecastBlock,
  'template.v1': drawTemplateBlock,
};

type AnyRenderers = {
  readonly [K in PanelBlockKind]?: (block: Extract<PanelBlock, { type: K }>) => ReactElement | null;
};

function invokeBlockRenderer(block: unknown, renderers: AnyRenderers): ReactElement | null {
  if (typeof renderers !== 'object' || renderers === null) return null;
  if (typeof block !== 'object' || block === null || Array.isArray(block) || !Object.hasOwn(block, 'type')) return null;
  const kind: unknown = Reflect.get(block, 'type');
  if (typeof kind !== 'string' || !Object.hasOwn(renderers, kind)) return null;
  const draw: unknown = Reflect.get(renderers, kind);
  return typeof draw === 'function' ? Reflect.apply(draw, renderers, [block]) : null;
}

/**
 * One block, drawn by its kind's drawer; a block that throws (or draws nothing) draws its one line of text instead,
 * and a kind this kit does not know (a newer gateway's) says so. Never throws.
 */
export function drawBlock(block: CardBlockModel, renderers: AnyRenderers = BLOCK_RENDERERS): ReactElement {
  if (ownProp(block, 'known') !== true) {
    return <p className="pnlBlockNote" data-fallback="unknown">A block this page does not draw: <span className="pnlNum">{sanitizeUiText(ownProp(block, 'kind'), true)}</span></p>;
  }
  try {
    const element = invokeBlockRenderer(ownProp(block, 'block'), renderers);
    if (element) return element;
  } catch {
    // REASON: Block renderers may throw on malformed payloads; fall back to the block's accessible text line.
  }
  return <p className="pnlBlockNote" data-fallback="text">{sanitizeUiText(ownProp(block, 'text'), true) || 'This block could not be drawn.'}</p>;
}

export type PanelCardProps = {
  spec: CardSpec;
  /** The look; unset, the card takes the look of the nearest `[data-panel-look]` around it (graphite by default). */
  look?: PanelLook;
  /** For a test: other drawers (a drawer that throws proves the card still draws). */
  renderers?: AnyRenderers;
};

/** A `card.v1` panel. Named by its summary (the line the reply says aloud). */
export function PanelCard({ spec, look, renderers }: PanelCardProps): ReactElement {
  const model = cardModel(spec);
  const first = model.blocks[0]?.kind ?? 'text.v1';
  const safeLook = isPanelLook(look) ? look : undefined;
  return <article className="pnlCard" data-kind="card.v1" data-panel-look={safeLook} data-blocks={model.blocks.length} aria-label={model.name}>
    <span className="pnlBrackets" aria-hidden="true" />
    <header className="pnlHead">
      <span className="pnlGlyphTile" aria-hidden="true"><KindGlyph kind={first} /></span>
      <div className="pnlTitles">
        <h3 className="pnlTitle">{model.title}</h3>
        {model.subtitle ? <p className="pnlSubtitle">{model.subtitle}</p> : null}
      </div>
      {model.flag ? <span className="pnlFlag" data-tone={model.flag.tone}><StateDot tone={model.flag.tone} />{model.flag.text}</span> : null}
    </header>
    <div className="pnlWell">
      {model.headline ? <div className="pnlHeadline">
        <div className="pnlHeadlineRow">
          <Value parts={model.headline.parts} className="pnlBig" />
          {model.headline.delta ? <DeltaChip text={model.headline.delta.text} tone={model.headline.delta.tone} /> : null}
        </div>
        {model.headline.caption ? <p className="pnlHeadlineCaption">{model.headline.caption}</p> : null}
      </div> : null}
      {model.blocks.map((block) => <section key={block.index} className="pnlBlock" data-block={block.kind}>{drawBlock(block, renderers)}</section>)}
    </div>
    {model.note ? <footer className="pnlNote">{model.note}</footer> : null}
  </article>;
}
