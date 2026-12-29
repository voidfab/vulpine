// Every render frame the kit draws, as a `card.v1` body. A `card.v1` frame is its own card; the
// five chart kinds (`bar.v1`, `line.v1`, `sparkline.v1`, `table.v1`, `heatmap.v1`) become a one-block card (the chart
// or the table in the well, its title in the header), so a frontend that draws with the kit (the Glyph) draws every
// kind with one frame, one set of looks and one set of drawers. DOM-free: a frame the kit cannot draw is null here,
// and the frontend receipts it refused.
import { isRenderComponentKind, RENDER_COMPONENT_KINDS } from '@voidfab/vulpine-protocol';
import { blockText } from './blockText';
import { isCardSpec } from './cardModel';
import { PANEL_BLOCK_KINDS, type CardSpec, type ChartBlock, type PanelBlock, type PanelSeries } from './contract';
import { clip, isDenseArray, isFiniteNum as finite, isPlainObj as isObject, ownField as field } from './format';
import { PAGE_CARD_NOTE, pageSpecOf } from './page';
import { UNDECLARED_BY_DEFAULT } from './template';
import { stripControls } from '../sanitizeText';

/** Every frame kind the kit draws: the protocol's whole registry (`RenderComponentKind::ALL`). */
export const isPanelFrameKind = isRenderComponentKind;

/**
 * Frame kinds the kit draws but never declares. A script visual
 * (`visual.v1`) runs a Luau program the kit cannot run, so the kit draws only its card (title, summary, a note saying
 * where it draws in full); a kit frontend leaves the kind undeclared, and the gateway sends it that card itself and
 * says so in the brain's answer (`projected_to: card.v1`), never "drawn" for a visual the frontend did not draw.
 * Likewise a shown file (`file.v1`), whose bytes only the conversation
 * window fetches and draws; the kit draws its card (its name, kind and size).
 */
export const KIT_UNDECLARED_FRAMES: readonly string[] = ['visual.v1', 'file.v1', 'links.v1'];

/**
 * What a frontend that draws with the kit declares at hello (`render_kinds`): every frame kind but
 * `KIT_UNDECLARED_FRAMES`, then every block kind, each name once (the gateway reads both registries from the one list,
 * so `table.v1` and `heatmap.v1` declare the frame and the block, and it keeps the block kinds off the Admin row's
 * `kinds`).
 */
export const PANEL_RENDER_KINDS: readonly string[] = [...new Set<string>([...RENDER_COMPONENT_KINDS, ...PANEL_BLOCK_KINDS])].filter(
  // `template.v1` is drawn but not declared until the gateway's `[panels] templates` flag is on.
  (kind) => !UNDECLARED_BY_DEFAULT.includes(kind) && !KIT_UNDECLARED_FRAMES.includes(kind),
);

/** The note on a visual's card (the gateway's `VISUAL_CARD_NOTE`). */
export const VISUAL_CARD_NOTE = 'An interactive visual; it draws in full in the conversation window.';

/** The note on a shown file's card (the gateway's `FILE_CARD_NOTE`). */
export const FILE_CARD_NOTE = 'A file; it shows in full in the conversation window.';

/** The note on a find's chooser card (the gateway's `FILE_CHOICES_NOTE`). */
export const FILE_CHOICES_NOTE = 'Choose one in the conversation window.';

/** A chart frame's header when it names no title. */
const KIND_TITLES: Readonly<Record<'bar.v1' | 'line.v1' | 'sparkline.v1' | 'table.v1' | 'heatmap.v1', string>> = {
  'bar.v1': 'Bar chart',
  'line.v1': 'Line chart',
  'sparkline.v1': 'Trend',
  'table.v1': 'Table',
  'heatmap.v1': 'Heatmap',
};

/** A card's bounds the frame is cut to (the drawers' own: six columns and twelve rows of a table). */
const TABLE_COLUMNS = 6;
const TABLE_ROWS = 12;
const TITLE_MAX = 80;
const SUMMARY_MAX = 160;
const MAX_FRAME_ITEMS = 4096;

const cleanZero = (n: number): number => (n === 0 ? 0 : n);
const text = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const cleaned = stripControls(value).trim();
  return cleaned !== '' ? cleaned : null;
};

function readDenseFiniteValues(value: unknown, max: number): number[] | null {
  if (!isDenseArray(value, max) || value.length === 0) return null;
  const out: number[] = [];
  for (const item of value) {
    if (!finite(item)) return null;
    out.push(cleanZero(item));
  }
  return out;
}

function pointsToValues(rawPoints: readonly unknown[]): number[] | null {
  if (!isDenseArray(rawPoints, MAX_FRAME_ITEMS) || rawPoints.length === 0) return null;
  const points: Array<{ x: number; y: number }> = [];
  for (const raw of rawPoints) {
    if (!isObject(raw)) return null;
    const x = field(raw, 'x');
    const y = field(raw, 'y');
    if (!finite(x) || !finite(y)) return null;
    points.push({ x: cleanZero(x), y: cleanZero(y) });
  }
  points.sort((a, b) => a.x - b.x);
  return points.map((point) => point.y);
}

/** A series' y values: its `values`, or its `points` in x order (the chart is drawn by position, not by x). */
function seriesOf(value: unknown): PanelSeries | null {
  if (!isObject(value)) return null;
  const rawLabel = field(value, 'label');
  if (typeof rawLabel !== 'string') return null;
  const label = stripControls(rawLabel).trim();
  const values = field(value, 'values');
  const rawPoints = field(value, 'points');
  if (Array.isArray(values) && rawPoints == null) {
    const cleanValues = readDenseFiniteValues(values, MAX_FRAME_ITEMS);
    return cleanValues ? { label, values: cleanValues } : null;
  }
  if (Array.isArray(rawPoints) && values == null) {
    const ys = pointsToValues(rawPoints);
    return ys ? { label, values: ys } : null;
  }
  return null;
}

function chartCard(kind: 'bar.v1' | 'line.v1' | 'sparkline.v1', data: object): CardSpec | null {
  const rawSeries = field(data, 'series');
  if (!isDenseArray(rawSeries, 32) || rawSeries.length === 0) return null;
  const series: PanelSeries[] = [];
  for (const item of rawSeries) {
    const parsed = seriesOf(item);
    if (!parsed) return null;
    series.push(parsed);
  }
  const unit = text(field(data, 'unit'));
  const block: ChartBlock = { mark: kind === 'bar.v1' ? 'bar' : 'line', series, ...(unit ? { unit } : {}) };
  return oneBlock(kind, text(field(data, 'title')), { type: 'chart.v1', ...block }, null);
}

function isStringList(value: unknown): value is string[] {
  if (!isDenseArray(value, MAX_FRAME_ITEMS)) return false;
  for (const item of value) {
    if (typeof item !== 'string') return false;
  }
  return true;
}

function isStringMatrix(value: unknown): value is string[][] {
  if (!isDenseArray(value, MAX_FRAME_ITEMS)) return false;
  for (const row of value) {
    if (!isStringList(row)) return false;
  }
  return true;
}

function tableCard(data: object): CardSpec | null {
  const columns = field(data, 'columns');
  const rows = field(data, 'rows');
  if (!isStringList(columns) || columns.length === 0) return null;
  if (!isStringMatrix(rows)) return null;
  const cut = [
    rows.length > TABLE_ROWS ? `the first ${TABLE_ROWS} of ${rows.length} rows` : '',
    columns.length > TABLE_COLUMNS ? `${TABLE_COLUMNS} of ${columns.length} columns` : '',
  ].filter(Boolean).join(', ');
  const safeColumns = columns.map((column) => stripControls(column));
  const safeRows = rows.map((row) => row.map((cell) => stripControls(cell)));
  return oneBlock('table.v1', null, { type: 'table.v1', columns: safeColumns, rows: safeRows }, cut ? `Showing ${cut}.` : null);
}

function heatmapCard(data: object): CardSpec | null {
  const x = field(data, 'x_labels');
  const y = field(data, 'y_labels');
  const cells = field(data, 'cells');
  if (!isStringList(x) || x.length === 0 || !isStringList(y) || y.length === 0 || x.length * y.length > 16384) return null;
  if (!isDenseArray(cells) || cells.length !== y.length) return null;
  const safeCells: number[][] = [];
  for (const row of cells) {
    const parsedRow = readDenseFiniteValues(row, x.length);
    if (!parsedRow || parsedRow.length !== x.length) return null;
    safeCells.push(parsedRow);
  }
  const unit = text(field(data, 'unit'));
  const safeX = x.map((label) => stripControls(label));
  const safeY = y.map((label) => stripControls(label));
  // the title moves to the card's header (the block would draw it again)
  return oneBlock('heatmap.v1', text(field(data, 'title')), { type: 'heatmap.v1', x_labels: safeX, y_labels: safeY, cells: safeCells, ...(unit ? { unit } : {}) }, null);
}

/** One block in a card: the frame's title (or its kind's word) on top, named by the title and the block's line. */
function oneBlock(kind: keyof typeof KIND_TITLES, title: string | null, block: PanelBlock, note: string | null): CardSpec {
  const heading = clip(title ?? KIND_TITLES[kind], TITLE_MAX);
  const line = blockText(block);
  return {
    title: heading,
    summary: clip(line ? `${heading}: ${line}` : heading, SUMMARY_MAX),
    blocks: [block],
    ...(note ? { note } : {}),
  };
}

/** A script visual as its card (the gateway's `visual_card`): its title, its summary as the one block. */
function visualCard(data: object): CardSpec | null {
  const title = text(field(data, 'title'));
  const summary = text(field(data, 'summary'));
  if (!title || !summary || typeof field(data, 'script') !== 'string') return null;
  return {
    title: clip(title, TITLE_MAX),
    summary: clip(summary, SUMMARY_MAX),
    blocks: [{ type: 'text.v1', text: clip(summary, SUMMARY_MAX) }],
    note: VISUAL_CARD_NOTE,
  };
}

/** A shown file as its card (the gateway's `file_card`): its title, its summary as the one block. */
function fileCard(data: object): CardSpec | null {
  const title = text(field(data, 'title'));
  const summary = text(field(data, 'summary'));
  if (!title || !summary || typeof field(data, 'sha256') !== 'string' || typeof field(data, 'mime') !== 'string') return null;
  // A find's chooser lists its choices (the gateway's `file_card`); the choosing is the window's
  const rawChoices = field(data, 'choices');
  const choices: string[] = [];
  if (Array.isArray(rawChoices)) {
    const limit = Math.min(rawChoices.length, MAX_FRAME_ITEMS);
    for (let i = 0; i < limit && choices.length < 3; i += 1) {
      if (!Object.hasOwn(rawChoices, i)) continue;
      const entry = rawChoices[i];
      const name = isObject(entry) ? text(field(entry, 'name')) : null;
      if (name) choices.push(name);
    }
  }
  if (choices.length > 0) {
    return {
      title: clip(title, TITLE_MAX),
      summary: clip(summary, SUMMARY_MAX),
      blocks: [{ type: 'list.v1', rows: choices.map((name) => ({ label: clip(name, 60) })) }],
      note: FILE_CHOICES_NOTE,
    };
  }
  return {
    title: clip(title, TITLE_MAX),
    summary: clip(summary, SUMMARY_MAX),
    blocks: [{ type: 'text.v1', text: clip(summary, SUMMARY_MAX) }],
    note: FILE_CARD_NOTE,
  };
}

/**
 * A named web page as its card (the gateway's `page_card`): its title, its summary as the one block, and
 * the note that this panel cannot show web pages. A frontend that hosts pages draws the page itself (`PanelPage`) and
 * keeps this card for nothing but its title; one that cannot gets this card from the gateway.
 */
function pageCard(data: unknown): CardSpec | null {
  const page = pageSpecOf(data);
  if (!page) return null;
  return {
    title: clip(page.title, TITLE_MAX),
    summary: clip(page.summary, SUMMARY_MAX),
    blocks: [{ type: 'text.v1', text: clip(page.summary, SUMMARY_MAX) }],
    note: PAGE_CARD_NOTE,
  };
}

/** The inert projection for a link panel; the kit never activates or exposes its destinations. */
function linksCard(data: unknown): CardSpec | null {
  if (!isObject(data)) return null;
  const rawItems = field(data, 'items');
  if (!isDenseArray(rawItems, MAX_FRAME_ITEMS) || rawItems.length === 0) return null;
  const title = text(field(data, 'title'));
  const summary = text(field(data, 'summary'));
  if (!title || !summary) return null;
  const validItems: Array<{ label: string; detail: string | null }> = [];
  for (const raw of rawItems) {
    if (!isObject(raw)) return null;
    const label = text(field(raw, 'label'));
    if (!label) return null;
    validItems.push({ label, detail: text(field(raw, 'detail')) });
  }
  const rows = validItems.slice(0, 12).map((item) => ({
    label: clip(item.label, 60),
    ...(item.detail ? { detail: clip(item.detail, 80) } : {}),
  }));
  const extraMore = field(data, 'more');
  const safeExtra = typeof extraMore === 'number' && Number.isSafeInteger(extraMore) && extraMore > 0 ? extraMore : 0;
  const more = Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, rawItems.length - rows.length) + safeExtra);
  return {
    title: clip(title, TITLE_MAX),
    summary: clip(summary, SUMMARY_MAX),
    blocks: [{ type: 'list.v1', rows, ...(more > 0 ? { more } : {}) }],
  };
}

/**
 * A render frame's body as the card the kit draws, or null when the kind is not one the kit draws or the body is not
 * the kind's shape. A `card.v1` body is checked as a card (each block is checked where it is drawn).
 */
export function frameAsCard(kind: string, data: unknown): CardSpec | null {
  if (!isObject(data)) return null;
  switch (kind) {
    case 'links.v1':
      return linksCard(data);
    case 'card.v1':
      return isCardSpec(data) ? data : null;
    case 'bar.v1':
    case 'line.v1':
    case 'sparkline.v1':
      return chartCard(kind, data);
    case 'table.v1':
      return tableCard(data);
    case 'heatmap.v1':
      return heatmapCard(data);
    case 'visual.v1':
      return visualCard(data);
    case 'file.v1':
      return fileCard(data);
    case 'page.v1':
      return pageCard(data);
    default:
      return null;
  }
}
