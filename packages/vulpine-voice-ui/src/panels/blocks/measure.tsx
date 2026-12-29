// The compare, breakdown and forecast blocks: amounts against each other. A comparison is a dumbbell per row (the
// before hollow, the after filled, the change tinted by `better`); a breakdown is one proportion bar and its legend; a
// forecast is a row per day with the day's range on the week's scale.
import type { ReactElement } from 'react';
import { breakdownModel, compareModel, forecastModel, type BreakdownBlock, type CompareBlock, type ForecastBlock } from '@voidfab/vulpine-voice-ui-state';
import { DeltaChip, panelPct as pct, SkyIcon } from '../parts';

/** `compare.v1`: up to twelve rows of two numbers (a before and an after). */
export function drawCompareBlock(block: CompareBlock): ReactElement {
  const model = compareModel(block);
  return <div className="pnlCompare">
    <p className="pnlCompareKey">
      <span className="pnlKey" data-end="a"><span className="pnlPin" data-end="a" aria-hidden="true" />{model.aLabel}</span>
      <span className="pnlKey" data-end="b"><span className="pnlPin" data-end="b" aria-hidden="true" />{model.bLabel}</span>
    </p>
    <ul className="pnlCompareRows">
      {model.rows.slice(0, 12).map((row, i) => <li key={i} className="pnlCompareRow" data-tone={row.delta.tone}>
        <span className="pnlCompareLabel">{row.label}</span>
        <span className="pnlTrack" aria-hidden="true">
          <span className="pnlSpan" data-tone={row.delta.tone} style={{ left: pct(Math.min(row.a.x, row.b.x)), width: pct(Math.abs(row.b.x - row.a.x)) }} />
          <span className="pnlPin" data-end="a" style={{ left: pct(row.a.x) }} />
          <span className="pnlPin" data-end="b" data-tone={row.delta.tone} style={{ left: pct(row.b.x) }} />
        </span>
        <span className="pnlCompareValues"><span className="pnlNum">{row.a.text}</span><span className="pnlArrow" aria-label="to">→</span><span className="pnlNum">{row.b.text}</span></span>
        <DeltaChip text={row.delta.text} tone={row.delta.tone} />
      </li>)}
    </ul>
  </div>;
}

/** `breakdown.v1`: up to eight parts of a whole (the rest of a larger total hatched). */
export function drawBreakdownBlock(block: BreakdownBlock): ReactElement {
  const model = breakdownModel(block);
  const parts = model.parts.slice(0, 8);
  return <div className="pnlBreakdown">
    <div className="pnlProportion" aria-hidden="true">
      {parts.map((part) => part.share > 0 ? <span key={part.cat} className="pnlPart" data-cat={part.cat} style={{ width: pct(part.share) }} /> : null)}
      {model.rest ? <span className="pnlPart" data-cat="rest" style={{ width: pct(model.rest.share) }} /> : null}
    </div>
    <ul className="pnlParts">
      {parts.map((part) => <li key={part.cat} className="pnlPartRow">
        <span className="pnlSwatch" data-cat={part.cat} aria-hidden="true" />
        <span className="pnlPartLabel">{part.label}</span>
        <span className="pnlNum pnlPartValue">{part.text}</span>
        <span className="pnlNum pnlPartShare">{part.shareText}</span>
      </li>)}
      {model.rest ? <li className="pnlPartRow" data-rest="true">
        <span className="pnlSwatch" data-cat="rest" aria-hidden="true" />
        <span className="pnlPartLabel">the rest</span>
        <span className="pnlNum pnlPartValue">{model.rest.text}</span>
        <span className="pnlNum pnlPartShare">{model.rest.shareText}</span>
      </li> : null}
    </ul>
    <p className="pnlTotal">total <span className="pnlNum">{model.totalText}</span></p>
  </div>;
}

/** `forecast.v1`: up to ten days, each with its sky, its low and high on the week's range, and the chance of rain. */
export function drawForecastBlock(block: ForecastBlock): ReactElement {
  const model = forecastModel(block);
  return <ul className="pnlWeek">
    {model.rows.slice(0, 10).map((day, i) => <li key={i} className="pnlDay" data-today={day.today ? 'true' : undefined} data-wet={day.wet ? 'true' : undefined}>
      <span className="pnlDayLabel">{day.label}</span>
      <SkyIcon sky={day.sky} />
      <span className="pnlNum pnlLow">{day.lowText}</span>
      <span className="pnlRange" aria-hidden="true"><span className="pnlRangeFill" style={{ left: pct(day.from), width: pct(Math.max(0.04, day.to - day.from)) }} /></span>
      <span className="pnlNum pnlHigh">{day.highText}</span>
      <span className="pnlNum pnlPrecip">{day.precipText ?? ''}</span>
    </li>)}
  </ul>;
}
