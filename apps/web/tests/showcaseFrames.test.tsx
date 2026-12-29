import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { basePaletteForMood, pluginReadingsFromCounts, pluginReadingsFromEntries } from '@voidfab/vulpine-voice-client/presentation';

import { VigilLiveCaption } from '../src/VigilKitChrome';
import { frameFor } from '../src/frame/registry';
import type { VigilFrameProps, PortraitReading } from '../src/frame/types';
import { vigilVoiceChrome } from '../src/voiceChrome';
import { testVigilSession } from './dom/harness';


const face = { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png', eyes1: 'blink.png' };
const noop = () => {};

function props(over: { liveCaption?: string; support?: Partial<PortraitReading>; operator?: Partial<PortraitReading>; ringing?: boolean } = {}): VigilFrameProps {
  const session = testVigilSession({
    phase: 'armed', connected: true, error: null, notice: null, toolActivity: { activity: null, word: null, tone: null }, liveCaption: over.liveCaption ?? '',
    pttActive: false, llmModel: 'codex', pendingModel: '', availableModels: ['codex'], showStatus: true, transcript: [], characters: [],
    startPushToTalk: async () => {}, stopTalking: noop, placeCall: async () => {}, interrupt: noop, newCall: noop, toggleStatus: noop, switchModel: noop, testCall: noop,
  });
  const plugins = over.ringing
    ? pluginReadingsFromEntries([{ continuityId: 'c1', target: 'vulpine', paneId: 'p4', status: 'blocked', observerGeneration: 1, observedAtMs: 1_000 }], [])
    : pluginReadingsFromCounts();
  return {
    session, chrome: vigilVoiceChrome({ session: 'armed', inputLevel: 0.4, outputLevel: 0 }),
    support: { set: face, name: 'Operator', level: 0, active: false, state: 'listening', ...over.support },
    operator: { set: face, name: 'You', level: 0.4, active: true, state: 'listening', ...over.operator },
    frequency: '140.85', dialogLines: [{ speaker: 'You', text: 'Keep going on the sweep.', at: '14:28' }], systemNotice: 'showcase', plugins,
    mood: { name: 'wry', palette: basePaletteForMood('wry') }, tick: 0, reducedMotion: false,
    openMemory: noop, openOperations: noop, copyTranscript: noop, openTranscript: noop,
  };
}

const render = (id: Parameters<typeof frameFor>[0], p: VigilFrameProps) => renderToStaticMarkup(<>{frameFor(id).render(p)}</>);

function element(html: string, open: string): string {
  const start = html.indexOf(open);
  if (start < 0) return '';
  const tag = /^<([a-z]+)/.exec(open)![1]!;
  let depth = 0;
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'g');
  re.lastIndex = start;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(start, m.index + m[0].length);
  }
  return html.slice(start);
}

describe('VigilLiveCaption draws the live caption (the kit dropped every partial)', () => {
  test('the words being heard are a caption row under the dialogue, never a speaker bubble', () => {
    const html = renderToStaticMarkup(<VigilLiveCaption text="  what's holding up  " />);
    expect(html).toContain('class="line liveCaption systemRow"');
    expect(html).toContain('data-kind="partial"');
    expect(html).toContain("what&#x27;s holding up");
    expect(html).not.toContain('speakerBadge');
    expect(html).not.toContain('speakerLine');
    expect(renderToStaticMarkup(<VigilLiveCaption text="   " />)).toBe('');
  });
});

describe('the incoming-call banner sits in the middle column, between the portraits', () => {
  test('Restored draws the banner as the middle column\'s first row, not across the frame top', () => {
    const html = render('restored', props({ ringing: true }));
    const mid = element(html, '<div class="rsMid"');
    expect(mid.startsWith('<div class="rsMid"><button type="button" class="rsCall"')).toBe(true);
    expect(mid).toContain('INCOMING CALL · A PANE IS WAITING');
    expect(render('restored', props())).not.toContain('rsCall');
  });
});

describe('the operator placeholder draws one frame (the portrait\'s own)', () => {
  const svg = readFileSync(new URL('../src/assets/operator/portrait.svg', import.meta.url), 'utf8');

  test('it is 5:6 like every portrait box, so object-fit:contain fills the box with no letterbox', () => {
    const [, , , w, h] = /viewBox="([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+)"/.exec(svg)!.map(Number);
    expect(w! / h!).toBeCloseTo(5 / 6, 3);
    const [, width, height] = /width="([\d.]+)" height="([\d.]+)"/.exec(svg)!.map(Number);
    expect(width! / height!).toBeCloseTo(5 / 6, 3);
  });

  test('it bakes in no border and no backdrop of its own', () => {
    expect(svg).not.toContain('stroke');
    expect(svg).not.toContain('<rect');
  });
});
