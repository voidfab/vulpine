import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';


const css = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');
const SHOWCASE = css('showcase/showcase.css');
const FRAMES = css('frames.css');
const STYLES = css('styles.css');
const DISPLAY = css('fonts/display.css');

function atBlocks(text: string): { prelude: string; body: string }[] {
  const blocks: { prelude: string; body: string }[] = [];
  const at = /@(media|container)\b[^{]*\{/g;
  for (let m = at.exec(text); m; m = at.exec(text)) {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < text.length && depth > 0; i += 1) {
      if (text[i] === '{') depth += 1;
      else if (text[i] === '}') depth -= 1;
    }
    blocks.push({ prelude: m[0].slice(0, -1).trim(), body: text.slice(m.index + m[0].length, i - 1) });
  }
  return blocks;
}

function rule(text: string, selector: string): string {
  const at = text.indexOf(`${selector}{`);
  if (at < 0) return '';
  const start = at + selector.length + 1;
  return text.slice(start, text.indexOf('}', start));
}

const windowKeyed = (prelude: string) => /^@media\b[^{]*\bmax-width/.test(prelude);

describe('the document scrolls on html only, so the sticky bar sticks', () => {
  test('html scrolls and body does not (a body that scrolls is the bar\'s scrollport and moves with the page)', () => {
    expect(rule(SHOWCASE, 'html')).toContain('overflow:auto');
    expect(rule(SHOWCASE, 'body')).toContain('overflow:visible');
    expect(SHOWCASE).not.toMatch(/html,\s*body\{[^}]*overflow:auto/);
  });
});

describe('the frames lay out by the screen they are drawn on', () => {
  const FRAME_PHONE_SELECTORS = ['.restored{', '.rsTop{', '.rsMid{'];

  test('the shell is the size container vigil-screen (the window on the live page, a stage in the showcase)', () => {
    expect(rule(STYLES, '.shell')).toContain('container:vigil-screen/size');
  });

  test('Restored\'s phone rules are a container query on the screen, none keyed on the window', () => {
    const blocks = atBlocks(FRAMES);
    const screen = blocks.filter((b) => b.prelude === '@container vigil-screen (max-width:640px)');
    expect(screen.length).toBe(1);
    for (const selector of FRAME_PHONE_SELECTORS) expect(screen[0]!.body, selector).toContain(selector);
    for (const block of blocks.filter((b) => windowKeyed(b.prelude))) {
      for (const selector of FRAME_PHONE_SELECTORS) expect(block.body, `${block.prelude} holds ${selector}`).not.toContain(selector);
    }
    expect(screen[0]!.body).not.toMatch(/\d(vh|vw)\b/);
  });

  test('a showcase stage is a size container', () => {
    expect(rule(SHOWCASE, '.scScreen')).toContain('container:vigil-stage/size');
  });
});

describe('the bar keeps its size and its face', () => {
  test('desktop toolbar compaction uses outer spacing, never smaller control type or phone targets', () => {
    expect(rule(SHOWCASE, '.scBar')).toContain('gap:var(--vg-4) var(--vg-16)');
    expect(rule(SHOWCASE, '.scBar')).toContain('padding:var(--vg-4) 0');
    expect(rule(SHOWCASE, '.scBar button,.scBar select')).toContain('font:500 .78rem/1');
    const phone = atBlocks(SHOWCASE).find(block => block.prelude === '@media (max-width:640px)')!;
    expect(rule(phone.body, '.scBar')).toContain('gap:var(--vg-6);padding:var(--vg-8) 0');
    expect(rule(phone.body, '.scBar button,.scBar select')).toContain('min-height:44px');
  });

  test('the panel button is as wide as its longest label, in characters of the bar\'s monospace face', () => {
    expect(rule(SHOWCASE, '.scBar .scPanel')).toContain('width:calc(var(--chars) * 1ch');
    expect(rule(SHOWCASE, '.scBar button,.scBar select')).toContain('ui-monospace');
  });

  test('an enlarged phone wordmark can wrap without pushing the restoration control out of view', () => {
    const phone = atBlocks(SHOWCASE).find(block => block.prelude === '@media (max-width:640px)')!;
    expect(rule(phone.body, '.scBarHead')).toContain('flex-wrap:wrap');
    expect(rule(phone.body, '.scBarHead')).toContain('gap:var(--vg-6) var(--vg-16)');
    const title = rule(phone.body, '.scBar h1');
    expect(title).toContain('font-size:1rem');
    expect(title).toContain('max-width:100%');
    expect(title).toContain('white-space:normal');
    expect(title).toContain('overflow-wrap:anywhere');
  });

  test('the meters keep one line of their own, each with a reserved width', () => {
    const meters = rule(SHOWCASE, '.scMeters');
    expect(meters).toContain('flex-basis:100%');
    expect(meters).toContain('flex-wrap:nowrap');
    expect(rule(SHOWCASE, '.scMeters [data-meter="page"]')).toContain('min-width:');
    expect(rule(SHOWCASE, '.scMeters [data-meter="portrait"]')).toContain('min-width:');
  });

  test('the title is lifted to its ink only once its face has loaded, and takes no clicks while lifted', () => {
    expect(rule(DISPLAY, '[data-display-ready] .displayLift')).toContain('top:var(--display-lift)');
    expect(rule(SHOWCASE, '.scBar[data-display-ready] h1')).toContain('pointer-events:none');
    expect(rule(SHOWCASE, '.scBar h1')).not.toContain('top:');
  });

  test('the title is set in capitals, so its ink stays inside its line box', () => {
    expect(rule(SHOWCASE, '.scBar h1')).toContain('text-transform:uppercase');
  });

  test('the rig label is set in the bar\'s monospace face', () => {
    expect(rule(SHOWCASE, '.scRigLabel,.scRigNote')).toContain('ui-monospace');
  });
});
