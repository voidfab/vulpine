import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';

import { blockText, templateSvgOk, type CardSpec, type TemplateBlock } from '@voidfab/vulpine-voice-ui-state';
import { PanelCard } from '../src/index';

const HERE = dirname(fileURLToPath(import.meta.url));
const CSS = readFileSync(join(HERE, '../src/panels/panels.css'), 'utf8');
const fixture = (name: string): CardSpec =>
  JSON.parse(readFileSync(join(HERE, '../../../vulpine-protocol/benchmarks/fixtures/panel-card.v1/templates', `${name}.json`), 'utf8'));

const SVG = (fill: string) =>
  `<svg class="typst-doc" viewBox="0 0 360 120" width="360pt" height="120pt" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><path fill="${fill}" d="M0 0h10v10z"/><use xlink:href="#g1"/></svg>`;

function compiled(card: CardSpec, dark = SVG('#eceef1'), light = SVG('#141112')): CardSpec {
  const [first, ...rest] = card.blocks;
  if (first?.type !== 'template.v1') throw new Error('a template card');
  const block: TemplateBlock = { ...first, svg: { dark, light, width: 360, height: 120 } };
  return { ...card, blocks: [block, ...rest] };
}

describe('the template block', () => {
  test('a compiled block draws both drawings as images; the look shows one', () => {
    const forecastCard = fixture('forecast');
    const first = forecastCard.blocks[0];
    expect(first?.type).toBe('template.v1');
    const html = renderToStaticMarkup(<PanelCard spec={compiled(forecastCard)} />);
    expect(html).toContain('class="pnlTemplate" data-template="forecast"');
    expect(html.match(/<img class="pnlTemplateArt"/g)).toHaveLength(2);
    expect(html).toContain('data-scheme="dark" src="data:image/svg+xml;charset=utf-8,%3Csvg');
    expect(html).toContain('data-scheme="light"');
    expect(html).not.toContain('<svg class="typst-doc"');
    expect(html).toContain(`alt="${first?.type === 'template.v1' ? first.text : ''}"`);
    expect(html).toContain('aspect-ratio:360 / 120');
    expect(CSS).toContain('.pnlTemplateArt[data-scheme="light"] { display: none; }');
    expect(CSS).toContain('[data-panel-look="porcelain"] .pnlTemplateArt[data-scheme="light"] { display: block; }');
  });

  test('a block the gateway did not compile draws its line', () => {
    const card = fixture('fleet-status');
    const first = card.blocks[0];
    expect(first?.type).toBe('template.v1');
    const line = first?.type === 'template.v1' ? first.text : '';
    const html = renderToStaticMarkup(<PanelCard spec={card} />);
    expect(html).not.toContain('pnlTemplateArt');
    expect(html).toContain('data-fallback="text"');
    expect(html).toContain(line);
    expect(blockText(first!)).toBe(line);
  });

  test('a drawing that is not one inert SVG is never drawn', () => {
    for (const bad of [
      SVG('#000').replace('<path', '<script>alert(1)</script><path'),
      SVG('#000').replace('<path', '<path onload="go()"'),
      SVG('#000').replace('xlink:href="#g1"', 'xlink:href="https://example.invalid/a.svg#g1"'),
      SVG('#000').replace('<path', '<foreignObject></foreignObject><path'),
      '<html></html>',
    ]) {
      expect(templateSvgOk(bad)).toBe(false);
      const html = renderToStaticMarkup(<PanelCard spec={compiled(fixture('forecast'), bad)} />);
      expect(html).not.toContain('pnlTemplateArt');
      expect(html).toContain('data-fallback="text"');
    }
    expect(templateSvgOk(SVG('#000'))).toBe(true);
  });

  test('ignores inherited prototype fields on template block and svg payload', () => {
    const dark = SVG('#eceef1');
    const light = SVG('#141112');
    const validSvg = { dark, light, width: 360, height: 120 };

    const inheritedBlock: TemplateBlock = Object.assign(
      Object.create({ template: 'spoof-tpl', text: 'spoof-alt' }),
      { type: 'template.v1' as const, svg: validSvg },
    );
    const html = renderToStaticMarkup(
      <PanelCard spec={{ title: 'T', summary: 'S', blocks: [inheritedBlock] }} />,
    );
    expect(html).toContain('data-template=""');
    expect(html).not.toContain('spoof-tpl');
    expect(html).not.toContain('spoof-alt');

    const inheritedSvgBlock: TemplateBlock = Object.assign(
      Object.create({ svg: validSvg }),
      { type: 'template.v1' as const, template: 'forecast', text: 'fallback line' },
    );
    const fallbackHtml = renderToStaticMarkup(
      <PanelCard spec={{ title: 'T', summary: 'S', blocks: [inheritedSvgBlock] }} />,
    );
    expect(fallbackHtml).not.toContain('pnlTemplateArt');
    expect(fallbackHtml).toContain('data-fallback="text"');
    expect(fallbackHtml).toContain('fallback line');
  });
});
