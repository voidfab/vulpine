import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { BrainContextSection, brainContextLine } from '../src/operations/sections/SessionOptions';

const context = { type: 'brain_context' as const, contextUsed: 41_312, contextLimit: 256_000, input: 2_100, output: 312, cached: 38_900 };

describe('Session → Brain context', () => {
  test('one line: of the window, then the last turn', () => {
    expect(brainContextLine(context)).toBe('41.3k of 256k (16%) · last turn: in 2.1k, out 312, cached 38.9k');
    expect(brainContextLine({ ...context, contextLimit: null })).toBe('41.3k (window not reported) · last turn: in 2.1k, out 312, cached 38.9k');
    expect(brainContextLine(null)).toBe('No turn yet on this session (an older gateway sends none).');
  });

  test('the section draws the line and no control', () => {
    const html = renderToStaticMarkup(<BrainContextSection context={context} />);
    expect(html).toContain('data-options="brain-context"');
    expect(html).toContain('data-line="brain-context"');
    expect(html).toContain('41.3k of 256k (16%)');
    expect(html).not.toContain('<button');
  });
});
