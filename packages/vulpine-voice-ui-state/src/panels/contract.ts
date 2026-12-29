// The `card.v1` contract as the panel kit reads it. At the
// join the provisional mirror became these re-exports of the generated bindings (`@voidfab/vulpine-protocol`,
// ts-rs from libs/gateway/gateway-protocol/src/panel_card.rs): every kit file imports the contract from here only, and tsc over
// the kit against the generated types is the proof the mirror matched. The two mismatches the join found were
// names only, fixed toward the generated side: the header flag is `PanelFlag` and the headline `PanelHeadline`.
import type { ChartMark, PanelState, RenderComponentKind, Sky } from '@voidfab/vulpine-protocol';

export type {
  Better,
  BreakdownBlock,
  BreakdownPart,
  CardSpec,
  ChartBlock,
  ChartMark,
  CompareBlock,
  CompareRow,
  ForecastBlock,
  ForecastDay,
  HeatmapSpec,
  ListBlock,
  ListRow,
  PageSpec,
  PanelBand,
  PanelBlock,
  PanelBlockKind,
  PanelFlag,
  PanelHeadline,
  PanelSeries,
  PanelState,
  PanelThreshold,
  PanelValue,
  ProgressBlock,
  ProgressStep,
  Sky,
  StatsBlock,
  StatTile,
  StatusBlock,
  StatusItem,
  TableSpec,
  TemplateBlock,
  TemplateSvg,
  TextBlock,
  TimelineBlock,
  TimelineItem,
} from '@voidfab/vulpine-protocol';

/** Every block kind the contract knows, in the Rust registry's order (`PanelBlockKind::ALL`). */
export { isPanelBlockKind, PANEL_BLOCK_KINDS } from '@voidfab/vulpine-protocol';

/** The frame kind a card travels under: the protocol's own `RenderComponentKind` row. */
export const CARD_KIND = 'card.v1' satisfies RenderComponentKind;
export type CardKind = typeof CARD_KIND;

export const PANEL_STATES: readonly PanelState[] = ['ok', 'warn', 'bad', 'idle', 'active', 'pending', 'done', 'failed', 'skipped'];
export const SKIES: readonly Sky[] = ['clear', 'partly', 'cloudy', 'fog', 'drizzle', 'rain', 'snow', 'sleet', 'storm', 'wind'];
export const CHART_MARKS: readonly ChartMark[] = ['bar', 'line', 'area', 'step'];
