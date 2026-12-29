import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/frame/ErosFrame.css', import.meta.url), 'utf8');
function declarations(selector: string): Map<string, string> {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`Missing Eros scope: ${selector}`);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  return new Map([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(([, name, value]) => [name!, value!.trim()]));
}
const root = declarations('.frame-eros,');
const plate = new Map([...root, ...declarations('.frame-eros[data-mode="plate"]')]);
function value(tokens: Map<string, string>, name: string, seen = new Set<string>()): string {
  if (seen.has(name)) throw new Error(`Cyclic color role: ${name}`);
  seen.add(name);
  const raw = tokens.get(name);
  if (!raw) throw new Error(`Missing color role: ${name}`);
  const alias = /^var\((--[\w-]+)\)$/.exec(raw);
  if (alias) return value(tokens, alias[1]!, seen);
  if (!/^#[\da-f]{6}$/i.test(raw)) throw new Error(`Not a solid color: ${name}: ${raw}`);
  return raw;
}
function luminance(hex: string): number {
  const channels = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((channel) => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
  return channels[0]! * .2126 + channels[1]! * .7152 + channels[2]! * .0722;
}
function ratio(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high! + .05) / (low! + .05);
}
for (const [mode, tokens] of [['screen', root], ['plate', plate]] as const) {
  test(`${mode}: normal, secondary and error text clear AA on each workspace surface`, () => {
    for (const foreground of ['--workspace-text', '--workspace-muted', '--workspace-danger', '--eros-accent-text']) {
      for (const background of ['--workspace-bg', '--workspace-surface', '--workspace-field']) {
        expect(ratio(value(tokens, foreground), value(tokens, background)), `${mode} ${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(ratio(value(tokens, '--workspace-accent-ink'), value(tokens, '--workspace-accent'))).toBeGreaterThanOrEqual(4.5);
  });

  test(`${mode}: real card-kit surfaces inherit flat Eros polarity, typography and readable state roles`, () => {
    for (const [alias, target] of [
      ['--panel-ground', '--eros-raised'], ['--panel-well', '--eros-raised'],
      ['--panel-ink', '--eros-paper'], ['--panel-ink-soft', '--eros-soft'], ['--panel-quiet', '--eros-muted'],
      ['--panel-sans', '--eros-font-body'], ['--panel-mono', '--eros-font-data'],
      ['--pnl-title-font', '--eros-font-body'], ['--pnl-label-font', '--eros-font-data'],
    ]) expect(tokens.get(alias!)).toBe(`var(${target})`);
    for (const radius of ['--panel-radius', '--panel-well-radius', '--pnl-chip-radius', '--pnl-tile-radius', '--pnl-bar-radius']) expect(tokens.get(radius)).toBe('0px');
    for (const paint of ['--panel-shadow', '--pnl-brackets', '--pnl-led', '--pnl-scan']) expect(tokens.get(paint)).toBe('none');
    for (const foreground of ['--panel-ink', '--panel-ink-soft', '--panel-quiet', '--panel-accent', '--panel-good', '--panel-warn', '--panel-bad']) {
      for (const background of ['--panel-ground', '--panel-well', '--panel-good-tint', '--panel-warn-tint', '--panel-bad-tint']) {
        expect(ratio(value(tokens, foreground), value(tokens, background)), `${mode} ${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
}

function rule(selector: string): string {
  const at = css.indexOf(`\n${selector} {`);
  if (at < 0) throw new Error(`Missing Eros rule: ${selector}`);
  return css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at));
}
test('the avatar well draws a one-pixel hairline box on the Eros line token and keeps its corner brackets', () => {
  for (const tokens of [root, plate]) expect(tokens.get('--eros-line')).toMatch(/^1px solid /);
  expect(rule('.erosPresence')).toMatch(/(?:^|;)\s*border:\s*var\(--eros-line\);/);
  const brackets = rule('.erosPresence::before, .erosPresence::after');
  expect(brackets).toContain('border-color: var(--eros-crop-ink)');
  expect(brackets).toContain('position: absolute');
  expect(rule('.erosPresence::before')).toMatch(/inset:\s*-1px auto auto -1px;[^}]*border-width:\s*2px 0 0 2px/);
  expect(rule('.erosPresence::after')).toMatch(/inset:\s*auto -1px -1px auto;[^}]*border-width:\s*0 2px 2px 0/);
});
