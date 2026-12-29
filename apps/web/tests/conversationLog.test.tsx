import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { initialTurnLog, liveJobs, reduceTurnLog, type RenderFrame, type TurnLog } from '@voidfab/vulpine-voice-client/presentation';
import { replayThroughCore } from '../../../vulpine-protocol/libs/gateway/gateway-client-ts/tests/turnLogReplay';
import { ConversationLog, panelsFloat } from '../src/ConversationLog';
import { conversationSampleWanted, SAMPLE_CONVERSATION, sampleTurnLog } from '../src/conversationSample';
import { RenderPanel } from '../src/render/RenderPanel';
import { panelSlot } from '../src/render/panelHome';
import { logFromLines, TranscriptDrawer } from '../src/TranscriptDrawer';
import { placementHint, SessionOptions } from '../src/operations/sections/SessionOptions';
import type { VigilOptions } from '../src/operations/vigilOptions';
import { DEFAULT_PANELS, persistVigilSetting, readVigilSettings, SETTING_KEYS, storedPanels, type SettingsStorage, type VigilSettings } from '../src/settings';
import { installDom, testVigilOptions, testVigilSession, waitFor, type Dom } from './dom/harness';
import { installFakeVigilGateway, loadVigilMainForTest } from './dom/sessionHarness';

const CONVERSATION_LOG_CSS = readFileSync(path.join(import.meta.dir, '..', 'src', 'conversationLog.css'), 'utf8');
const noop = () => {};
const name = (speaker: string | null) => (speaker === 'operator' ? 'Operator' : speaker ?? 'Reply');

let fixtureLog: TurnLog = initialTurnLog;
beforeAll(async () => {
  const { inputs } = await replayThroughCore();
  const end = inputs[inputs.length - 1].atMs;
  const base = Date.now() - end - 1000;
  fixtureLog = inputs.reduce((log, step) => reduceTurnLog(log, step.input, base + step.atMs), initialTurnLog);
});

const count = (html: string, pattern: RegExp) => html.match(pattern)?.length ?? 0;

describe('the fixture as the conversation log', () => {
  test('one block per entry: 28 turns, the door call and the session divider; the end marked', () => {
    const html = renderToStaticMarkup(<ConversationLog log={fixtureLog} placement="both" speakerName={name} />);
    expect(count(html, /<li class="clTurn" data-kind="turn"/g)).toBe(28);
    expect(count(html, /<li class="clTurn" data-kind="door"/g)).toBe(1);
    expect(count(html, /<li class="clDivider"/g)).toBe(1);
    expect(html).toContain('class="clEnd"');
    expect(html).toContain('>T-29<');
    expect(html).toContain('>D-17<');
    expect(html).not.toMatch(/class="(clSerial|clTag|clBadge|clJobState|clPanelStatus|clAskAnswer|clPanelNote|clEnd)"[^>]*>[^<]*[·×]/);
    expect(html).toContain('this window');
  });

  test('chips, jobs and panels where the plan puts them; ttl panels that ran out say so', () => {
    const html = renderToStaticMarkup(<ConversationLog log={fixtureLog} placement="both" speakerName={name} />);
    expect(count(html, /<li class="clChip"/g)).toBe(15);
    expect(count(html, /class="clChip" data-state="error"/g)).toBe(1);
    expect(count(html, /<li class="clJob"/g)).toBe(5);
    expect(html).toContain('stopped: you said “Stop.”');
    expect(count(html, /<figure class="clPanel"/g)).toBe(4);
    for (const kind of ['line.v1', 'heatmap.v1', 'table.v1', 'sparkline.v1']) expect(html).toContain(`<figure class="clPanel" data-kind="${kind}"`);
    expect(count(html, /data-expired="true"/g)).toBe(2);
    expect(html).toContain('updated 2 times');
    expect(html).toContain('gateway / background');
    expect(html).toContain('gateway / agents');
    expect(html).toContain('you: Yes. (confirmed by voice)');
    expect(html).toContain('cut off');
    expect(html).toContain('revised');
    expect(html).toContain('tts_adapter_failed: My voice would not start');
  });

  test('no label shows a raw tool name; nothing hex-shaped is printed for an id', () => {
    const html = renderToStaticMarkup(<ConversationLog log={fixtureLog} placement="both" speakerName={name} />);
    expect(html).not.toMatch(/\b(pi|brain)_[a-z]/);
    expect(html).not.toMatch(/vulpine-(work|bg-event)-/);
    expect(html).not.toContain('00000000-0000-4000');
  });

  test('"floating" names each panel in its turn instead of drawing it there', () => {
    const html = renderToStaticMarkup(<ConversationLog log={fixtureLog} placement="floating" speakerName={name} />);
    expect(count(html, /<figure class="clPanel"/g)).toBe(0);
    expect(count(html, /shown floating/g)).toBe(4);
  });

  test('a running job shows in the strip at the top, labeled inferred while the wire has not settled it', () => {
    const sample = sampleTurnLog(Date.now());
    expect(liveJobs(sample).map((job) => job.label)).toEqual(['Background work', 'Agent · build-pane']);
    const html = renderToStaticMarkup(<ConversationLog log={sample} placement="both" speakerName={name} />);
    expect(html).toContain('<section class="clRunning" aria-label="Running jobs">');
    expect(html).toContain('running (inferred)');
    const strip = html.slice(html.indexOf('<section class="clRunning"'), html.indexOf('</section>'));
    expect(count(strip, /<li class="clJob clJobCompact"/g)).toBe(2);
    expect(strip).not.toContain('clJobDetail');
    expect(html).toContain('data-inferred="true"');
  });

  test('an interrupted incomplete reply keeps its words but no longer shows the live writing cursor', async () => {
    let log = reduceTurnLog(initialTurnLog, { type: 'turn_started', turnId: 'interrupted', character: 'operator' }, 0);
    log = reduceTurnLog(log, { type: 'assistant_delta', turnId: 'interrupted', delta: 'Retained partial answer.' }, 1);
    log = reduceTurnLog(log, { type: 'interrupt_sent' }, 2);
    log = reduceTurnLog(log, { type: 'turn_started', turnId: 'successor', character: 'operator' }, 3);
    log = reduceTurnLog(log, { type: 'assistant_delta', turnId: 'successor', delta: 'Currently streaming answer.' }, 4);
    expect(log.turns[0]!.interrupted).toBe(true);
    expect(log.turns[0]!.replyDone).toBe(false);
    const cursor = CONVERSATION_LOG_CSS.match(/([^{}]+)\{content:"▍";/);
    expect(cursor !== null).toBe(true);
    const selector = cursor![1]!.trim().replace(/::after$/, '');
    const localDom = await installDom();
    try {
      const host = localDom.document.createElement('div');
      host.innerHTML = renderToStaticMarkup(<ConversationLog log={log} placement="both" speakerName={name} />);
      expect(host.querySelectorAll('.clReply[data-done="false"]').length).toBe(2);
      const retired = host.querySelector('.clTurn[data-interrupted="true"] .clText')!.lastElementChild!;
      const current = host.querySelector('.clTurn:not([data-interrupted]) .clText')!.lastElementChild!;
      expect(retired.textContent).toBe('Retained partial answer.');
      expect(retired.matches(selector)).toBe(false);
      expect(current.matches(selector)).toBe(true);
    } finally {
      await localDom.uninstall();
    }
  });
});

describe('one render receipt per frame, however many places draw it (spec §5.8)', () => {
  const frame: RenderFrame = {
    renderId: 'render-1', kind: 'bar.v1', status: 'complete', ttlMs: null, turnId: null,
    data: { title: 'Load, last hour', unit: 'load', series: [{ label: 'host one', values: [2.4] }, { label: 'host two', values: [3.1] }] },
  };
  const wireRender = {
    type: 'render',
    render_id: frame.renderId,
    kind: frame.kind,
    status: frame.status,
    data: frame.data,
  };

  test('live App sends exactly one render_receipt even when both the floating panel and conversation log draw the frame', async () => {
    const dom = await installDom('http://127.0.0.1:5173/?frame=restored&panels=both&conversation=sample');
    const gateway = installFakeVigilGateway();
    try {
      const { App } = await loadVigilMainForTest();
      const mounted = await dom.render(<App />);
      await waitFor(() => gateway.latest() !== null, 1500, 'conversationLog App socket');
      const socket = gateway.latest()!;
      socket.openAndHandshake();
      await waitFor(() => gateway.sentOf('start_session').length >= 1, 1500, 'conversationLog session bound');

      socket.receive(wireRender);
      await waitFor(
        () => mounted.host.querySelectorAll('aside.renderPanel').length === 1
          && mounted.host.querySelectorAll('figure.clPanel[data-kind="bar.v1"]').length === 1,
        1500,
        'both floating and inline panels drawn in App',
      );
      await waitFor(() => gateway.sentOf('render_receipt').length === 1, 1500, 'single render_receipt sent');
      expect(gateway.sentOf('render_receipt')).toEqual([
        { type: 'render_receipt', render_id: 'render-1', kind: 'bar.v1', outcome: 'drawn' },
      ]);
      let log = reduceTurnLog(initialTurnLog, { type: 'user_transcript', sessionId: 's', text: 'Show the load.', final: true }, Date.now());
      log = reduceTurnLog(log, { type: 'render', render: frame }, Date.now());
      const extra = await dom.render(<main data-panel-look="graphite">
        <RenderPanel frame={frame} onDismiss={noop} />
        <TranscriptDrawer lines={[]} liveCaption="" onCopy={noop} onClose={noop} log={log} placement="both" speakerName={name} />
      </main>);
      await waitFor(() => extra.host.querySelectorAll('.renderBarFill').length === 4, 1500, 'standalone surfaces drawn');
      expect(gateway.sentOf('render_receipt')).toHaveLength(1);
      extra.unmount();
      mounted.unmount();
    } finally {
      gateway.restore();
      await dom.uninstall();
    }
  });

  test('"in the conversation" hides the floating panel while the log still draws it; Eros always keeps panels inline', async () => {
    expect(panelsFloat('inline')).toBe(false);
    expect(panelsFloat('floating')).toBe(true);
    expect(panelsFloat('both')).toBe(true);
    expect(panelSlot({ frame: 'restored', device: 'desk', render: frame, placement: 'inline', onDismiss: noop })).toMatchObject({ inline: undefined, floating: null });
    expect(panelSlot({ frame: 'restored', device: 'desk', render: frame, placement: 'both', onDismiss: noop }).floating).not.toBeNull();

    const inlineDom = await installDom('http://127.0.0.1:5173/?frame=restored&panels=inline&conversation=sample');
    const inlineGateway = installFakeVigilGateway();
    try {
      const { App } = await loadVigilMainForTest();
      const mounted = await inlineDom.render(<App />);
      await waitFor(() => inlineGateway.latest() !== null, 1500, 'inline App socket');
      const socket = inlineGateway.latest()!;
      socket.openAndHandshake();
      await waitFor(() => inlineGateway.sentOf('start_session').length >= 1, 1500, 'inline session bound');

      socket.receive(wireRender);
      await waitFor(
        () => mounted.host.querySelectorAll('figure.clPanel[data-kind="bar.v1"]').length === 1,
        1500,
        'inline log panel drawn',
      );
      expect(mounted.host.querySelectorAll('aside.renderPanel')).toHaveLength(0);
      mounted.unmount();
    } finally {
      inlineGateway.restore();
      await inlineDom.uninstall();
    }

    const erosDom = await installDom('http://127.0.0.1:5173/?frame=eros&panels=floating');
    const erosGateway = installFakeVigilGateway();
    try {
      const { App } = await loadVigilMainForTest();
      const mounted = await erosDom.render(<App />);
      await waitFor(() => erosGateway.latest() !== null, 1500, 'eros App socket');
      const socket = erosGateway.latest()!;
      socket.openAndHandshake();
      await waitFor(() => erosGateway.sentOf('start_session').length >= 1, 1500, 'eros session bound');

      socket.receive(wireRender);
      await waitFor(
        () => mounted.host.querySelectorAll('.renderBarFill').length >= 2,
        1500,
        'eros inline panel drawn',
      );
      expect(mounted.host.querySelector('main')?.getAttribute('data-frame')).toBe('eros');
      expect(mounted.host.querySelectorAll('aside.renderPanel[data-panel-home="rail"]')).toHaveLength(1);
      expect(mounted.host.querySelectorAll('main > aside.renderPanel')).toHaveLength(0);
      mounted.unmount();
    } finally {
      erosGateway.restore();
      await erosDom.uninstall();
    }
  });

  describe('happy-dom: drawer interactions', () => {
    let dom: Dom;
    beforeAll(async () => { dom = await installDom(); });
    afterAll(async () => { await dom.uninstall(); });

    test('Esc closes the drawer and copy still copies', async () => {
      let closed = 0;
      let copied = 0;
      const mounted = await dom.render(<TranscriptDrawer lines={[]} liveCaption="" onCopy={() => { copied += 1; }} onClose={() => { closed += 1; }} log={sampleTurnLog(Date.now())} speakerName={name} />);
      const copy = /* SAFETY: test double models host platform interface */ [...mounted.host.querySelectorAll('button')].find((button) => button.textContent === 'copy with metadata') as HTMLButtonElement;
      copy.click();
      await waitFor(() => copied === 1, 2000, 'copy');
      const escape = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await waitFor(() => { escape(); return closed > 0; }, 2000, 'Esc closing the drawer');
      expect(mounted.host.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Conversation log');
      mounted.unmount();
    });
  });
});

describe('the drawer without a log (the showcase) draws its lines as turns', () => {
  test('a You line opens a turn and the next line is its reply; the clock strings are kept', () => {
    const { log, at } = logFromLines([
      { speaker: 'You', text: 'Hello?', at: '14:30:01' },
      { speaker: 'Colonel', text: 'Loud and clear.', at: '14:30:02' },
      { speaker: 'Colonel', text: 'Standing by.', at: '14:30:05' },
    ]);
    expect(log.turns.map((turn) => [turn.user?.lines[0] ?? null, turn.reply, turn.speaker])).toEqual([
      ['Hello?', 'Loud and clear.', 'Colonel'], [null, 'Standing by.', 'Colonel'],
    ]);
    expect([...at.values()]).toEqual(['14:30:01', '14:30:05']);
    const html = renderToStaticMarkup(<TranscriptDrawer lines={[{ speaker: 'You', text: 'Hello?', at: '14:30:01' }]} liveCaption="still talking" onCopy={noop} onClose={noop} />);
    expect(html).toContain('<time>14:30:01</time>');
    expect(html).toContain('still talking');
  });
});

describe('Operations → Session → Panel: the two visible options', () => {
  const stub = (panels = DEFAULT_PANELS, updates: Array<[string, unknown]> = []): VigilOptions => {
    const base = testVigilOptions();
    return testVigilOptions({
      settings: { ...base.settings, panels, observe: { on: false, sessionId: '' } },
      update: (setting, value) => { updates.push([setting, value]); },
    });
  };
  const session = testVigilSession({
    observeSwitch: null, observing: null, liveSessions: null, listSessions: () => false, sessionId: '', connected: false,
    showRender: noop, render: null, dismissRender: noop,
    replyNotice: { on: false, state: 'off' }, setReplyNotice: async () => {},
  });

  test('labeled radio groups: Panels (in the conversation, floating, both) and Panel look', () => {
    const html = renderToStaticMarkup(<SessionOptions options={stub()} session={session} onShown={noop} />);
    expect(html).toContain('role="radiogroup" aria-label="Panels"');
    expect(html).toContain('role="radiogroup" aria-label="Panel look"');
    for (const word of ['in the conversation', 'floating', 'both', 'graphite', 'field kit', 'porcelain']) expect(html).toContain(`>${word}</button>`);
    expect(html).toMatch(/aria-checked="true" class="armed">both</);
    expect(html).toMatch(/aria-checked="true" class="armed">graphite</);
    expect(html).toContain(placementHint('both').replace(/'/g, '&#x27;'));
  });

  test('a press writes the setting', async () => {
    const dom = await installDom();
    try {
      const updates: Array<[string, unknown]> = [];
      const mounted = await dom.render(<SessionOptions options={stub(DEFAULT_PANELS, updates)} session={session} onShown={noop} />);
      const press = (word: string) => (/* SAFETY: test double models host platform interface */ [...mounted.host.querySelectorAll('button')].find((button) => button.textContent === word) as HTMLButtonElement).click();
      press('in the conversation');
      press('porcelain');
      await waitFor(() => updates.length === 2, 2000, 'two updates');
      expect(updates).toEqual([['panels', { placement: 'inline', look: 'graphite' }], ['panels', { placement: 'both', look: 'porcelain' }]]);
    } finally {
      await dom.uninstall();
    }
  });

  test('the store: the URL wins, then this browser, then both + graphite; a change is mirrored', () => {
    const data = new Map<string, string>();
    const storage: SettingsStorage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value); } };
    expect(storedPanels({ search: '', storage })).toEqual({ placement: 'both', look: 'graphite' });
    data.set(SETTING_KEYS.panels, JSON.stringify({ placement: 'floating', look: 'field-kit' }));
    expect(storedPanels({ search: '', storage })).toEqual({ placement: 'floating', look: 'field-kit' });
    expect(storedPanels({ search: '?panels=inline&panelLook=porcelain', storage })).toEqual({ placement: 'inline', look: 'porcelain' });
    expect(storedPanels({ search: '?panels=sideways&panelLook=neon', storage: null })).toEqual(DEFAULT_PANELS);
    const settings: VigilSettings = { ...readVigilSettings({ env: {}, search: '', origin: 'http://127.0.0.1:5173', storage: null }), panels: { placement: 'inline', look: 'field-kit' } };
    const search = persistVigilSetting('panels', settings, { storage, location: { pathname: '/', search: '?frame=restored', hash: '' }, history: null });
    expect(search).toBe('?frame=restored&panels=inline&panelLook=field-kit');
    expect(JSON.parse(/* SAFETY: test fixture narrows runtime value to asserted type */ data.get(SETTING_KEYS.panels) as string)).toEqual({ placement: 'inline', look: 'field-kit' });
  });

  test('live App carries data-panel-look on main and passes turnLog + placement into TranscriptDrawer', async () => {
    const dom = await installDom('http://127.0.0.1:5173/?frame=restored&panels=floating&panelLook=porcelain&conversation=sample');
    const gateway = installFakeVigilGateway();
    try {
      const { App } = await loadVigilMainForTest();
      const mounted = await dom.render(<App />);
      await waitFor(
        () => mounted.host.querySelector('[role="dialog"][aria-label="Conversation log"]') !== null,
        1500,
        'sample conversation drawer opened on mount',
      );
      expect(mounted.host.querySelector('main')?.getAttribute('data-panel-look')).toBe('porcelain');
      expect(mounted.host.querySelectorAll('figure.clPanel')).toHaveLength(0);
      expect(mounted.host.textContent).toContain('shown floating');
      mounted.unmount();
    } finally {
      gateway.restore();
      await dom.uninstall();
    }
  });
});

describe('the sample conversation (`?conversation=sample`)', () => {
  test('the switch, and a sample with two chips, a running job and an inline panel in one turn', async () => {
    expect(conversationSampleWanted('?conversation=sample')).toBe(true);
    expect(conversationSampleWanted('?conversation=1')).toBe(true);
    expect(conversationSampleWanted('?conversation=nope')).toBe(false);
    expect(conversationSampleWanted('')).toBe(false);
    expect(SAMPLE_CONVERSATION.length).toBeGreaterThan(20);
    const log = sampleTurnLog(Date.now());
    const demo = log.turns[1];
    expect(demo.actions.map((action) => `${action.label}:${action.state}`)).toEqual(['background work:ok', 'show a panel:ok']);
    expect(demo.panels.map((panel) => panel.kind)).toEqual(['line.v1']);
    expect(log.jobs.find((job) => job.turnKey === demo.key)).toMatchObject({ state: 'running', inferred: true });

    const dom = await installDom('http://127.0.0.1:5173/?frame=restored');
    const gateway = installFakeVigilGateway();
    try {
      const { App } = await loadVigilMainForTest();
      const mounted = await dom.render(<App />);
      await waitFor(() => mounted.host.querySelector('main') !== null, 1500, 'default App mounted');
      expect(mounted.host.querySelector('[role="dialog"][aria-label="Conversation log"]')).toBeNull();
      mounted.unmount();
    } finally {
      gateway.restore();
      await dom.uninstall();
    }
  });
});

describe('the stylesheet\'s floor', () => {
  const css = CONVERSATION_LOG_CSS;
  const hex = (value: string) => {
    const v = value.length === 4 ? `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}` : value;
    return [1, 3, 5].map((i) => Number.parseInt(v.slice(i, i + 2), 16) / 255);
  };
  const lum = (value: string) => {
    const [r, g, b] = hex(value).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

  test('no text under 11 px (font-size and the font shorthand)', () => {
    const sizes = [...css.matchAll(/font(?:-size)?:[^;}]*?(\d*\.?\d+)(rem|px)/g)].map(([, n, unit]) => Number(n) * (unit === 'rem' ? 16 : 1));
    expect(sizes.length).toBeGreaterThan(10);
    expect(sizes.filter((size) => size < 11)).toEqual([]);
  });

  test('every text color holds 4.5:1 on the grounds it draws on', () => {
    const vars = Object.fromEntries([...css.matchAll(/--cl-([a-z]+):(#[0-9a-f]{3,6})/g)].map(([, key, value]) => [key, value]));
    for (const ground of [vars.ground, vars.well]) {
      for (const ink of ['ink', 'bright', 'quiet', 'green', 'amber', 'red', 'blue']) expect([ink, ratio(vars[ink], ground) >= 4.5]).toEqual([ink, true]);
    }
    for (const ink of ['#c9d1d9', '#c8ff1a', '#9aa3ad', '#ff5a1f']) expect([ink, ratio(ink, '#08090a') >= 4.5]).toEqual([ink, true]);
    for (const ink of ['#0d0b0c', '#3a3530', '#4a443d', '#a01c2c']) expect([ink, ratio(ink, '#ece6dc') >= 4.5]).toEqual([ink, true]);
  });

  test('motion only when the OS allows it', () => {
    expect(css).toContain('@media(prefers-reduced-motion:no-preference){.clChip[data-state="running"] .clChipMark{animation:');
    expect(css.replace(/@media\(prefers-reduced-motion:no-preference\)\{[^@]*@keyframes[^}]*\}[^}]*\}\}/, '')).not.toMatch(/animation:/);
  });
});
