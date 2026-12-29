// The text, stats, list and table blocks. Each drawer is a plain function that computes everything first (so a
// body it cannot draw throws HERE, where PanelCard catches it and draws the block's text instead) and returns
// elements that carry no color: the look colors them by class and tone.
import type { ReactElement } from 'react';
import {
  deltaTone,
  formatDelta,
  formatValue,
  stateTone,
  valueParts,
  type Better,
  type ListBlock,
  type PanelState,
  type StatsBlock,
  type TextBlock,
} from '@voidfab/vulpine-voice-ui-state';
import { DeltaChip, panelPct, StateDot, Value } from '../parts';
import { ownProp, sanitizeUiText } from '../../textSanitize';
import {
  NUMERIC_TABLE_CELL,
  cellClassNames,
  rowClassNames,
  validateTableHints,
  type TableBlockWithHints,
} from './tableHints';

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const percent = (fraction: number) => panelPct(fraction, 2);

function need(condition: unknown, what: string): asserts condition {
  if (!condition) throw new Error(what);
}

function readDenseSlice(raw: unknown, max: number, what: string): object[] {
  need(Array.isArray(raw) && raw.length > 0, what);
  const limit = Math.min(raw.length, max);
  const out: object[] = [];
  for (let i = 0; i < limit; i += 1) {
    const item: unknown = Object.hasOwn(raw, i) ? raw[i] : undefined;
    need(typeof item === 'object' && item !== null && !Array.isArray(item), what);
    out.push(item);
  }
  return out;
}

function readBetter(raw: unknown): Better | undefined {
  return raw === 'up' || raw === 'down' ? raw : undefined;
}

function readTone(raw: unknown) {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  // SAFETY: stateTone degrades any unknown runtime string to 'quiet'.
  return stateTone(raw as PanelState);
}

/** `text.v1`: a short paragraph (the explainer). */
export function drawTextBlock(block: TextBlock): ReactElement {
  const rawText = ownProp(block, 'text');
  const text = typeof rawText === 'string' ? sanitizeUiText(rawText, { multiline: true }) : '';
  need(text.trim() !== '', 'a text block needs text');
  return <p className="pnlText">{text}</p>;
}

function tileMeter(value: unknown, ofVal: unknown, unit: string | null) {
  if (!finite(ofVal) || ofVal <= 0 || !finite(value)) return null;
  const rawShare = value / ofVal;
  const share = Number.isFinite(rawShare) ? rawShare : value > 0 ? 1 : 0;
  return { share, of: valueParts(ofVal, unit) };
}

/** `stats.v1`: one to six tiles; a tile with `of` is a meter (its value of a maximum). */
export function drawStatsBlock(block: StatsBlock): ReactElement {
  const rawTiles = readDenseSlice(ownProp(block, 'tiles'), 6, 'stats need tiles');
  const tiles = rawTiles.map((tile) => {
    const label = ownProp(tile, 'label');
    const value = ownProp(tile, 'value');
    need(typeof label === 'string' && (finite(value) || typeof value === 'string'), 'a tile needs a label and a value');
    const rawUnit = ownProp(tile, 'unit');
    const unit = typeof rawUnit === 'string' ? rawUnit : null;
    const ofVal = ownProp(tile, 'of');
    const meter = tileMeter(value, ofVal, unit);
    const rawCaption = ownProp(tile, 'caption');
    const caption = typeof rawCaption === 'string' ? sanitizeUiText(rawCaption, true) : '';
    const delta = ownProp(tile, 'delta');
    const rawDeltaUnit = ownProp(tile, 'delta_unit');
    const deltaUnit = typeof rawDeltaUnit === 'string' ? rawDeltaUnit : unit;
    return {
      label: sanitizeUiText(label, true),
      parts: valueParts(value, unit),
      delta: finite(delta) ? { text: formatDelta(delta, deltaUnit), tone: deltaTone(delta, readBetter(ownProp(tile, 'better'))) } : null,
      meter,
      // a percent of a hundred needs no "of"
      ofShown: meter !== null && !(unit === '%' && ofVal === 100),
      caption: caption !== '' ? caption : null,
      tone: readTone(ownProp(tile, 'state')),
    };
  });
  return <ul className="pnlStats" data-count={tiles.length}>
    {tiles.map((tile, i) => <li key={i} className="pnlTile" data-tone={tile.tone ?? undefined}>
      <span className="pnlLabel">{tile.tone ? <StateDot tone={tile.tone} /> : null}{tile.label}</span>
      <span className="pnlTileValue"><Value parts={tile.parts} />{tile.delta ? <DeltaChip text={tile.delta.text} tone={tile.delta.tone} /> : null}</span>
      {tile.meter ? <span className="pnlMeter" data-tone={tile.tone ?? 'accent'} aria-hidden="true"><span className="pnlMeterFill" style={{ width: percent(tile.meter.share) }} /></span> : null}
      {tile.caption || tile.ofShown
        ? <span className="pnlCaption">{tile.caption ?? <>of <Value parts={tile.meter!.of} /></>}</span>
        : null}
    </li>)}
  </ul>;
}

/** `list.v1`: up to twelve rows (a state dot, a label and its detail, a value or a change, an inline share bar). */
export function drawListBlock(block: ListBlock): ReactElement {
  const rawRowsField = ownProp(block, 'rows');
  const rawRows = readDenseSlice(rawRowsField, 12, 'a list needs rows');
  const rows = rawRows.map((row) => {
    const label = ownProp(row, 'label');
    need(typeof label === 'string', 'a row needs a label');
    const rawDetail = ownProp(row, 'detail');
    const detail = typeof rawDetail === 'string' ? sanitizeUiText(rawDetail, true) : '';
    const value = ownProp(row, 'value');
    const rawUnit = ownProp(row, 'unit');
    const unit = typeof rawUnit === 'string' ? rawUnit : null;
    const delta = ownProp(row, 'delta');
    const share = ownProp(row, 'share');
    return {
      label: sanitizeUiText(label, true),
      detail: detail !== '' ? detail : null,
      parts: finite(value) || typeof value === 'string' ? valueParts(value, unit) : null,
      delta: finite(delta) ? { text: formatDelta(delta, unit), tone: deltaTone(delta) } : null,
      tone: readTone(ownProp(row, 'state')),
      share: finite(share) ? Math.min(1, Math.max(0, share)) : null,
    };
  });
  const totalRows = Array.isArray(rawRowsField) ? rawRowsField.length : rows.length;
  const rawMore = ownProp(block, 'more');
  const extraMore = finite(rawMore) && rawMore > 0 ? Math.min(Number.MAX_SAFE_INTEGER, Math.round(rawMore)) : 0;
  const more = Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, totalRows - rows.length) + extraMore);
  const dots = rows.some((row) => row.tone);
  return <ul className="pnlList" data-dots={dots ? 'true' : 'false'}>
    {rows.map((row, i) => <li key={i} className="pnlRow" data-tone={row.tone ?? undefined}>
      {row.tone ? <StateDot tone={row.tone} /> : dots ? <span className="pnlDot" data-tone="none" aria-hidden="true" /> : null}
      <span className="pnlRowText">
        <span className="pnlRowLabel">{row.label}</span>
        {row.detail ? <span className="pnlRowDetail">{row.detail}</span> : null}
        {row.share !== null ? <span className="pnlShare" aria-hidden="true"><span className="pnlShareFill" style={{ width: percent(row.share) }} /></span> : null}
      </span>
      {row.parts || row.delta
        ? <span className="pnlRowEnd">{row.parts ? <Value parts={row.parts} /> : null}{row.delta ? <DeltaChip text={row.delta.text} tone={row.delta.tone} /> : null}</span>
        : null}
    </li>)}
    {more > 0 ? <li className="pnlMore">and <span className="pnlNum">{formatValue(more)}</span> more</li> : null}
  </ul>;
}

/** `table.v1` inside a card: up to six columns and twelve rows, scrolling sideways in its own box when it is wider. */
export function drawTableBlock(block: TableBlockWithHints): ReactElement {
  const rawColumns = ownProp(block, 'columns');
  const rawRows = ownProp(block, 'rows');
  need(Array.isArray(rawColumns) && rawColumns.length > 0 && Array.isArray(rawRows), 'a table needs columns and rows');
  const colLimit = Math.min(rawColumns.length, 6);
  const columns: string[] = [];
  for (let i = 0; i < colLimit; i += 1) {
    need(Object.hasOwn(rawColumns, i) && typeof rawColumns[i] === 'string', 'a table needs columns and rows');
    columns.push(sanitizeUiText(rawColumns[i], true));
  }
  const rowLimit = Math.min(rawRows.length, 12);
  const rows: string[][] = [];
  for (let r = 0; r < rowLimit; r += 1) {
    need(Object.hasOwn(rawRows, r) && Array.isArray(rawRows[r]), 'a row of text cells');
    const row: unknown[] = rawRows[r];
    for (let c = 0; c < row.length; c += 1) {
      need(Object.hasOwn(row, c) && typeof row[c] === 'string', 'a row of text cells');
    }
    rows.push(columns.map((_, i) => sanitizeUiText(typeof row[i] === 'string' ? row[i] : '', true)));
  }
  const hints = validateTableHints(block, columns.length, rows.length);
  return <div className="pnlTableWrap">
    <table className="pnlTable">
      <thead><tr>{columns.map((column, i) => <th key={i} scope="col" className={hints.keyColumn === i ? 'pnlKeyCol' : undefined}>{column}</th>)}</tr></thead>
      <tbody>{rows.map((row, r) => <tr key={r} className={rowClassNames(r, hints)}>{row.map((cell, c) => <td key={c} className={cellClassNames(c, cell, hints, NUMERIC_TABLE_CELL.test(cell.trim()))}>{cell}</td>)}</tr>)}</tbody>
    </table>
  </div>;
}
