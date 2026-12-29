// Vigil's
// render registry — one renderer per `RenderComponentKind` (the Record is
// exhaustive over the generated union, so a kind added to the Rust enum without
// a renderer here fails tsc, and tests/renderRegistry.test.tsx walks
// RENDER_COMPONENT_KINDS). `drawRender` never throws: an unknown kind, a body of
// the wrong shape, or a renderer that throws all become the fallback card.
// `drawRenderReceipt` says which it was, for the frame's
// `render_receipt` (drawn, or refused with the fallback's reason).
// `card.v1` (the panel kit's PanelCard, one frame of typed
// blocks). At the join the generated union carries `card.v1`, so
// Vigil's kinds are the protocol's own (`VigilRenderKind`).
import type { ReactElement } from 'react';
import { isRenderComponentKind, type RenderComponentKind, type RenderData } from '@voidfab/vulpine-protocol';
import type { RenderFrame } from '@voidfab/vulpine-voice-client/presentation';
import { PanelCard, PanelPage } from '@voidfab/vulpine-voice-ui';
import { CARD_KIND, frameAsCard, isCardSpec, pageSpecOf, PANEL_BLOCK_KINDS, UNDECLARED_BY_DEFAULT, type CardSpec, type PanelBlock, type PanelBlockKind } from '@voidfab/vulpine-voice-ui-state';
import '@voidfab/vulpine-voice-ui/panels.css';
import './panelHost.css';
import { cleanDisplayMultilineText, cleanDisplayText } from '../displaySanitize';
import { isPlainObject, ownProp } from '../portrait/webpSidecar';
import { BarChart } from './BarChart';
import { HeatmapChart } from './HeatmapChart';
import { LineChart } from './LineChart';
import { RenderTable } from './RenderTable';
import { isChartSpec, isHeatmapSpec, isTableSpec, seriesValues } from './shapes';

/** A renderer draws its kind's body, or returns null for a body it cannot draw. */
export type Renderer = (data: RenderData) => ReactElement | null;

const chartBody = (data: RenderData) =>
  isChartSpec(data) && data.series.length > 0 && data.series.every((series) => seriesValues(series).length > 0) ? data : null;

/** Every kind Vigil draws: the protocol's union (`card.v1` included since the join). */
export type VigilRenderKind = RenderComponentKind;

const cleanStr = (value: string) => (typeof value === 'string' ? cleanDisplayText(value) : value);
const cleanOpt = (value: string | null | undefined) => (typeof value === 'string' ? cleanDisplayText(value) : value);
const cleanVal = (value: string | number): string | number => (typeof value === 'string' ? cleanDisplayText(value) : value);
const cleanOptVal = (value: string | number | null | undefined): string | number | null | undefined =>
  typeof value === 'string' ? cleanDisplayText(value) : value;
const cleanStrings = (items: string[]) => (Array.isArray(items) ? items.map(cleanStr) : items);
const mapObjects = <T,>(items: T[], fn: (item: T) => T): T[] =>
  (Array.isArray(items) ? items.map((item) => (isPlainObject(item) ? fn(item) : item)) : items);
const cleanObj = <T,>(value: T | null | undefined, fn: (item: T) => T): T | null | undefined =>
  (isPlainObject(value) ? fn(value) : value);
const cleanLabeled = <T extends { label: string }>(item: T): T => ({ ...item, label: cleanStr(item.label) });
const cleanLabeledDetail = <T extends { label: string; detail?: string | null }>(item: T): T => ({
  ...item,
  label: cleanStr(item.label),
  detail: cleanOpt(item.detail),
});
const cleanLabeledValueDetail = <T extends { label: string; detail?: string | null; value?: string | number | null }>(item: T): T => ({
  ...item,
  label: cleanStr(item.label),
  detail: cleanOpt(item.detail),
  value: cleanOptVal(item.value),
});

type BlockSanitizers = { readonly [K in PanelBlockKind]: (block: Extract<PanelBlock, { type: K }>) => Extract<PanelBlock, { type: K }> };

const BLOCK_SANITIZERS: BlockSanitizers = {
  'text.v1': (b) => ({ ...b, text: typeof b.text === 'string' ? cleanDisplayMultilineText(b.text) : b.text }),
  'stats.v1': (b) => ({
    ...b,
    tiles: mapObjects(b.tiles, (t) => ({
      ...t,
      label: cleanStr(t.label),
      value: cleanVal(t.value),
      unit: cleanOpt(t.unit),
      delta_unit: cleanOpt(t.delta_unit),
      caption: cleanOpt(t.caption),
    })),
  }),
  'list.v1': (b) => ({ ...b, rows: mapObjects(b.rows, (r) => ({ ...cleanLabeledValueDetail(r), unit: cleanOpt(r.unit) })) }),
  'chart.v1': (b) => ({
    ...b,
    unit: cleanOpt(b.unit),
    x: b.x ? cleanStrings(b.x) : b.x,
    series: mapObjects(b.series, cleanLabeled),
    threshold: cleanObj(b.threshold, (t) => ({ ...t, label: cleanOpt(t.label) })),
    band: cleanObj(b.band, (band) => ({ ...band, label: cleanOpt(band.label) })),
  }),
  'table.v1': (b) => ({ ...b, columns: cleanStrings(b.columns), rows: Array.isArray(b.rows) ? b.rows.map(cleanStrings) : b.rows }),
  'heatmap.v1': (b) => ({ ...b, title: cleanOpt(b.title), unit: cleanOpt(b.unit), x_labels: cleanStrings(b.x_labels), y_labels: cleanStrings(b.y_labels) }),
  'timeline.v1': (b) => ({ ...b, items: mapObjects(b.items, (i) => ({ ...cleanLabeledDetail(i), at: cleanStr(i.at) })) }),
  'progress.v1': (b) => ({ ...b, steps: mapObjects(b.steps, cleanLabeledDetail) }),
  'status.v1': (b) => ({ ...b, items: mapObjects(b.items, cleanLabeledValueDetail) }),
  'compare.v1': (b) => ({ ...b, a_label: cleanStr(b.a_label), b_label: cleanStr(b.b_label), unit: cleanOpt(b.unit), rows: mapObjects(b.rows, cleanLabeled) }),
  'breakdown.v1': (b) => ({ ...b, unit: cleanOpt(b.unit), parts: mapObjects(b.parts, cleanLabeled) }),
  'forecast.v1': (b) => ({ ...b, unit: cleanStr(b.unit), days: mapObjects(b.days, cleanLabeled) }),
  'template.v1': (b) => ({ ...b, template: cleanStr(b.template), text: cleanStr(b.text) }),
};

function sanitizeBlock(block: PanelBlock): PanelBlock {
  if (!isPlainObject(block)) return block;
  const rawType = ownProp(block, 'type');
  if (typeof rawType !== 'string') return block;
  const fn = ownProp(BLOCK_SANITIZERS, rawType);
  if (typeof fn === 'function') {
    // SAFETY: BLOCK_SANITIZERS maps each PanelBlockKind to an identity-typed sanitizer for that variant
    return Reflect.apply(fn, BLOCK_SANITIZERS, [block]) as PanelBlock;
  }
  const cleanedType = cleanDisplayText(rawType);
  const safeType = ownProp(BLOCK_SANITIZERS, cleanedType) !== undefined ? 'unknown' : cleanedType;
  // SAFETY: preserves unknown future block shape while preventing a crafted unknown type from aliasing a known block unsanitized
  return { ...block, type: safeType } as PanelBlock;
}

function sanitizeCardSpec(spec: CardSpec): CardSpec {
  return {
    ...spec,
    title: cleanDisplayText(spec.title),
    subtitle: cleanOpt(spec.subtitle),
    summary: cleanDisplayText(spec.summary),
    flag: cleanObj(spec.flag, (f) => ({ ...f, text: cleanStr(f.text) })),
    headline: cleanObj(spec.headline, (h) => ({
      ...h,
      value: cleanVal(h.value),
      unit: cleanOpt(h.unit),
      delta_unit: cleanOpt(h.delta_unit),
      caption: cleanOpt(h.caption),
    })),
    blocks: Array.isArray(spec.blocks) ? spec.blocks.map(sanitizeBlock) : spec.blocks,
    note: cleanOpt(spec.note),
  };
}

export const RENDERERS: Record<VigilRenderKind, Renderer> = {
  'bar.v1': (data) => { const spec = chartBody(data); return spec ? BarChart({ spec }) : null; },
  'sparkline.v1': (data) => { const spec = chartBody(data); return spec ? LineChart({ spec, sparkline: true }) : null; },
  'table.v1': (data) => (isTableSpec(data) && data.columns.length > 0 ? RenderTable({ spec: data }) : null),
  'line.v1': (data) => { const spec = chartBody(data); return spec ? LineChart({ spec }) : null; },
  'heatmap.v1': (data) => (isHeatmapSpec(data) ? HeatmapChart({ spec: data }) : null),
  // A card's frame is checked here; each block is checked where it is drawn (a block that cannot be drawn
  // draws its text inside the card, so the card still counts as drawn)
  'card.v1': (data) => { const spec: unknown = data; return isCardSpec(spec) ? PanelCard({ spec: sanitizeCardSpec(spec) }) : null; },
  // A script visual runs a Luau program Vigil does not run; it draws the
  // visual's card (its title, its summary, where it draws in full). Vigil never declares the kind, so the gateway
  // sends it that card itself; this row is for a frame that arrives whole anyway.
  'visual.v1': (data) => {
    const spec = frameAsCard('visual.v1', data);
    return spec ? <div className="renderVisualCard" data-kind="visual.v1">{PanelCard({ spec: sanitizeCardSpec(spec) })}</div> : null;
  },
  // A shown file's bytes are fetched and drawn by the conversation window;
  // Vigil draws its card (its name, kind and size). Vigil never declares the kind, so the gateway sends it the card.
  'file.v1': (data) => {
    const spec = frameAsCard('file.v1', data);
    return spec ? <div className="renderVisualCard" data-kind="file.v1">{PanelCard({ spec: sanitizeCardSpec(spec) })}</div> : null;
  },
  // A named web page from the gateway's registry (retro weather), in a
  // sandboxed frame (the page's scripts at its own origin, no top navigation, no popups; its sound is its own toggle).
  'page.v1': (data) => {
    const page = pageSpecOf(data);
    return page ? PanelPage({ spec: { ...page, title: cleanDisplayText(page.title), summary: cleanDisplayText(page.summary) } }) : null;
  },
  // Link activation is native first; an undeclaring frontend receives only the inert card projection.
  'links.v1': (data) => {
    const spec = frameAsCard('links.v1', data);
    return spec ? <div className="renderVisualCard" data-kind="links.v1">{PanelCard({ spec: sanitizeCardSpec(spec) })}</div> : null;
  },
};

/** The frame kinds Vigil declares at hello (`render_kinds`). `heatmap.v1` is drawn and tested,
 * but is not declared yet. `card.v1` by default. `page.v1`, a named web page
 * in a sandboxed frame. */
export const VIGIL_RENDER_KINDS: readonly RenderComponentKind[] = ['bar.v1', 'sparkline.v1', 'table.v1', 'line.v1', CARD_KIND, 'page.v1'];

/** The card's block kinds Vigil draws (all of them), declared
 * beside `card.v1` in the same `render_kinds`. */
export const VIGIL_PANEL_BLOCKS: readonly PanelBlockKind[] = PANEL_BLOCK_KINDS;

/** The card's block kinds Vigil's hello declares: all twelve but `heatmap.v1`. A card's table and heatmap blocks
 * reuse the frame kinds' bodies AND ids, so declaring the heatmap block declares
 * the heatmap frame kind too, which is not declared yet. Until then a card's heatmap block reaches Vigil as its
 * one-line text; `?declare=heatmap` declares both. `template.v1` is drawn but not declared
 * until the gateway's `[panels] templates` flag is on (`UNDECLARED_BY_DEFAULT`); `?declare=template` declares it. */
export const VIGIL_DECLARED_BLOCKS: readonly PanelBlockKind[] = VIGIL_PANEL_BLOCKS.filter(
  (kind) => kind !== 'heatmap.v1' && !UNDECLARED_BY_DEFAULT.includes(kind),
);

/** Everything Vigil's hello declares (services/gatewayClient.ts): its frame kinds and the card's block kinds
 * (each id once; `table.v1` is both), so a card reaches Vigil whole but for a heatmap block. The gateway's Admin row
 * names the frame kinds only. */
export const VIGIL_DECLARED_KINDS: readonly string[] = [...new Set<string>([...VIGIL_RENDER_KINDS, ...VIGIL_DECLARED_BLOCKS])];

/**
 * The kinds a page declares: VIGIL_DECLARED_KINDS, plus `heatmap.v1` with
 * the showcase's `?declare=heatmap` switch. The switch tries the
 * heatmap as a declared kind; Vigil's hello declares
 * VIGIL_DECLARED_KINDS alone until then. `?declare=card` is kept for old links and
 * changes nothing: the card is declared by default.
 */
export function declaredRenderKinds(search: string): readonly string[] {
  const asked = new URLSearchParams(search).getAll('declare').flatMap((value) => value.split(','));
  // `?declare=template` tries the template block once the gateway's flag is on.
  const extra = [...(asked.includes('heatmap') ? ['heatmap.v1'] : []), ...(asked.includes('template') ? ['template.v1'] : [])];
  return extra.length > 0 ? [...VIGIL_DECLARED_KINDS, ...extra] : VIGIL_DECLARED_KINDS;
}

type FallbackReason = 'unknown_kind' | 'bad_body' | 'render_failed';

/** What the registry did with a frame (the wire's `render_receipt`
 * outcome; a fallback's reason is one of the protocol's closed reasons). */
export type RenderDrawReceipt = { outcome: 'drawn' } | { outcome: 'refused'; reason: FallbackReason };

function FallbackCard({ kind, reason }: { kind: string; reason: FallbackReason }) {
  const words = reason === 'unknown_kind' ? 'This panel kind is not drawn here' : 'This panel could not be drawn';
  const cleanKind = cleanDisplayText(kind);
  return <p className="renderFallback" data-kind={cleanKind} data-reason={reason}>{words} <span className="renderKindTag">{cleanKind}</span></p>;
}

/** The frame's component, or the fallback card, and which it was. Never
 * throws. */
export function drawRenderReceipt(frame: Pick<RenderFrame, 'kind' | 'data'>): { element: ReactElement; receipt: RenderDrawReceipt } {
  const refused = (reason: FallbackReason) => ({
    element: <FallbackCard kind={frame.kind} reason={reason} />,
    receipt: { outcome: 'refused', reason } as const,
  });
  if (!isRenderComponentKind(frame.kind)) return refused('unknown_kind');
  try {
    const element = RENDERERS[frame.kind](frame.data);
    return element ? { element, receipt: { outcome: 'drawn' } } : refused('bad_body');
  } catch {
    // REASON: renderer throws are converted to render_failed fallback card receipts
    return refused('render_failed');
  }
}

/** The frame's component, or the fallback card. Never throws. */
export function drawRender(frame: Pick<RenderFrame, 'kind' | 'data'>): ReactElement {
  return drawRenderReceipt(frame).element;
}

/** The panel's heading: the chart's title, else none. */
export function renderTitle(data: RenderData): string | null {
  const title = ownProp(data, 'title');
  if (typeof title !== 'string') return null;
  const cleaned = cleanDisplayText(title);
  return cleaned.length > 0 ? cleaned : null;
}
