// The panel kit's view-model, DOM-free: the `card.v1` contract (the generated protocol types,
// re-exported since the join), number formatting, tones, scales and the per-block models the drawers read.
export * from './contract';
export { clip, formatDelta, formatNumber, formatShare, formatValue, MINUS, valueParts, type ValueParts } from './format';
export { deltaTone, stateTone, stateWord, STATE_WORDS, worstState, type DeltaTone, type StateTone } from './tone';
export { niceScale, unitY, type NiceScale } from './scale';
export {
  chartModel,
  type ChartBar,
  type ChartLegendRow,
  type ChartLine,
  type ChartModel,
  type ChartPointXY,
  type ChartXTick,
  type ChartYTick,
} from './chartModel';
export {
  breakdownModel,
  compareModel,
  forecastModel,
  heatmapModel,
  HEAT_LEVELS,
  progressModel,
  statusModel,
  timelineModel,
  type BreakdownModel,
  type CompareModel,
  type ForecastModel,
  type HeatmapModel,
  type ProgressModel,
  type StatusModel,
  type TimelineModel,
} from './blockModels';
export { blockText, BLOCK_TEXT_MAX } from './blockText';
// The template block's drawing, checked, and the kinds not declared by default
export { svgDataUri, templateDrawing, templateSvgOk, UNDECLARED_BY_DEFAULT } from './template';
// Every render frame (the five chart kinds and card.v1) as a card body, and what a kit frontend declares
export {
  FILE_CARD_NOTE,
  FILE_CHOICES_NOTE,
  frameAsCard,
  isPanelFrameKind,
  KIT_UNDECLARED_FRAMES,
  PANEL_RENDER_KINDS,
  VISUAL_CARD_NOTE,
} from './frameCard';
// A named web page, its frame's sandbox and its card's note
export { PAGE_CARD_NOTE, PAGE_FRAME_SANDBOX, PAGE_KIND, PAGE_LOAD_FAILED_WORDS, PAGE_LOAD_TIMEOUT_MS, pageSpecOf, pageUrlOk } from './page';
export {
  CARD_BLOCKS_MAX,
  cardModel,
  isCardSpec,
  isPanelLook,
  PANEL_LOOK_WORDS,
  PANEL_LOOKS,
  type CardBlockModel,
  type CardModel,
  type CardSlot,
  type PanelLook,
} from './cardModel';
// A shown panel held while a hand is on it (the Glyph's card and Vigil's render panel)
export { holdPanel, NO_PANEL_HOLD, PANEL_HOLD_GRACE_MS, panelTimerDelay, releasePanel, type PanelHold } from './hold';
