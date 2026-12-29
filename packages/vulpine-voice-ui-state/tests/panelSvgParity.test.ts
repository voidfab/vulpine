import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';

import { templateSvgOk } from '../src/panels/template';

interface PanelSvgFixture {
  readonly schema: string;
  readonly cases: readonly {
    readonly name: string;
    readonly svg: string;
    readonly expected: boolean;
  }[];
}

const fixturePath = new URL('./fixtures/panel_svg.v1.json', import.meta.url);
const fixture: PanelSvgFixture = JSON.parse(readFileSync(fixturePath, 'utf8'));

describe('panel_svg parity fixture (Rust vulpine-protocol <-> TS templateSvgOk)', () => {
  test('matches every shared golden vector', () => {
    expect(fixture.schema).toBe('vulpine.parity.panel-svg.v1');
    expect(fixture.cases.length).toBeGreaterThan(0);

    for (const c of fixture.cases) {
      expect(templateSvgOk(c.svg), `case '${c.name}'`).toBe(c.expected);
    }

    const oversized = `<svg>${'a'.repeat(384 * 1024)}</svg>`;
    expect(templateSvgOk(oversized)).toBe(false);
  });
});
