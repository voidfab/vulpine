import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';


type Rule = { media: string; selectors: string[]; decls: Map<string, string> };

function parse(css: string, media: string, out: Rule[]): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  let at = 0;
  while (at < text.length) {
    const open = text.indexOf('{', at);
    if (open < 0) break;
    const head = text.slice(at, open).trim();
    let depth = 1;
    let end = open + 1;
    while (end < text.length && depth > 0) {
      if (text[end] === '{') depth += 1;
      else if (text[end] === '}') depth -= 1;
      end += 1;
    }
    const body = text.slice(open + 1, end - 1);
    if (head.startsWith('@media')) parse(body, head.slice('@media'.length).replace(/\s+/g, ''), out);
    else if (!head.startsWith('@')) {
      const decls = new Map<string, string>();
      for (const part of body.split(';')) {
        const colon = part.indexOf(':');
        if (colon > 0) decls.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim());
      }
      const selectors = head.split(',').map((s) => s.trim().replace(/\s*>\s*/g, '>').replace(/\s+/g, ' '));
      out.push({ media, selectors, decls });
    }
    at = end;
  }
  return out;
}

const src = path.join(import.meta.dir, '..', 'src');
const RULES = ['fonts/display.css', 'styles.css', 'frames.css'].flatMap((file) => parse(readFileSync(path.join(src, file), 'utf8'), '', []));

function declared(selector: string, prop: string, media = ''): string | undefined {
  let value: string | undefined;
  for (const rule of RULES) if (rule.media === media && rule.selectors.includes(selector) && rule.decls.has(prop)) value = rule.decls.get(prop);
  return value;
}

function px(size: string): number | null {
  const m = size.match(/^(-?[\d.]+)(rem|px)$/);
  if (!m) return null;
  return m[2] === 'rem' ? Number(m[1]) * 16 : Number(m[1]);
}

function contrast(fg: string, bg: string): number {
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

const OVERLAY = /^\.(operations|ops|micChoice|micLevel|pluginRows|frameTiles|moodChips|diagnostics|memory|transcriptDrawer|drawerEmpty)/;

describe('the overlays\' floor', () => {
  test('no overlay text is declared under 10 px, in any media', () => {
    const last = new Map<string, string>();
    for (const rule of RULES) {
      const size = rule.decls.get('font-size');
      if (!size) continue;
      for (const selector of rule.selectors) if (OVERLAY.test(selector)) last.set(`${rule.media} ${selector}`, size);
    }
    const under = [...last].filter(([, size]) => (px(size) ?? 99) < 10).map(([key, size]) => `${key.trim()}: ${size}`);
    expect(under).toEqual([]);
  });

  test('the keys, the corner links and the dim times meet 4.5:1 on their ground', () => {
    const grounds: Array<[string, string]> = [
      ['.rsKeys', '#071a13'],
      ['.frameCorner', '#020806'],
      ['.drawerEmpty', '#010503'],
      ['.transcriptDrawer time', '#010503'],
      ['.diagnosticsLog time', '#010806'],
      ['.pluginRows time', '#06160f'],
      ['.memoryGrid>p', '#04120d'],
      ['.operationsGrid dt', '#06160f'],
      ['.opsSummary', '#03100c'],
    ];
    const low = grounds.map(([selector, ground]) => {
      const color = declared(selector, 'color') ?? 'none';
      return { selector, color, ratio: /^#[0-9a-f]{6}$/i.test(color) ? +contrast(color, ground).toFixed(2) : 0 };
    }).filter((row) => row.ratio < 4.5);
    expect(low).toEqual([]);
  });

  test('the dialog has one column that cannot grow past a 390 px screen, and phone tabs size to their word', () => {
    expect(declared('.operationsModal', 'grid-template-columns')).toBe('minmax(0,1fr)');
    expect(declared('.opsTabs button', 'flex', '(max-width:760px)')).toBe('1 1 auto');
    expect(declared('.opsTabs button', 'min-width')).toBe('0');
  });

  test('a section that ends a row fills it, so no empty cell shows the divider color', () => {
    expect(declared('.opsPane', 'display')).toBe('flex');
    expect(declared('.opsPane', 'flex-wrap')).toBe('wrap');
    expect(declared('.opsPane .diagnosticsSection', 'flex-basis')).toBe('100%');
  });

  test('Memory\'s empty line spans the card grid in a hint face', () => {
    expect(declared('.memoryGrid>p', 'grid-column')).toBe('1/-1');
    expect(declared('.memoryGrid>p', 'font-family')).toContain('Courier New');
  });

  test('a card\'s count sits on its heading\'s row, not in a float', () => {
    expect(declared('.opsSummary', 'float')).toBeUndefined();
    expect(declared('.operationsSection h3', 'display')).toBe('flex');
  });

  test('overlay buttons are one line in an explicit line box, re-centered for the display face', () => {
    expect(declared('.operationsModal button', 'white-space')).toBe('nowrap');
    expect(declared('.operationsModal button', 'line-height')).toBe('.625');
    expect(declared('.operationsModal button', 'padding')).toContain('var(--display-drop)');
    expect(declared(':root', '--display-drop')).toBe('calc(-2 * var(--display-lift))');
    expect(declared('.operationsModal', 'line-height')).toBe('1.25');
  });

  test('a diagnostic payload wraps', () => {
    expect(declared('.diagnosticsLog code', 'white-space')).toBe('pre-wrap');
  });

  test('phone taps land at 44 px', () => {
    expect(px(declared('.micChoice select', 'height') ?? '0px')).toBeGreaterThanOrEqual(44);
    expect(px(declared('.opsToggle input[type="checkbox"]', 'height') ?? '0px')).toBeGreaterThanOrEqual(24);
    expect(declared('.opsToggle input[type="checkbox"]', 'height', '(max-width:760px)')).toBe('44px');
  });

  test('with Operations open the toast sits inside the dialog', () => {
    expect(declared('.shell:has(>.operationsOverlay)>.vigilToast', 'bottom', '(min-width:761px)')).toContain('50vh - 390px');
  });
});
