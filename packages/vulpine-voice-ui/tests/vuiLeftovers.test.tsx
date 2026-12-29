import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  ContextBudgetBars,
  InflightCancel,
  TtfaStamp,
  contextBudgetBars,
  inflightCancel,
  ttfaMs,
} from '../src/index';

describe('ttfaMs', () => {
  test('stamps first audio after vad_stop and ignores inverted or missing times', () => {
    expect(ttfaMs(1000, 1250)).toBe(250);
    expect(ttfaMs(1000, 1000)).toBe(0);
    expect(ttfaMs(1250, 1000)).toBeNull();
    expect(ttfaMs(null, 1250)).toBeNull();
    expect(ttfaMs(1000, null)).toBeNull();
    expect(ttfaMs(Number.NaN, 1250)).toBeNull();
  });
});

describe('TtfaStamp', () => {
  test('renders nothing until both timestamps exist', () => {
    expect(renderToStaticMarkup(<TtfaStamp vadStopMs={null} firstAudioMs={400} />)).toBe('');
    const html = renderToStaticMarkup(<TtfaStamp vadStopMs={100} firstAudioMs={340} />);
    expect(html).toContain('data-chrome="ttfa"');
    expect(html).toContain('data-ms="240"');
  });
});

describe('contextBudgetBars', () => {
  test('always emits TTS, Conv, and Thoughts fills clamped to [0, 1]', () => {
    expect(contextBudgetBars({ tts: 0.4, conv: 2, thoughts: -1 })).toEqual([
      { id: 'tts', fill: 0.4 },
      { id: 'conv', fill: 1 },
      { id: 'thoughts', fill: 0 },
    ]);
    expect(contextBudgetBars({}).map((bar) => bar.id)).toEqual(['tts', 'conv', 'thoughts']);
  });
});

describe('ContextBudgetBars', () => {
  test('renders the closed three-bar list', () => {
    const html = renderToStaticMarkup(<ContextBudgetBars tts={0.2} conv={0.5} />);
    expect(html).toContain('data-chrome="context-budget"');
    expect(html).toContain('data-budget="tts"');
    expect(html).toContain('data-budget="conv"');
    expect(html).toContain('data-budget="thoughts"');
    expect(html).toContain('data-fill="0.00"');
    expect(html).toContain('--fill:0');
  });
});

describe('inflightCancel', () => {
  test('is visible only while inflight', () => {
    expect(inflightCancel(true)).toEqual({ visible: true, disabled: false });
    expect(inflightCancel(false)).toEqual({ visible: false, disabled: true });
  });
});

describe('InflightCancel', () => {
  test('omits the control unless a generation is inflight', () => {
    expect(renderToStaticMarkup(<InflightCancel inflight={false} />)).toBe('');
    const html = renderToStaticMarkup(<InflightCancel inflight />);
    expect(html).toContain('data-chrome="inflight-cancel"');
    expect(html).toContain('Cancel');
  });
});
