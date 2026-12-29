// The chart and heatmap blocks. The geometry comes from the view-model's unit box (chartModel, heatmapModel);
// here it becomes percentages: bars are boxes, lines are one SVG path per series in a 1000 x 1000 box drawn without
// keeping the aspect (the stroke keeps its width), and the rules, bands, the forecast's hatching, the highlight and
// every label are positioned boxes, so text never scales with the chart. The ground is a dot matrix, not grid lines.
// An x label is centered on its value (a line's first and last spill into the gutter and the well's padding).
import type { ReactElement } from 'react';
import { blockText, chartModel, heatmapModel, HEAT_LEVELS, type ChartBlock, type HeatmapSpec } from '@voidfab/vulpine-voice-ui-state';
import { sanitizeUiText } from '../../textSanitize';
import { panelPct as pct } from '../parts';

/** `chart.v1`: bars (grouped or stacked), a line, an area or steps, with a threshold, a band, a highlight and a forecast tail. */
export function drawChartBlock(block: ChartBlock): ReactElement {
  const model = chartModel(block);
  const label = blockText({ type: 'chart.v1', ...block });
  const lined = model.mark !== 'bar';
  return <figure className="pnlChart" data-mark={model.mark} data-stacked={model.stacked ? 'true' : 'false'} data-series-count={model.legend.length} aria-label={label}>
    <div className="pnlChartFrame" aria-hidden="true">
      <div className="pnlYAxis">
        {model.yTicks.map((tick) => <span key={tick.value} className="pnlTick pnlNum" style={{ bottom: pct(tick.y) }}>{tick.label}</span>)}
      </div>
      <div className="pnlPlot">
        {model.forecast ? <span className="pnlForecastZone" style={{ left: pct(model.forecast.x) }} /> : null}
        {model.band ? <span className="pnlBand" style={{ bottom: pct(model.band.y0), height: pct(Math.max(0, model.band.y1 - model.band.y0)) }}>
          {model.band.label ? <span className="pnlBandLabel">{model.band.label}</span> : null}
        </span> : null}
        {model.bars.map((bar) => <span
          key={`${bar.index}-${bar.series}`}
          className="pnlBar"
          data-series={bar.series}
          data-highlight={bar.highlighted ? 'true' : undefined}
          data-forecast={bar.forecast ? 'true' : undefined}
          data-top={bar.top ? 'true' : undefined}
          style={{ left: pct(bar.x0), width: pct(Math.max(0, bar.x1 - bar.x0)), bottom: pct(bar.y0), height: pct(Math.max(0, bar.y1 - bar.y0)) }}
        />)}
        {lined ? <svg className="pnlLines" viewBox="0 0 1000 1000" preserveAspectRatio="none" focusable="false">
          {model.lines.map((line) => line.area ? <path key={`a${line.series}`} className="pnlArea" data-series={line.series} d={line.area} /> : null)}
          {model.lines.map((line) => line.solid ? <path key={`s${line.series}`} className="pnlLine" data-series={line.series} d={line.solid} vectorEffect="non-scaling-stroke" /> : null)}
          {model.lines.map((line) => line.dashed ? <path key={`d${line.series}`} className="pnlLine" data-series={line.series} data-forecast="true" d={line.dashed} vectorEffect="non-scaling-stroke" /> : null)}
        </svg> : null}
        {lined && model.mark !== 'step' ? model.lines.map((line) => {
          const last = line.points.at(-1);
          if (!last) return null;
          return <span key={`p${line.series}`} className="pnlPoint" data-series={line.series} style={{ left: pct(last.x), bottom: pct(last.y) }} />;
        }) : null}
        {model.threshold ? <span className="pnlRule" style={{ bottom: pct(model.threshold.y) }}>
          <span
            className="pnlRuleLabel"
            data-align={model.threshold.labelAlign}
            data-side={model.threshold.labelSide}
            style={{ left: pct(model.threshold.labelX) }}
          >
            {model.threshold.label ? `${model.threshold.label} ` : ''}<span className="pnlNum">{model.threshold.text}</span>
          </span>
        </span> : null}
        {model.highlight ? <span
          className="pnlMark"
          data-align={model.highlight.align}
          data-place={model.highlight.place}
          data-on={lined ? 'line' : 'bar'}
          style={{ left: pct(model.highlight.x), bottom: pct(model.highlight.y) }}
        >
          <span className="pnlMarkLabel pnlNum">{model.highlight.text}</span>
        </span> : null}
      </div>
      {model.xTicks.length > 0 ? <div className="pnlXAxis">
        {model.xTicks.map((tick) => <span key={tick.index} className="pnlTick pnlNum" data-last={tick.last ? 'true' : undefined} style={{ left: pct(tick.x) }}>{tick.label}</span>)}
      </div> : null}
    </div>
    <ul className="pnlLegend">
      {model.legend.map((row) => <li key={row.series} className="pnlLegendRow">
        <span className="pnlSwatch" data-series={row.series} data-mark={model.mark} aria-hidden="true" />
        <span className="pnlLegendLabel">{row.label}</span>
        <span className="pnlLegendValue"><span className="pnlLegendKind">{row.kind === 'total' ? 'total' : 'last'}</span> <span className="pnlNum">{row.text}</span></span>
      </li>)}
    </ul>
  </figure>;
}

/** `heatmap.v1` inside a card: a grid of cells in four steps of the accent, the peak cell lit, sparse mono labels. */
export function drawHeatmapBlock(block: HeatmapSpec): ReactElement {
  const model = heatmapModel(block);
  const label = blockText({ type: 'heatmap.v1', ...block });
  const rawTitle = Object.hasOwn(block, 'title') ? Reflect.get(block, 'title') : undefined;
  const title = typeof rawTitle === 'string' ? sanitizeUiText(rawTitle, true) : '';
  return <figure className="pnlHeat" aria-label={title ? `${title}: ${label}` : label}>
    {title ? <figcaption className="pnlBlockTitle">{title}</figcaption> : null}
    <div className="pnlHeatFrame" aria-hidden="true">
      <div className="pnlHeatRows">{model.rows.map((row, r) => <span key={r} className="pnlHeatLabel pnlNum">{row.label}</span>)}</div>
      <div className="pnlHeatGrid" style={{ gridTemplateColumns: `repeat(${model.columns}, minmax(0, 1fr))` }}>
        {model.rows.flatMap((row, r) => row.cells.map((cell, c) => <span key={`${r}-${c}`} className="pnlCell" data-level={cell.level} data-peak={cell.peak ? 'true' : undefined} />))}
      </div>
      <span />
      <div className="pnlXAxis">
        {model.xTicks.map((tick, i, all) => <span key={tick.index} className="pnlTick pnlNum" data-align={i === 0 ? 'start' : i === all.length - 1 ? 'end' : 'middle'} style={{ left: pct(i === 0 ? 0 : i === all.length - 1 ? 1 : (tick.index + 0.5) / model.columns) }}>{tick.label}</span>)}
      </div>
    </div>
    <p className="pnlHeatScale">
      <span>less</span>
      <span className="pnlHeatRamp" aria-hidden="true">{Array.from({ length: HEAT_LEVELS + 1 }, (_, level) => <span key={level} className="pnlCell" data-level={level} />)}</span>
      <span>more</span>
      <span className="pnlHeatMax">peak <span className="pnlNum">{model.maxText}</span></span>
    </p>
  </figure>;
}
