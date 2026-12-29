import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { useEffect } from 'react';
import { avatarRigLine, pluginReadingsFromCounts, rigReportControl, rigReportKey, type RigReport } from '@voidfab/vulpine-voice-client/presentation';
import type { LiveSessionsEvent, VoiceDiagnosticEntry } from '@voidfab/vulpine-voice-client';
import { OperationsPanel, type OperationsTab } from '../src/operations/OperationsPanel';
import { LookOptions, knobFill, roamAfterLabel } from '../src/operations/sections/LookOptions';
import { observeStatus, sampleLabel, SessionOptions, sessionOptionLabel } from '../src/operations/sections/SessionOptions';
import { DiagnosticsOptions, rigLine, rigReportWord, wakeLockWord } from '../src/operations/sections/DiagnosticsOptions';
import { useVigilOptions, type VigilOptions } from '../src/operations/vigilOptions';
import { VULPI_AVATAR_CLIPS } from '../src/portrait/avatarRequest';
import { RIG_ROAM_AFTER_MS } from '../src/portrait/manifest';
import {
  observeSwitchOf, persistVigilSetting, portraitSettingOf, readVigilSettings, searchWithSetting, SETTING_KEYS, storedObserve,
  type SettingsStorage, type VigilSettings,
} from '../src/settings';
import type { VigilSession } from '../src/session/useVigilSession';
import { testVigilSession } from './dom/harness';
import { vigilVoiceChrome } from '../src/voiceChrome';
import { clipFetch, installDom, waitFor, type Dom } from './dom/harness';

type JsonValue = string | number | boolean | null | undefined | readonly JsonValue[] | { [key: string]: JsonValue };
type JsonRecord = Record<string, JsonValue>;

const ORIGIN = 'http://127.0.0.1:5173';
const noop = () => {};

function memoryStorage(seed: JsonRecord = {}): SettingsStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(seed).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]));
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value); } };
}

const read = (search = '', storage: SettingsStorage | null = null, env: JsonRecord = {}) => readVigilSettings({ env, search, origin: ORIGIN, storage });

describe('the settings store: the URL, then this browser, then the build', () => {
  test('nothing set: the faces, roam at the rig default, no effect, not observing', () => {
    expect(read()).toEqual({
      portrait: { kind: 'portrait', folder: '/clips', model: '/live2d' },
      roamAfterMs: RIG_ROAM_AFTER_MS,
      effect: { kind: 'none', cell: 10, tint: 0, scanlines: 0.35 },
      observe: { on: false, sessionId: '' },
      decode: { composeAtScale: true },
      panels: { placement: 'both', look: 'graphite' },
      motionPlan: true,
      room: '',
      openOnShow: true,
      avatarHood: true,
    });
  });

  test('the build env is the default; a stored choice wins over it; the URL wins over both', () => {
    const env = { VITE_VULPINE_VIGIL_PORTRAIT: 'clip', VITE_VULPINE_VIGIL_CLIPS: '/fox', VITE_VULPINE_VIGIL_EFFECT: 'ascii' };
    expect(read('', null, env).portrait).toEqual({ kind: 'clip', folder: '/fox', model: '/live2d' });
    expect(read('', null, env).effect.kind).toBe('ascii');
    const storage = memoryStorage({ [SETTING_KEYS.portrait]: { kind: 'portrait', folder: '/elsewhere' }, [SETTING_KEYS.effect]: { kind: 'none', cell: 20 } });
    expect(read('', storage, env).portrait).toEqual({ kind: 'portrait', folder: '/elsewhere', model: '/live2d' });
    expect(read('', storage, env).effect).toEqual({ kind: 'none', cell: 20, tint: 0, scanlines: 0.35 });
    const url = read('?portrait=clip&clips=/from-link&effect=ascii&roamAfter=10&observe=abc', storage, env);
    expect(url.portrait).toEqual({ kind: 'clip', folder: '/from-link', model: '/live2d' });
    expect(url.effect.kind).toBe('ascii');
    expect(url.effect.cell).toBe(20);
    expect(url.roamAfterMs).toBe(10_000);
    expect(url.observe).toEqual({ on: true, sessionId: 'abc' });
    expect(read('?observe', storage).observe).toEqual({ on: true, sessionId: '' });
  });

  test('a stored value outside its shape reads as the default (bad JSON, a knob out of range, a long id)', () => {
    const storage = memoryStorage({
      [SETTING_KEYS.portrait]: '{not json', [SETTING_KEYS.effect]: { kind: 'hologram', cell: 900 },
      [SETTING_KEYS.roamAfterMs]: { ms: -5 }, [SETTING_KEYS.observe]: { on: true, sessionId: 'x'.repeat(65) },
    });
    const settings = read('', storage);
    expect(settings.portrait.kind).toBe('portrait');
    expect(settings.effect.kind).toBe('none');
    expect(settings.effect.cell).toBe(64);
    expect(settings.roamAfterMs).toBe(RIG_ROAM_AFTER_MS);
    expect(storedObserve(storage)).toEqual({ on: true, sessionId: '' });
  });

  test('a change is remembered under its own key and written into the address bar (the rest of the query kept)', () => {
    const storage = memoryStorage();
    const replaced: string[] = [];
    const targets = { storage, location: { pathname: '/', search: '?frame=restored&effect=none', hash: '#x' }, history: { replaceState: (_s: unknown, _t: string, url?: string | URL | null) => { replaced.push(String(url)); } } };
    const next: VigilSettings = { ...read(), effect: { kind: 'ascii', cell: 12, tint: 0.5, scanlines: 0.2 } };
    expect(persistVigilSetting('effect', next, targets)).toBe('?frame=restored&effect=ascii');
    expect(JSON.parse(storage.data.get(SETTING_KEYS.effect)!)).toEqual({ kind: 'ascii', cell: 12, tint: 0.5, scanlines: 0.2 });
    expect(replaced).toEqual(['/?frame=restored&effect=ascii#x']);
    const fox: VigilSettings = { ...next, portrait: { kind: 'clip', folder: '/clips' }, roamAfterMs: 300_000, observe: { on: true, sessionId: '' } };
    expect(searchWithSetting('', 'portrait', fox)).toBe('?portrait=clip&clips=%2Fclips');
    expect(searchWithSetting('?portrait=clip&clips=%2Fclips', 'portrait', { ...fox, portrait: { kind: 'portrait', folder: '/clips' } })).toBe('?portrait=portrait');
    expect(searchWithSetting('', 'roamAfterMs', fox)).toBe('?roamAfter=300');
    expect(searchWithSetting('?a=1', 'observe', fox)).toBe('?a=1&observe');
    expect(searchWithSetting('?observe=abc', 'observe', { ...fox, observe: { on: false, sessionId: 'abc' } })).toBe('');
    persistVigilSetting('roamAfterMs', fox, targets);
    expect(JSON.parse(storage.data.get(SETTING_KEYS.roamAfterMs)!)).toEqual({ ms: 300_000 });
  });

  test('a storage that throws keeps the page working (a private window)', () => {
    const throwing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(read('', throwing).portrait.kind).toBe('portrait');
    expect(() => persistVigilSetting('effect', read(), { storage: throwing, location: { pathname: '/', search: '', hash: '' }, history: null })).not.toThrow();
  });

  test('the fox folder follows clipsFolderParam: http(s) or a path on this origin, anything else refused', () => {
    expect(portraitSettingOf({ kind: 'portrait', folder: 'javascript:alert(1)' }, ORIGIN)).toEqual({ kind: 'portrait' });
    expect(portraitSettingOf({ kind: 'clip', folder: '/clips' }, ORIGIN)).toEqual({ kind: 'clip', folder: `${ORIGIN}/clips` });
    expect(portraitSettingOf({ kind: 'clip', folder: 'javascript:alert(1)' }, ORIGIN)).toBe('refused');
  });

  test('the observe switch a choice binds with: off, the gateway picks, or an id', () => {
    expect(observeSwitchOf({ on: false, sessionId: 'abc' })).toBeNull();
    expect(observeSwitchOf({ on: true, sessionId: ' ' })).toBe(true);
    expect(observeSwitchOf({ on: true, sessionId: 'abc' })).toBe('abc');
  });
});

function optionsStub(overrides: Partial<VigilOptions> = {}): VigilOptions & { calls: unknown[][] } {
  const calls: unknown[][] = [];
  const settings = read();
  return /* SAFETY: test double supplies fields exercised by this case */ {
    calls, settings, update: /* SAFETY: test double supplies fields exercised by this case */ ((name: string, value: unknown) => { calls.push(['update', name, value]); }) as VigilOptions['update'],
    portraitStatus: 'the persona faces draw', supportRig: undefined, rigNames: [], roamNow: false, setRoamNow: (on: boolean) => { calls.push(['roamNow', on]); },
    supportEffect: null, effectStats: null, camera: { state: 'off', word: 'off', start: () => { calls.push(['camera', 'start']); }, stop: () => { calls.push(['camera', 'stop']); }, choice: { deviceId: '', deviceLabel: '' }, cameras: [], choose: (next) => { calls.push(['camera', 'choose', next]); }, refresh: noop },
    operatorFeed: {}, lastRig: null, reportRig: noop, caption: '', applyObserve: (choice) => { calls.push(['applyObserve', choice]); },
    ...overrides,
  } as VigilOptions & { calls: unknown[][] };
}

function session(overrides: Partial<VigilSession> = {}): VigilSession {
  return testVigilSession({
    phase: 'idle', gatewayMood: '', notice: null, toolActivity: { activity: null, word: null, tone: null }, transcript: [], assistantResponse: '',
    supportCharacter: 'operator', characters: [], inputLevel: 0, outputLevel: 0, error: null, connected: true, liveCaption: '', sttStatus: 'PTT idle',
    llmModel: 'codex', pendingModel: '', availableModels: ['codex'], pttActive: false, showStatus: true, autoMicEnabled: true, sessionId: 's1',
    diagnostics: [], micChoice: { deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false }, micDevices: [], micFault: '', actionNotice: null,
    render: null, dismissRender: noop, requestAvatar: noop, showRender: noop, liveSessions: null, listSessions: () => false, offersControl: () => false,
    observeSwitch: null, observing: null,
    linkRow: 'linked',
    replyNotice: { on: false, state: 'off' }, setReplyNotice: async () => {},
    ...overrides,
  });
}

const runtime = { gatewayUrl: 'ws://127.0.0.1:9/voice', agent: 'operator', workspace: '', loadout: 'vigil', persona: '', model: '', debugTraces: false, bargeInMinimumLevel: 0.18 };

function panel(tab: OperationsTab, options?: VigilOptions, vigil = session()): string {
  return renderToStaticMarkup(<OperationsPanel
    session={vigil} runtime={runtime} chrome={vigilVoiceChrome({ session: 'idle' })} plugins={pluginReadingsFromCounts()} mirror={null}
    frameChoice="auto" activeFrame="restored" onChooseFrame={noop} pinnedMood="" shownMood="steady" onPinMood={noop}
    initialTab={tab} onCopyTranscript={noop} onCopyDiagnostics={noop} onClose={noop}
    {...(options ? { options } : {})}
  />);
}

function pane(html: string, tab: OperationsTab): string {
  const start = html.indexOf(`id="ops-pane-${tab}"`);
  const next = html.indexOf('class="opsPane"', start + 1);
  return html.slice(start, next < 0 ? undefined : next);
}

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

describe('Operations → Look: Support portrait, Effect, Camera', () => {
  test('the three sections are labeled under Frame (Mood color is hidden while no frame draws mood.palette)', () => {
    const look = text(pane(panel('look', optionsStub()), 'look'));
    expect(look).not.toContain('Mood color');
    for (const label of ['Support portrait', 'faces', 'fox (clip rig)', 'Effect', 'none', 'ascii', 'Camera', 'off', 'on']) expect(look).toContain(label);
    expect(look).not.toContain(['col', 'our'].join(''));
    expect(look.indexOf('Frame')).toBeLessThan(look.indexOf('Support portrait'));
  });

  test('without the options (the showcase) Look draws only Frame (Mood color is hidden)', () => {
    const look = text(pane(panel('look'), 'look'));
    expect(look).not.toContain('Mood color');
    expect(look).not.toContain('Support portrait');
  });

  test('the fox: the folder field, Roam after with its four waits (45 s the default), roam now, one button per clip and clear', () => {
    const settings = { ...read(), portrait: { kind: 'clip' as const, folder: '/clips' } };
    const html = renderToStaticMarkup(<LookOptions options={optionsStub({ settings, rigNames: [...VULPI_AVATAR_CLIPS], portraitStatus: 'clip rig vulpi v4 from the committed table' })} vigil={{ requestAvatar: noop }} />);
    const words = text(html);
    expect(html).toContain('id="vigil-clip-folder"');
    expect(words).toContain('Clip folder');
    expect(words).toContain('clip rig vulpi v4 from the committed table');
    expect(words).toContain('Roam after');
    expect([...html.matchAll(/<option value="(\d+)"[^>]*>([^<]+)</g)].map((m) => [Number(m[1]), m[2]])).toEqual([[0, 'off'], [10000, '10 s'], [45000, '45 s (default)'], [300000, '5 min']]);
    expect(words).toContain('roam now');
    const clips = html.slice(html.indexOf('aria-label="Avatar clips"'));
    for (const name of [...VULPI_AVATAR_CLIPS, 'clear']) expect(clips).toContain(`>${name}</button>`);
    expect(VULPI_AVATAR_CLIPS.length).toBe(10);
  });

  test('a link\'s own roam wait shows as a fifth choice; the faces hide the folder, roam and clip rows', () => {
    expect(roamAfterLabel(20_000)).toBe('20 s');
    const settings = { ...read(), portrait: { kind: 'clip' as const, folder: '/clips' }, roamAfterMs: 20_000 };
    expect(renderToStaticMarkup(<LookOptions options={optionsStub({ settings })} vigil={{ requestAvatar: noop }} />)).toContain('<option value="20000" selected="">20 s</option>');
    const faces = renderToStaticMarkup(<LookOptions options={optionsStub()} vigil={{ requestAvatar: noop }} />);
    expect(faces).not.toContain('vigil-clip-folder');
    expect(faces).not.toContain('vigil-roam-after');
    expect(faces).not.toContain('Avatar clips');
  });

  test('ASCII shows its cell knob, and its tint and scan knobs behind its more key, each with its value', () => {
    const ascii = renderToStaticMarkup(<LookOptions options={optionsStub({ settings: { ...read(), effect: { kind: 'ascii', cell: 14, tint: 0.25, scanlines: 0.35 } } })} vigil={{ requestAvatar: noop }} />);
    for (const id of ['vigil-ascii-cell', 'vigil-ascii-tint', 'vigil-ascii-scan']) expect(ascii).toContain(`id="${id}"`);
    expect(text(ascii)).toContain('Cell 14 more · tint, scan, decode Tint 0.25 Scan 0.35');
    expect(ascii).toMatch(/aria-controls="ops-more-effect"[^>]*>more/);
    expect(ascii).toContain('<div id="ops-more-effect" class="opsMore" hidden="">');
    expect(renderToStaticMarkup(<LookOptions options={optionsStub()} vigil={{ requestAvatar: noop }} />)).not.toContain('vigil-ascii-cell');
  });

  test('the camera shows its state word', () => {
    const html = renderToStaticMarkup(<LookOptions options={optionsStub({ camera: { state: 'denied', word: 'denied (allow the camera for this page)', start: noop, stop: noop, choice: { deviceId: '', deviceLabel: '' }, cameras: [], choose: noop, refresh: noop } })} vigil={{ requestAvatar: noop }} />);
    expect(html).toContain('data-state="denied"');
    expect(text(html)).toContain('denied (allow the camera for this page)');
  });

  test('non-finite roam waits, out-of-range knobs, and malformed state/tone values fail closed', () => {
    expect(roamAfterLabel(Number.NaN)).toBe('off');
    expect(roamAfterLabel(Number.POSITIVE_INFINITY)).toBe('off');
    expect(roamAfterLabel(-5000)).toBe('off');
    expect(knobFill(Number.NaN, 0, 1)).toBe('0%');
    expect(knobFill(0.5, Number.NaN, 1)).toBe('0%');
    expect(knobFill(0.5, 0, Number.POSITIVE_INFINITY)).toBe('0%');

    const badSettings = {
      ...read(),
      portrait: { kind: 'clip' as const, folder: '/clips', model: '/live2d' },
      roamAfterMs: Number.NaN,
      effect: { kind: 'ascii' as const, cell: Number.NaN, tint: 5, scanlines: -2 },
    };
    const html = renderToStaticMarkup(
      <LookOptions
        options={optionsStub({
          settings: badSettings,
          rigNames: ['wave'],
          clipRoute: true,
          camera: { state: JSON.parse('"toString"'), word: 'bad', start: noop, stop: noop, choice: { deviceId: '', deviceLabel: '' }, cameras: [], choose: noop, refresh: noop },
        })}
        vigil={{ requestAvatar: noop, sendAvatar: () => true, avatarSend: { name: 'wave', tone: JSON.parse('"constructor"'), line: 'sent' } }}
      />,
    );
    expect(html).toContain('id="vigil-ascii-cell" type="range" min="2" max="32" step="1" style="--fill:0%" value="2"');
    expect(html).toContain('id="vigil-ascii-tint" type="range" min="0" max="1" step="0.05" style="--fill:100%" value="1"');
    expect(html).toContain('id="vigil-ascii-scan" type="range" min="0" max="1" step="0.05" style="--fill:0%" value="0"');
    expect(html).toContain('<option value="45000" selected="">45 s (default)</option>');
    expect(html).toContain('data-state="error"');
    expect(html).not.toContain('data-tone="constructor"');
    expect(html).not.toContain('NaN');
  });
});

describe('Operations → Session: Observe and Panel', () => {
  const rows: LiveSessionsEvent = {
    type: 'live_sessions', observable: 1, ownSession: 's1',
    sessions: [
      { sessionId: 's1', role: 'full', kind: 'vigil', textOnly: false, observing: null, phase: 'idle', observable: true },
      { sessionId: 'glyph-7', role: 'full', kind: 'overlay', textOnly: false, observing: null, phase: 'speaking', observable: true },
      { sessionId: 'phone-2', role: 'ui', kind: 'vigil', textOnly: true, observing: 'glyph-7', phase: 'idle', observable: false },
    ],
  };

  test('both sections are labeled, after the Session section', () => {
    const words = text(pane(panel('session', optionsStub()), 'session'));
    for (const label of ['Observe', 'follow another session (read only, text only: the mic stays off)', 'list sessions', 'apply', 'Panel', 'Sample', 'show sample', 'dismiss panel']) expect(words).toContain(label);
    expect(words.indexOf('new session')).toBeLessThan(words.indexOf('Observe'));
    expect(words).toContain('Not observing: Vigil binds as itself');
  });

  test('the picker lists the gateway\'s sessions, observable first, this page\'s own and a ui marked and disabled', () => {
    const html = renderToStaticMarkup(<SessionOptions options={optionsStub({ settings: { ...read(), observe: { on: true, sessionId: '' } } })} session={session({ liveSessions: rows })} onShown={noop} />);
    const picker = html.slice(html.indexOf('id="vigil-observe-pick"'), html.indexOf('</select>', html.indexOf('id="vigil-observe-pick"')));
    const options = [...picker.matchAll(/<option value="([^"]*)"( disabled="")?[^>]*>([^<]+)</g)].map((m) => [m[1], !!m[2], m[3]]);
    expect(options.slice(0, 4)).toEqual([
      ['', false, 'the gateway picks (the sole live session)'],
      ['s1', true, 's1 · vigil full · idle (this page)'],
      ['glyph-7', false, 'glyph-7 · overlay full · speaking'],
      ['phone-2', true, 'phone-2 · vigil ui · idle (a ui: not observable)'],
    ]);
    expect(sessionOptionLabel({ ...rows.sessions[1]!, kind: null, role: null }, null)).toBe('glyph-7 · frontend not declared · speaking');
  });

  test('the status line says how the page is bound now', () => {
    expect(observeStatus({ observeSwitch: true, observing: null })).toBe('Bound as an observer (text only), asking for the gateway\'s pick; nothing observed yet.');
    expect(observeStatus({ observeSwitch: 'glyph-7', observing: 'glyph-7' })).toBe('Observing glyph-7 · read only (asked for glyph-7).');
  });

  test('the samples: the four declared kinds, heatmap drawn but not declared, an unknown kind\'s fallback card', () => {
    expect(['bar.v1', 'sparkline.v1', 'line.v1', 'table.v1'].map(sampleLabel)).toEqual(['bar.v1', 'sparkline.v1', 'line.v1', 'table.v1']);
    expect(sampleLabel('heatmap.v1')).toBe('heatmap.v1 (drawn, not declared to the gateway)');
    expect(sampleLabel('pie.v1')).toBe('pie.v1 (unknown kind: the fallback card)');
    expect(sampleLabel('card.v1')).toBe('card.v1');
  });
});

describe('Operations → Diagnostics: the Rig row, the wake lock, the Showcase link', () => {
  const thinking: RigReport = { kind: 'clip', manifestId: 'vulpi v4', state: 'thinking', decode: 'snapshots', decodeMs: 569, heldBytes: 4_900_000, scalePct: 25 };

  test('the Rig row is the Admin avatar card\'s line, word for word, for the same report', () => {
    const cases: RigReport[] = [
      thinking,
      { kind: 'clip', manifestId: 'vulpi v4', state: 'idle', decode: 'img_under_pass', decodeMs: 12 },
      { kind: 'clip', manifestId: 'vulpi v4', state: 'idle', decode: 'still', decodeMs: null },
      { kind: 'portrait', manifestId: null, state: null, decode: null, decodeMs: null },
      { kind: 'clip', manifestId: 'vulpi v4', state: 'roam', decode: 'image_decoder', decodeMs: 31, heldBytes: 12_400_000, scalePct: 50 },
    ];
    for (const report of cases) {
      const admin = avatarRigLine(/* SAFETY: test fixture narrows runtime value to asserted type */ rigReportControl(report) as Parameters<typeof avatarRigLine>[0]);
      expect(rigLine(report)).toBe(admin!);
    }
    expect(rigLine(thinking)).toBe('rig: vulpi v4 · clip · thinking · snapshots decoded in 569 ms · 4.9 MB held at 25%');
    expect(rigLine(null)).toBe('no rig reported yet');
    expect(rigReportKey(rigReportControl(thinking))).toBe(rigReportKey(rigReportControl({ ...thinking })));
    expect(rigReportKey(rigReportControl(thinking))).not.toBe(rigReportKey(rigReportControl({ ...thinking, state: 'idle' })));
  });

  test('where the report goes: the gateway, or why not', () => {
    expect(rigReportWord(true, true)).toBe('reported to the gateway (the Admin shows it)');
    expect(rigReportWord(true, false)).toBe('not reported: this gateway does not offer rig_report');
    expect(rigReportWord(false, true)).toBe('not reported: no link');
  });

  test('the wake lock reads its last trace; idle or unsupported before any', () => {
    const entry = (state: string, i: number): VoiceDiagnosticEntry => ({ id: String(i), at: i, source: 'client', event: 'wake_lock', data: { state } });
    expect(wakeLockWord([entry('held', 1), entry('released', 2)], true)).toEqual({ state: 'released', words: 'released (the screen may sleep)' });
    expect(wakeLockWord([entry('released', 1), entry('held', 2)], true).words).toBe('screen stays on');
    expect(wakeLockWord([], true).state).toBe('idle');
    expect(wakeLockWord([], false)).toEqual({ state: 'unsupported', words: 'unsupported in this browser' });
  });

  test('the section: Rig, Rig report, Effect, Camera and the wake-lock badge; the Showcase link only where the showcase is served', () => {
    const options = optionsStub({ lastRig: thinking, settings: { ...read(), effect: { kind: 'ascii', cell: 10, tint: 0, scanlines: 0.35 } } });
    const vigil = { connected: true, diagnostics: [{ id: '1', at: 1, source: 'client', event: 'wake_lock', data: { state: 'held' } }], offersControl: (type: string) => type === 'rig_report' };
    const dev = renderToStaticMarkup(<DiagnosticsOptions options={options} session={vigil} showcaseServed wakeLockSupported />);
    const words = text(dev);
    expect(words).toContain('Rig rig: vulpi v4 · clip · thinking · snapshots decoded in 569 ms · 4.9 MB held at 25%');
    expect(words).toContain('Rig report reported to the gateway (the Admin shows it)');
    expect(words).toContain('Effect ascii · no frames yet');
    expect(dev).toContain('<span class="optionBadge" data-state="held">screen stays on</span>');
    expect(dev).toContain('href="/showcase.html"');
    expect(dev).not.toContain('tour.html');
    const built = renderToStaticMarkup(<DiagnosticsOptions options={options} session={vigil} showcaseServed={false} wakeLockSupported />);
    expect(built).not.toContain('showcase.html');
    expect(text(pane(panel('diagnostics', options), 'diagnostics')).indexOf('Runtime')).toBeLessThan(text(pane(panel('diagnostics', options), 'diagnostics')).indexOf('Presentation'));
  });

  test('the mirror caption names what the options put on screen', () => {
    expect(text(panel('look', optionsStub({ caption: 'fox · ascii' })))).toContain('linked · fox · ascii');
  });
});

describe('the sections answer in a real React root', () => {
  let dom: Dom;
  beforeAll(async () => { dom = await installDom(`${ORIGIN}/`); });
  afterAll(async () => { await dom.uninstall(); });

  const click = (host: HTMLElement, label: string) => {
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent === label);
    if (!button) throw new Error(`no button ${label}`);
    button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  };

  test('Look: the fox choice, a clip button and the camera call through', async () => {
    const options = optionsStub({ settings: { ...read(), portrait: { kind: 'clip', folder: '/clips' } }, rigNames: ['idle', 'juggling'] });
    const avatar: unknown[] = [];
    const mounted = await dom.render(<LookOptions options={options} vigil={{ requestAvatar: (action) => { avatar.push(action); } }} />);
    click(mounted.host, 'faces');
    click(mounted.host, 'juggling');
    click(mounted.host, 'clear');
    click(mounted.host, 'on');
    click(mounted.host, 'ascii');
    click(mounted.host, 'roam now');
    expect(options.calls).toEqual([
      ['update', 'portrait', { kind: 'portrait', folder: '/clips' }],
      ['camera', 'start'],
      ['update', 'effect', { kind: 'ascii', cell: 10, tint: 0, scanlines: 0.35 }],
      ['roamNow', true],
    ]);
    expect(avatar).toEqual([{ type: 'play_animation', animation: 'juggling' }, { type: 'clear' }]);
    mounted.unmount();

    const guardedOptions = optionsStub({
      settings: { ...read(), portrait: { kind: 'clip', folder: '/clips', model: '/live2d' }, effect: { kind: 'ascii', cell: 10, tint: 0.5, scanlines: 0.2 } },
      rigNames: ['wave'],
      clipRoute: true,
    });
    const fallbackAvatar: unknown[] = [];
    const guarded = await dom.render(<LookOptions options={guardedOptions} vigil={{ requestAvatar: (action) => { fallbackAvatar.push(action); } }} />);
    click(guarded.host, 'wave');
    const roam = guarded.host.querySelector<HTMLSelectElement>('#vigil-roam-after')!;
    roam.value = '999999';
    roam.dispatchEvent(new window.Event('change', { bubbles: true }));
    roam.value = '10000';
    roam.dispatchEvent(new window.Event('change', { bubbles: true }));
    const cell = guarded.host.querySelector<HTMLInputElement>('#vigil-ascii-cell')!;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    setter.call(cell, '999');
    cell.dispatchEvent(new window.Event('input', { bubbles: true }));
    expect(fallbackAvatar).toEqual([{ type: 'play_animation', animation: 'wave' }]);
    expect(guardedOptions.calls).toContainEqual(['update', 'roamAfterMs', 10_000]);
    expect(guardedOptions.calls.filter((c) => c[1] === 'roamAfterMs')).toHaveLength(1);
    const cellCalls = guardedOptions.calls.filter((c) => c[1] === 'effect');
    for (const call of cellCalls) {
      const payload = call[2];
      expect(typeof payload === 'object' && payload !== null && 'cell' in payload && Number(payload.cell) <= 32).toBe(true);
    }
    guarded.unmount();
  });

  test('Session: list sessions says why nothing came; show sample draws locally and closes Operations', async () => {
    const shown: unknown[] = [];
    let closed = 0;
    const vigil = session({ connected: true, listSessions: () => false, showRender: (frame) => { shown.push(frame); } });
    const mounted = await dom.render(<SessionOptions options={optionsStub()} session={vigil} onShown={() => { closed += 1; }} />);
    click(mounted.host, 'list sessions');
    await waitFor(() => mounted.host.textContent!.includes('does not offer list_sessions'), 1000, 'the not-offered note');
    click(mounted.host, 'show sample');
    expect(closed).toBe(1);
    expect((/* SAFETY: test fixture narrows runtime value to asserted type */ shown[0] as { kind: string }).kind).toBe('bar.v1');
    mounted.unmount();
  });
});

describe('the options hook: the fox from a folder, a change remembered and mirrored', () => {
  let dom: Dom;
  const realFetch = globalThis.fetch;
  beforeAll(async () => {
    dom = await installDom(`${ORIGIN}/?portrait=clip&clips=/clips&roamAfter=10`);
    globalThis.fetch = clipFetch().fetch;
  });
  afterAll(async () => {
    globalThis.fetch = realFetch;
    await dom.uninstall();
  });

  test('a ?portrait=clip load draws the committed v4 table over the folder with the link\'s roam wait; an ASCII pick is stored and written to the URL', async () => {
    let latest: VigilOptions | null = null;
    const notes: string[] = [];
    const sent: unknown[] = [];
    function Probe() {
      const options = useVigilOptions({ reportRig: (report) => { sent.push(report); } }, (note) => { notes.push(note); });
      useEffect(() => { latest = options; });
      return null;
    }
    const mounted = await dom.render(<Probe />);
    await waitFor(() => latest?.supportRig?.kind === 'clip', 2000, 'the fox to load');
    const rig = /* SAFETY: test fixture narrows runtime value to asserted type */ latest!.supportRig as Extract<NonNullable<VigilOptions['supportRig']>, { kind: 'clip' }>;
    expect(rig.manifest.id).toBe('vulpi v4');
    expect(rig.manifest.clips?.roamAfterMs).toBe(10_000);
    expect(latest!.rigNames).toEqual([...VULPI_AVATAR_CLIPS]);
    expect(notes).toEqual(['clip rig vulpi v4 from the committed table']);
    expect(latest!.caption).toBe('fox');
    latest!.update('effect', { kind: 'ascii', cell: 16, tint: 0, scanlines: 0.35 });
    await waitFor(() => latest?.supportEffect?.uniforms?.cell === 16, 1000, 'the effect state');
    expect(window.localStorage.getItem(SETTING_KEYS.effect)).toBe('{"kind":"ascii","cell":16,"tint":0,"scanlines":0.35}');
    expect(window.location.search).toBe('?portrait=clip&clips=%2Fclips&roamAfter=10&effect=ascii');
    latest!.update('portrait', { kind: 'portrait', folder: '/clips' });
    await waitFor(() => latest?.supportRig === undefined, 1000, 'the faces');
    expect(latest!.portraitStatus).toBe('the persona faces draw');
    latest!.reportRig({ manifestId: null, kind: 'portrait', state: null, decode: null, decodeMs: null });
    await waitFor(() => latest?.lastRig?.kind === 'portrait', 1000, 'the rig row');
    expect(sent).toEqual([{ kind: 'portrait', manifestId: null, state: null, decode: null, decodeMs: null }]);
    mounted.unmount();
  });
});
