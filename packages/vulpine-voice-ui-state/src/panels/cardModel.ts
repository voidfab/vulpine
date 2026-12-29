// A `card.v1` body as the drawer reads it: the slots in their fixed order (the header, the headline, one to four
// blocks, the footer note), the tones the theme colors, and the words a screen reader hears. The card is NAMED by its
// summary (the line the reply also says aloud); the rest is its description, in slot order.
import { CARD_KIND, isPanelBlockKind, type CardSpec, type PanelBlock, type PanelBlockKind } from './contract';
import { blockText } from './blockText';
import { formatDelta, isPlainObj, ownField, valueParts, type ValueParts } from './format';
import { deltaTone, stateTone, type DeltaTone, type StateTone } from './tone';
import { stripControls } from '../sanitizeText';

/** The most blocks a card draws (the contract's bound; a longer list is cut, never refused here). */
export const CARD_BLOCKS_MAX = 4;

/** The three looks the kit draws (panels.css, `[data-panel-look]`); graphite is the default. */
export const PANEL_LOOKS = ['graphite', 'field-kit', 'porcelain'] as const;
export type PanelLook = (typeof PANEL_LOOKS)[number];
export function isPanelLook(value: unknown): value is PanelLook {
  return typeof value === 'string' && PANEL_LOOKS.some((look) => look === value);
}
/** A look in words, for the labeled control. */
export const PANEL_LOOK_WORDS: Readonly<Record<PanelLook, string>> = { graphite: 'Graphite', 'field-kit': 'Field kit', porcelain: 'Porcelain' };

export type CardSlot = 'header' | 'headline' | `block:${number}` | 'note';

export type CardBlockModel = {
  index: number;
  /** The block's `type` (a kind this kit draws, or a newer one it does not). */
  kind: PanelBlockKind | string;
  known: boolean;
  block: PanelBlock;
  /** The block as one line: its accessible text and the fallback when it cannot be drawn. */
  text: string;
};

export type CardModel = {
  kind: typeof CARD_KIND;
  title: string;
  subtitle: string | null;
  summary: string;
  /** The card's accessible name: its summary. */
  name: string;
  /** The rest of the card in slot order, for a screen reader. */
  description: string;
  flag: { text: string; tone: StateTone } | null;
  headline: { parts: ValueParts; delta: { text: string; tone: DeltaTone } | null; caption: string | null } | null;
  blocks: CardBlockModel[];
  note: string | null;
  slots: CardSlot[];
};

const text = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const cleaned = stripControls(value);
  return cleaned.trim() !== '' ? cleaned : null;
};

/**
 * The frame of a card: a title, a summary and one or more blocks, each an object with a string `type`. Each block's
 * own shape is checked where it is drawn (a block that cannot be drawn draws its text; the card still draws).
 */
export function isCardSpec(value: unknown): value is CardSpec {
  if (!isPlainObj(value)) return false;
  const rawBlocks = ownField(value, 'blocks');
  if (text(ownField(value, 'title')) === null || text(ownField(value, 'summary')) === null) return false;
  if (!Array.isArray(rawBlocks) || rawBlocks.length === 0) return false;
  for (let i = 0; i < rawBlocks.length; i += 1) {
    if (!Object.hasOwn(rawBlocks, i)) return false;
    const block: unknown = rawBlocks[i];
    if (!isPlainObj(block) || typeof ownField(block, 'type') !== 'string') return false;
  }
  return true;
}

function headlineOf(raw: unknown): CardModel['headline'] {
  if (!isPlainObj(raw)) return null;
  const rawValue = ownField(raw, 'value');
  const validNumber = typeof rawValue === 'number' && Number.isFinite(rawValue);
  if (!validNumber && text(rawValue) === null) return null;
  const rawUnit = ownField(raw, 'unit');
  const unit = typeof rawUnit === 'string' ? rawUnit : null;
  const rawDelta = ownField(raw, 'delta');
  const rawDeltaUnit = ownField(raw, 'delta_unit');
  const deltaUnit = typeof rawDeltaUnit === 'string' ? rawDeltaUnit : unit;
  const rawBetter = ownField(raw, 'better');
  const better = rawBetter === 'up' || rawBetter === 'down' ? rawBetter : undefined;
  return {
    // SAFETY: rawValue was verified above as a finite number or non-empty string.
    parts: valueParts(rawValue as number | string, unit),
    delta: typeof rawDelta === 'number' && Number.isFinite(rawDelta)
      ? { text: formatDelta(rawDelta, deltaUnit), tone: deltaTone(rawDelta, better) }
      : null,
    caption: text(ownField(raw, 'caption')),
  };
}

/** The card as the drawer reads it. */
export function cardModel(spec: CardSpec): CardModel {
  const obj = isPlainObj(spec) ? spec : {};
  const rawTitle = ownField(obj, 'title');
  const rawSummary = ownField(obj, 'summary');
  const title = stripControls(typeof rawTitle === 'string' ? rawTitle : '');
  const summary = stripControls(typeof rawSummary === 'string' ? rawSummary : '');
  const rawFlag = ownField(obj, 'flag');
  const flagText = isPlainObj(rawFlag) ? text(ownField(rawFlag, 'text')) : null;
  const rawFlagState = isPlainObj(rawFlag) ? ownField(rawFlag, 'state') : undefined;
  const flag = flagText
    // SAFETY: stateTone degrades any non-PanelState runtime value to 'quiet'.
    ? { text: flagText, tone: stateTone(typeof rawFlagState === 'string' ? (rawFlagState as Parameters<typeof stateTone>[0]) : undefined) }
    : null;
  const headline = headlineOf(ownField(obj, 'headline'));
  const rawBlocksField = ownField(obj, 'blocks');
  const rawBlocks = Array.isArray(rawBlocksField) ? rawBlocksField : [];
  const blocks: CardBlockModel[] = [];
  for (let index = 0; index < rawBlocks.length && index < CARD_BLOCKS_MAX; index += 1) {
    if (!Object.hasOwn(rawBlocks, index) || !isPlainObj(rawBlocks[index])) continue;
    // SAFETY: validated non-null non-array object inspected for its own `type` field.
    const block = rawBlocks[index] as PanelBlock;
    const rawType = ownField(block, 'type');
    const typeStr = typeof rawType === 'string' ? rawType : '';
    const known = isPanelBlockKind(typeStr);
    blocks.push({
      index: blocks.length,
      kind: known ? typeStr : stripControls(typeStr),
      known,
      block,
      text: known ? blockText(block) : '',
    });
  }
  const note = text(ownField(obj, 'note'));
  const subtitle = text(ownField(obj, 'subtitle'));
  const slots: CardSlot[] = ['header', ...(headline ? ['headline' as const] : []), ...blocks.map((block) => `block:${block.index}` as const), ...(note ? ['note' as const] : [])];
  const description = stripControls([
    [title, subtitle, flag?.text].filter(Boolean).join(', '),
    headline ? [headline.parts.text, headline.delta?.text, headline.caption].filter(Boolean).join(' ') : '',
    ...blocks.map((block) => block.text),
    note ?? '',
  ].filter(Boolean).join('. '));
  return { kind: CARD_KIND, title, subtitle, summary, name: summary, description, flag, headline, blocks, note, slots };
}
