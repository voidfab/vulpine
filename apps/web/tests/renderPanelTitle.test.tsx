import { expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RenderFrame } from '@voidfab/vulpine-voice-client/presentation';
import { RenderPanel } from '../src/render/RenderPanel';

const frame: RenderFrame = {
  renderId: 'panel-title-fixture', kind: 'table.v1', status: 'complete',
  data: { columns: ['Item'], rows: [['A real renderer fixture']] }, ttlMs: null, turnId: null,
};
const draw = (value: RenderFrame) => renderToStaticMarkup(<RenderPanel frame={value} onDismiss={() => {}} home="rail" />);

test('untitled current visual items use the same human heading as conversation history', () => {
  const html = draw(frame);
  expect(html).toContain('aria-label="Table"');
  expect(html).toContain('class="renderTitle">Table</span>');
  expect(html).toContain('data-kind="table.v1"');
});

test('author-provided panel titles remain literal display content', () => {
  const html = draw({ ...frame, data: { ...frame.data, title: 'The operator’s <literal> & title' } });
  expect(html).toContain('class="renderTitle">The operator’s &lt;literal&gt; &amp; title</span>');
  expect(html).toContain('data-kind="table.v1"');
});

test('an unknown version keeps its exact kind in diagnostics, not as its ordinary heading', () => {
  const html = draw({ ...frame, kind: 'unrecognized.v9' });
  expect(html).toContain('class="renderTitle">Panel</span>');
  expect(html).toContain('data-kind="unrecognized.v9"');
  expect(html).toContain('data-reason="unknown_kind"');
});
