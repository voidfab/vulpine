// The timeline, progress and status blocks: things in order or in a state. A state is a tone (the look colors
// it), a glyph drawn by CSS (done is filled, pending is dashed, failed is crossed) and, always, a word.
import { Fragment, type ReactElement } from 'react';
import { progressModel, statusModel, timelineModel, type ProgressBlock, type StatusBlock, type TimelineBlock } from '@voidfab/vulpine-voice-ui-state';
import { StateDot } from '../parts';

/** `timeline.v1`: up to twelve items in the order given, on a rail, with the NOW line after `now_after`. */
export function drawTimelineBlock(block: TimelineBlock): ReactElement {
  const model = timelineModel(block);
  return <ol className="pnlTimeline">
    {model.items.slice(0, 12).map((item, i) => <Fragment key={i}>
      <li className="pnlEvent" data-tone={item.tone} data-past={item.past ? 'true' : undefined}>
        <span className="pnlAt pnlNum">{item.at}</span>
        <span className="pnlNode" data-tone={item.tone} aria-hidden="true" />
        <span className="pnlEventText">
          <span className="pnlEventLabel">{item.label}</span>
          {item.detail ? <span className="pnlEventDetail">{item.detail}</span> : null}
        </span>
        {item.word ? <span className="pnlStateWord" data-tone={item.tone}>{item.word}</span> : null}
      </li>
      {model.nowAfter === i ? <li className="pnlNow"><span className="pnlNowLabel">now</span></li> : null}
    </Fragment>)}
  </ol>;
}

/** `progress.v1`: a segmented bar (one segment per step), the count, and each step with its glyph and its word. */
export function drawProgressBlock(block: ProgressBlock): ReactElement {
  const model = progressModel(block);
  const steps = model.steps.slice(0, 12);
  return <div className="pnlProgress">
    <div className="pnlProgressHead">
      <span className="pnlSegments" aria-hidden="true">{steps.map((step, i) => <span key={i} className="pnlSeg" data-tone={step.tone} />)}</span>
      <span className="pnlCount"><span className="pnlNum">{model.done}</span> of <span className="pnlNum">{model.total}</span> done</span>
    </div>
    <ol className="pnlSteps">
      {steps.map((step, i) => <li key={i} className="pnlStep" data-tone={step.tone} data-state={step.state}>
        <span className="pnlStepGlyph" data-tone={step.tone} data-state={step.state} aria-hidden="true" />
        <span className="pnlStepText">
          <span className="pnlStepLabel">{step.label}</span>
          {step.detail ? <span className="pnlStepDetail">{step.detail}</span> : null}
        </span>
        <span className="pnlStateWord" data-tone={step.tone}>{step.word}</span>
      </li>)}
    </ol>
  </div>;
}

/** `status.v1`: the counts per state, then a grid of up to twenty-four items (an item in trouble is outlined). */
export function drawStatusBlock(block: StatusBlock): ReactElement {
  const model = statusModel(block);
  const items = model.items.slice(0, 24);
  return <div className="pnlStatus" data-worst={model.worst}>
    <p className="pnlStatusSummary">
      {model.summary.map((count, i) => {
        const [n, ...words] = count.text.split(' ');
        return <span key={i} className="pnlStatusCount" data-tone={count.tone}><StateDot tone={count.tone} /><span className="pnlNum">{n}</span> {words.join(' ')}</span>;
      })}
    </p>
    <ul className="pnlStatusGrid" data-count={items.length}>
      {items.map((item, i) => <li key={i} className="pnlStatusItem" data-tone={item.tone} data-state={item.state}>
        <span className="pnlStatusHead"><StateDot tone={item.tone} /><span className="pnlStatusLabel">{item.label}</span></span>
        {item.valueText ? <span className="pnlStatusValue pnlNum">{item.valueText}</span> : null}
        {item.detail ? <span className="pnlStatusDetail">{item.detail}</span> : null}
        <span className="pnlStateWord" data-tone={item.tone}>{item.word}</span>
      </li>)}
    </ul>
  </div>;
}
