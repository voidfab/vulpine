import { describe, expect, test } from 'bun:test';
import { Effect } from 'effect';
import { TestHost } from 'effect/ui/testing';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ANNOUNCE_CUE_FEATURE,
  type HardpointSlotHealthSummary,
} from '@voidfab/vulpine-voice-client';
import {
  basePaletteForMood,
  initialTurnLog,
  pluginReadingsFromCounts,
  pluginReadingsFromEntries,
  type PluginReadings,
  type TurnLog,
} from '@voidfab/vulpine-voice-client/presentation';
import { ConversationLog } from './ConversationLog';
import { cameraOptionLabel } from './effects/cameraChoice';
import { ChipTapKey } from './effects/ChipTapKey';
import { ErrorBoundary } from './ErrorBoundary';
import { ErosFrame } from './frame/ErosFrame';
import { MinimalFrame } from './frame/MinimalFrame';
import { RestoredFrame } from './frame/RestoredFrame';
import { errorLine, lastLines, noticeLine, observingLine, plainLine } from './frame/parts';
import type { VigilFrameProps } from './frame/types';
import { HerdrCommandConfirmationDialog } from './HerdrCommandConfirmationDialog';
import { HerdrFocusConfirmationDialog } from './HerdrFocusConfirmationDialog';
import { MemoryPicker } from './memory/MemoryPicker';
import { ModelDropdown, modelWord } from './ModelDropdown';
import { MinimalSettingsPanel } from './operations/MinimalSettingsPanel';
import { DiagnosticsSummaryCard } from './operations/DiagnosticsSummaryCard';
import { OperationsPanel, personaWord } from './operations/OperationsPanel';
import { DiagnosticsOptions, rigLine } from './operations/sections/DiagnosticsOptions';
import {
  createHardpointTransitionState,
  previewHardpointTransition,
  requestHardpointConfirm,
  selectHardpointCandidate,
} from './operations/sections/hardpointTransitionModel';
import { HardpointTransitionSection } from './operations/sections/HardpointTransitionSection';
import { LookOptions } from './operations/sections/LookOptions';
import { RoomSection, VoicePicker } from './operations/sections/ParityOptions';
import {
  DirectVerbsSection,
  observeStatus,
  sampleLabel,
  SessionOptions,
  sessionOptionLabel,
  verbListens,
} from './operations/sections/SessionOptions';
import type { VigilOptions } from './operations/vigilOptions';
import { WorkspaceProfileControls } from './operations/WorkspaceProfileControls';
import { BarChart } from './render/BarChart';
import { HeatmapChart } from './render/HeatmapChart';
import { LineChart } from './render/LineChart';
import { RenderTable } from './render/RenderTable';
import { drawRender, drawRenderReceipt, renderTitle } from './render/registry';
import { classifyCueEvent, cueDiagnosticData, type CueNotice } from './session/cueNotices';
import { NO_VOICE_PROFILES } from './session/sessionChoices';
import { readVigilSettings } from './settings';
import { TextComposer } from './TextComposer';
import { TranscriptDrawer, logFromLines } from './TranscriptDrawer';
import { transcriptMetadataText } from './transcriptText';
import { VigilBrowserStt } from './VigilBrowserStt';
import { VigilCueIndicator, cueNoticeLabel } from './VigilCueIndicator';
import { VigilUpdateNeededNotice, updateNeededWords } from './VigilUpdateNeededNotice';
import {
  VigilChromeDescribe,
  VigilLiveCaption,
  VigilReadingPosition,
  VigilSttFaultBanner,
} from './VigilKitChrome';
import { vigilVoiceChrome } from './voiceChrome';
import { installDom, testVigilSession, waitFor } from '../tests/dom/harness';

// oxlint-disable-next-line no-control-regex
const UNSAFE_DISPLAY_RE = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]|evil\.invalid|ignored-dcs/;
const dirty = (text: string) => `\ufeff\x1b[31m\x1b]8;;https://evil.invalid\x07\x1bPignored-dcs\x1b\\\u202e${text}\u200b\u061c\u2066\u2067\u2068\u2069\x07\u0085\x1b[0m`;
const JUNK_ONLY = '\ufeff\x1b[31m\u202e\u200b\x00\u009f';
const face = { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png', eyes1: 'blink.png' };
const noop = () => {};

function testOptions(overrides: Partial<VigilOptions> = {}): VigilOptions {
  const settings = readVigilSettings({ env: {}, search: '', origin: 'http://127.0.0.1:5173', storage: null });
  return {
    settings,
    update: noop,
    portraitStatus: 'the persona faces draw',
    supportRig: undefined,
    rigNames: [],
    live2d: { emotes: [], wear: noop, worn: null },
    roamNow: false,
    setRoamNow: noop,
    supportEffect: null,
    effectStats: null,
    camera: { state: 'off', word: 'off', start: () => undefined, stop: noop, choice: { deviceId: '', deviceLabel: '' }, cameras: [], choose: noop, refresh: () => undefined },
    operatorFeed: {},
    lastRig: null,
    reportRig: noop,
    caption: '',
    applyObserve: noop,
    clipRoute: false,
    setClipRoute: noop,
    setMotionPlan: noop,
    applyRoom: noop,
    ...overrides,
  };
}

function frameProps(overrides: Partial<VigilFrameProps> = {}): VigilFrameProps {
  const session = testVigilSession({
    connected: true,
    phase: 'speaking',
    error: null,
    notice: null,
    toolActivity: { activity: null, word: null, tone: null },
    transcript: [],
    turnLog: initialTurnLog,
    liveCaption: '',
    supportCharacter: 'operator',
    characters: [{ id: 'operator', displayName: 'Operator', speakerName: 'Operator', frequency: '140.85' }],
  });
  return {
    session,
    chrome: vigilVoiceChrome({ session: 'speaking' }),
    support: { set: face, name: 'Operator', level: 0.4, active: true, state: 'speaking' },
    operator: { set: face, name: 'You', level: 0.1, active: false, state: 'speaking' },
    frequency: '140.85',
    dialogLines: [],
    systemNotice: '',
    plugins: pluginReadingsFromCounts(),
    mood: { name: 'steady', palette: basePaletteForMood('steady') },
    tick: 0,
    reducedMotion: true,
    openMemory: noop,
    openOperations: noop,
    copyTranscript: noop,
    openTranscript: noop,
    ...overrides,
  };
}

describe('renderers strip ANSI, bidi, zero-width, and control characters', () => {
  test('BarChart, LineChart, HeatmapChart, RenderTable, and FallbackCard sanitize wire text while keeping benign output unchanged', () => {
    const barHtml = renderToStaticMarkup(
      <BarChart spec={{ title: dirty('Latency'), unit: dirty('ms'), series: [{ label: dirty('gateway.stt'), values: [14] }] }} />,
    );
    expect(barHtml).toContain('aria-label="Latency"');
    expect(barHtml).toContain('>gateway.stt</tspan>');
    expect(barHtml).toContain('>14 ms</tspan>');
    expect(barHtml).not.toMatch(UNSAFE_DISPLAY_RE);

    const benignBar = renderToStaticMarkup(
      <BarChart spec={{ title: 'Latency', unit: 'ms', series: [{ label: 'gateway.stt', values: [14] }] }} />,
    );
    expect(barHtml).toBe(benignBar);

    const lineHtml = renderToStaticMarkup(
      <LineChart spec={{ title: dirty('Trend'), series: [{ label: dirty('p95'), values: [10, 20] }] }} />,
    );
    expect(lineHtml).toContain('aria-label="Trend"');
    expect(lineHtml).toContain('<title>p95</title>');
    expect(lineHtml).not.toMatch(UNSAFE_DISPLAY_RE);

    const heatHtml = renderToStaticMarkup(
      <HeatmapChart
        spec={{
          title: dirty('Updates'),
          unit: dirty('hits'),
          x_labels: [dirty('00h'), dirty('23h')],
          y_labels: [dirty('mon')],
          cells: [[3, 9]],
        }}
      />,
    );
    expect(heatHtml).toContain('aria-label="Updates"');
    expect(heatHtml).toContain('>mon</text>');
    expect(heatHtml).toContain('<title>mon, 00h: 3 hits</title>');
    expect(heatHtml).toContain('>00h</text>');
    expect(heatHtml).toContain('>23h</text>');
    expect(heatHtml).not.toMatch(UNSAFE_DISPLAY_RE);

    const tableHtml = renderToStaticMarkup(
      <RenderTable spec={{ columns: [dirty('Node'), dirty('State')], rows: [[dirty('host-one'), dirty('ok')]] }} />,
    );
    expect(tableHtml).toContain('<th scope="col">Node</th>');
    expect(tableHtml).toContain('<td>host-one</td>');
    expect(tableHtml).not.toMatch(UNSAFE_DISPLAY_RE);

    const fallbackHtml = renderToStaticMarkup(drawRender({ kind: dirty('pie.v1'), data: { series: [] } }));
    expect(fallbackHtml).toContain('data-kind="pie.v1"');
    expect(fallbackHtml).toContain('<span class="renderKindTag">pie.v1</span>');
    expect(fallbackHtml).not.toMatch(UNSAFE_DISPLAY_RE);
  });

  test('card.v1, visual.v1, links.v1, and page.v1 sanitize card/block text through registry', () => {
    const cardData = {
      title: dirty('Fleet'),
      subtitle: dirty('live'),
      summary: dirty('Two nodes online.'),
      flag: { text: dirty('warn'), state: 'warn' as const },
      headline: { value: dirty('99%'), unit: dirty('up'), caption: dirty('steady') },
      blocks: [
        { type: 'text.v1' as const, text: `${dirty('Line 1')}\n${dirty('Line 2')}` },
        { type: 'list.v1' as const, rows: [{ label: dirty('host-one'), detail: dirty('macOS'), value: dirty('ok') }] },
        { type: 'table.v1' as const, columns: [dirty('Host')], rows: [[dirty('studio')]] },
      ],
      note: dirty('updated now'),
    };
    const cardHtml = renderToStaticMarkup(drawRender({ kind: 'card.v1', data: cardData }));
    expect(cardHtml).toContain('aria-label="Two nodes online."');
    expect(cardHtml).toContain('<h3 class="pnlTitle">Fleet</h3>');
    expect(cardHtml).toContain('<p class="pnlSubtitle">live</p>');
    expect(cardHtml).toContain('steady');
    expect(cardHtml).toContain('Line 1\nLine 2');
    expect(cardHtml).toContain('host-one');
    expect(cardHtml).toContain('studio');
    expect(cardHtml).toContain('updated now');
    expect(cardHtml).not.toMatch(UNSAFE_DISPLAY_RE);
    expect(renderTitle(cardData)).toBe('Fleet');

    const linksHtml = renderToStaticMarkup(
      drawRender({
        kind: 'links.v1',
        data: { title: dirty('Links'), summary: dirty('One link'), items: [{ label: dirty('Bridge'), detail: dirty('News') }] },
      }),
    );
    expect(linksHtml).toContain('Bridge');
    expect(linksHtml).toContain('News');
    expect(linksHtml).not.toMatch(UNSAFE_DISPLAY_RE);

    const poisonedPageHtml = renderToStaticMarkup(
      drawRender({
        kind: 'page.v1',
        data: {
          name: 'retro-weather',
          title: '\ufeffRetro\u200b weather',
          summary: 'Retro\u200c weather.',
          url: 'https://weather.com/retro/',
        },
      }),
    );
    expect(poisonedPageHtml).toContain('data-reason="bad_body"');
    expect(poisonedPageHtml).not.toMatch(UNSAFE_DISPLAY_RE);

    const benignPageHtml = renderToStaticMarkup(
      drawRender({
        kind: 'page.v1',
        data: {
          name: 'retro-weather',
          title: 'Retro weather',
          summary: 'Retro weather.',
          url: 'https://weather.com/retro/',
        },
      }),
    );
    expect(benignPageHtml).toContain('<h3 class="pnlTitle">Retro weather</h3>');
    expect(benignPageHtml).toContain('aria-label="Retro weather."');
  });
});

describe('transcriptMetadataText sanitizes dynamic metadata fields', () => {
  test('strips unsafe sequences and preserves benign metadata', () => {
    const dirtyPhase = dirty('speaking') as VigilFrameProps['session']['phase'];
    const dirtyMeta = transcriptMetadataText(
      testVigilSession({
        llmModel: dirty('codex'),
        supportCharacter: dirty('relay'),
        characters: [{ id: dirty('relay'), displayName: dirty('Relay'), speakerName: dirty('Relay Desk'), frequency: dirty('141.12') }],
        phase: dirtyPhase,
      }),
    );
    expect(dirtyMeta).toContain('model: codex\n');
    expect(dirtyMeta).toContain('support_character: relay\n');
    expect(dirtyMeta).toContain('support_speaker: Relay Desk\n');
    expect(dirtyMeta).toContain('support_frequency: 141.12\n');
    expect(dirtyMeta).toContain('phase: speaking');
    expect(dirtyMeta).not.toMatch(UNSAFE_DISPLAY_RE);

    const junkMeta = transcriptMetadataText(
      testVigilSession({
        llmModel: JUNK_ONLY,
        supportCharacter: 'relay',
        characters: [{ id: 'relay', displayName: 'Relay', speakerName: 'Relay', frequency: JUNK_ONLY }],
        phase: 'idle',
      }),
    );
    expect(junkMeta).toContain('model: gateway default\n');
    expect(junkMeta).toContain('support_frequency: unknown\n');

    const benignMeta = transcriptMetadataText(
      testVigilSession({
        llmModel: 'codex',
        supportCharacter: 'operator',
        characters: [{ id: 'operator', displayName: 'Operator', speakerName: 'Operator', frequency: '140.85' }],
        phase: 'idle',
      }),
    );
    expect(benignMeta).toContain('model: codex\nsupport_character: operator\nsupport_speaker: Operator\nsupport_frequency: 140.85\nphase: idle');
  });
});

describe('frame helpers and frames sanitize captions and dynamic wire text', () => {
  test('parts helpers clean wire text and keep benign output unchanged', () => {
    expect(plainLine(dirty('Pane **four** stopped.'))).toBe('Pane four stopped.');
    expect(plainLine('Pane **four** stopped.')).toBe('Pane four stopped.');
    expect(errorLine(dirty('Gateway timeout'))).toBe('Gateway timeout');
    expect(observingLine({ observing: dirty('s1'), observeSwitch: null })).toBe('observing s1 · read only');
    expect(observingLine({ observing: JUNK_ONLY, observeSwitch: null })).toBe('observing · read only');
    expect(observingLine({ observing: null, observeSwitch: dirty('s7') })).toBe('observer · read only · asking for s7');
    expect(noticeLine({ error: null, notice: { text: dirty('Roger.') } })).toBe('Roger.');
    expect(noticeLine({ error: null, toolActivity: { activity: 'home', word: dirty('home'), tone: 'running' } })).toBe('home…');
    expect(lastLines([{ speaker: 'You', text: JUNK_ONLY, at: '14:00' }, { speaker: 'You', text: dirty('hi'), at: '14:01' }], 2)).toHaveLength(1);
  });

  test('RestoredFrame, MinimalFrame, and ErosFrame sanitize captions, names, notices, errors, and observer labels', () => {
    const blocked = pluginReadingsFromEntries(
      [{ continuityId: 'c1', target: dirty('vulpine'), paneId: 'p4', status: 'blocked', observerGeneration: 1, observedAtMs: 1_000 }],
      [],
    );
    const dirtySession = testVigilSession({
      connected: true,
      phase: 'speaking',
      error: dirty('Link dropped'),
      observing: dirty('sess-9'),
      liveCaption: dirty('Checking lights'),
      supportCharacter: 'operator',
      characters: [{ id: 'operator', displayName: 'Operator', speakerName: dirty('Colonel'), frequency: '140.85' }],
      turnLog: initialTurnLog,
    });
    const base = frameProps({
      session: dirtySession,
      support: { set: face, name: dirty('Colonel'), level: 0.4, active: true, state: 'speaking' },
      operator: { set: face, name: dirty('You'), level: 0.1, active: false, state: 'speaking' },
      frequency: dirty('140.85'),
      dialogLines: [{ speaker: 'Colonel', text: dirty('All **clear**.'), at: '14:31' }],
      systemNotice: dirty('Mic streaming'),
      plugins: blocked,
    });

    const restoredHtml = renderToStaticMarkup(<RestoredFrame {...base} />);
    expect(restoredHtml).toContain('<figcaption>COLONEL</figcaption>');
    expect(restoredHtml).toContain('<figcaption>YOU</figcaption>');
    expect(restoredHtml).toContain('>140.85</button>');
    expect(restoredHtml).toContain('All clear.');
    expect(restoredHtml).toContain('<p class="you live">Checking lights</p>');
    expect(restoredHtml).toContain('Link dropped');
    expect(restoredHtml).toContain('observing sess-9 · read only');
    expect(restoredHtml).not.toMatch(UNSAFE_DISPLAY_RE);

    const junkCaptionRestored = renderToStaticMarkup(
      <RestoredFrame {...frameProps({ session: testVigilSession({ connected: true, phase: 'idle', liveCaption: JUNK_ONLY }) })} />,
    );
    expect(junkCaptionRestored).not.toContain('class="you live"');
    expect(junkCaptionRestored).toContain('PRESS CALL OR JUST SPEAK');

    const minimalHtml = renderToStaticMarkup(<MinimalFrame {...base} />);
    expect(minimalHtml).toContain('<span class="minimalPersona">Colonel</span>');
    expect(minimalHtml).toContain('observing sess-9 · read only');
    expect(minimalHtml).toContain('Link dropped');
    expect(minimalHtml).toContain('Mic streaming');
    expect(minimalHtml).toContain('Checking lights');
    expect(minimalHtml).not.toMatch(UNSAFE_DISPLAY_RE);

    const erosHtml = renderToStaticMarkup(<ErosFrame {...base} />);
    expect(erosHtml).toContain('<span class="erosPersona">Colonel</span>');
    expect(erosHtml).toContain('observing sess-9 · read only');
    expect(erosHtml).toContain('Checking lights');
    expect(erosHtml).not.toMatch(UNSAFE_DISPLAY_RE);
  });
});

describe('card.v1 block kinds sanitize nested payloads without breaking template.v1 SVG validation', () => {
  const SAFE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><rect width="100" height="50"/></svg>';
  const BAD_SVG = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
  const frameOf = (kind: Parameters<typeof drawRenderReceipt>[0]['kind'], data: object): Parameters<typeof drawRenderReceipt>[0] => ({
    kind,
    data: data as never,
  });
  const card = (block: object) => frameOf('card.v1', { title: dirty('Card'), summary: dirty('Card summary'), blocks: [block] });

  const cases: Array<{ name: string; frame: Parameters<typeof drawRenderReceipt>[0]; expected: readonly string[] }> = [
    {
      name: 'stats',
      frame: card({ type: 'stats.v1', tiles: [{ label: dirty('memory'), value: dirty('61'), unit: dirty('%'), delta: -2, delta_unit: dirty('pts'), caption: dirty('of 100') }] }),
      expected: ['memory', '61', '%', 'of 100'],
    },
    {
      name: 'chart',
      frame: card({ type: 'chart.v1', mark: 'bar', unit: dirty('ms'), x: [dirty('Mon'), dirty('Tue')], series: [{ label: dirty('p95'), values: [12, 18] }], threshold: { value: 15, label: dirty('limit') }, band: { from: 10, to: 16, label: dirty('target') } }),
      expected: ['p95', 'limit'],
    },
    {
      name: 'heatmap',
      frame: card({ type: 'heatmap.v1', title: dirty('Load'), unit: dirty('hits'), x_labels: [dirty('00h'), dirty('12h')], y_labels: [dirty('Mon')], cells: [[1, 5]] }),
      expected: ['Mon', '00h', '12h'],
    },
    {
      name: 'timeline',
      frame: card({ type: 'timeline.v1', items: [{ at: dirty('09:00'), label: dirty('Standup'), detail: dirty('15 min'), state: 'active' }] }),
      expected: ['09:00', 'Standup', '15 min'],
    },
    {
      name: 'progress',
      frame: card({ type: 'progress.v1', steps: [{ label: dirty('build'), detail: dirty('4 min'), state: 'done' }] }),
      expected: ['build', '4 min'],
    },
    {
      name: 'status',
      frame: card({ type: 'status.v1', items: [{ label: dirty('host-one'), value: dirty('load 1.2'), detail: dirty('healthy'), state: 'ok' }] }),
      expected: ['host-one', 'load 1.2', 'healthy'],
    },
    {
      name: 'compare',
      frame: card({ type: 'compare.v1', a_label: dirty('last'), b_label: dirty('now'), unit: dirty('h'), rows: [{ label: dirty('focus'), a: 4, b: 6 }] }),
      expected: ['last', 'now', 'focus'],
    },
    {
      name: 'breakdown',
      frame: card({ type: 'breakdown.v1', unit: dirty('agents'), total: 10, parts: [{ label: dirty('busy'), value: 7 }] }),
      expected: ['busy'],
    },
    {
      name: 'forecast',
      frame: card({ type: 'forecast.v1', unit: dirty('°C'), days: [{ label: dirty('Mon'), sky: 'clear', high: 21, low: 9 }] }),
      expected: ['Mon', '°C'],
    },
    {
      name: 'template',
      frame: card({ type: 'template.v1', template: dirty('weather-card'), text: dirty('Clear 21C'), svg: { dark: SAFE_SVG, light: SAFE_SVG, width: 100, height: 50 } }),
      expected: ['data-template="weather-card"', 'class="pnlTemplateArt"', 'alt="Clear 21C"', 'data:image/svg+xml'],
    },
    {
      name: 'text',
      frame: card({ type: 'text.v1', text: `${dirty('First line')}\n${dirty('Second line')}` }),
      expected: ['First line\nSecond line'],
    },
    {
      name: 'table',
      frame: card({ type: 'table.v1', columns: [dirty('Node'), dirty('State')], rows: [[dirty('studio'), dirty('ok')]] }),
      expected: ['Node', 'State', 'studio', 'ok'],
    },
    {
      name: 'links',
      frame: frameOf('links.v1', { title: dirty('Unread'), summary: dirty('One item'), items: [{ label: dirty('Bridge'), detail: dirty('Daily News'), url: 'https://news.example.org/bridge' }] }),
      expected: ['Unread', 'Bridge', 'Daily News'],
    },
    {
      name: 'file',
      frame: frameOf('file.v1', { title: dirty('plan.pdf'), summary: dirty('PDF, 2 MB'), sha256: 'abc', mime: 'application/pdf', choices: [{ name: dirty('draft-1.pdf') }] }),
      expected: ['plan.pdf', 'draft-1.pdf'],
    },
  ];

  test.each(cases)('$name sanitizes nested wire strings', ({ frame, expected }) => {
    const { element, receipt } = drawRenderReceipt(frame);
    expect(receipt).toEqual({ outcome: 'drawn' });
    const html = renderToStaticMarkup(element);
    for (const token of expected) expect(html).toContain(token);
    expect(html).not.toMatch(UNSAFE_DISPLAY_RE);
  });

  test('template.v1 still rejects unsafe SVG via templateSvgOk and renders sanitized fallback text', () => {
    const { element, receipt } = drawRenderReceipt(
      card({ type: 'template.v1', template: dirty('weather-card'), text: dirty('Fallback weather'), svg: { dark: BAD_SVG, light: SAFE_SVG, width: 100, height: 50 } }),
    );
    expect(receipt).toEqual({ outcome: 'drawn' });
    const html = renderToStaticMarkup(element);
    expect(html).toContain('data-fallback="text"');
    expect(html).toContain('Fallback weather');
    expect(html).not.toContain('pnlTemplateArt');
    expect(html).not.toMatch(UNSAFE_DISPLAY_RE);
  });

  test('unknown blocks sanitize type and cannot alias a known block kind unsanitized', () => {
    const unknown = drawRenderReceipt(card({ type: dirty('radar.v1') }));
    expect(unknown.receipt).toEqual({ outcome: 'drawn' });
    const unknownHtml = renderToStaticMarkup(unknown.element);
    expect(unknownHtml).toContain('data-block="radar.v1"');
    expect(unknownHtml).toContain('data-fallback="unknown"');
    expect(unknownHtml).toContain('<span class="pnlNum">radar.v1</span>');
    expect(unknownHtml).not.toMatch(UNSAFE_DISPLAY_RE);

    const alias = drawRenderReceipt(card({ type: dirty('text.v1'), text: dirty('spoofed') }));
    expect(alias.receipt).toEqual({ outcome: 'drawn' });
    const aliasHtml = renderToStaticMarkup(alias.element);
    expect(aliasHtml).toContain('data-fallback="unknown"');
    expect(aliasHtml).toContain('data-block="unknown"');
    expect(aliasHtml).not.toContain('spoofed');
    expect(aliasHtml).not.toMatch(UNSAFE_DISPLAY_RE);
  });
});

describe('overlay, drawer, and chrome surfaces sanitize untrusted wire text', () => {
  test('MemoryPicker sanitizes displayName, frequency, and id in legacy and minimal views with benign identity', () => {
    const dirtyChars = [
      { id: 'operator', displayName: dirty('Operator: Vulpine'), speakerName: 'Operator', frequency: dirty('140.85') },
      { id: 'backup', displayName: dirty('Backup'), speakerName: 'Backup', frequency: JUNK_ONLY },
    ];
    const benignChars = [
      { id: 'operator', displayName: 'Operator: Vulpine', speakerName: 'Operator', frequency: '140.85' },
      { id: 'backup', displayName: 'Backup', speakerName: 'Backup', frequency: '' },
    ];
    const legacyDirty = renderToStaticMarkup(<MemoryPicker characters={dirtyChars} current="operator" faceOf={() => face} onCursor={noop} onSelect={noop} onClose={noop} />);
    const legacyBenign = renderToStaticMarkup(<MemoryPicker characters={benignChars} current="operator" faceOf={() => face} onCursor={noop} onSelect={noop} onClose={noop} />);
    expect(legacyDirty).toBe(legacyBenign);
    expect(legacyDirty).toContain('<span class="memoryName">Operator: Vulpine</span>');
    expect(legacyDirty).toContain('<span class="memoryMeta">140.85</span>');
    expect(legacyDirty).toContain('<span class="memoryMeta">vigil</span>');
    expect(legacyDirty).not.toMatch(UNSAFE_DISPLAY_RE);

    const minimalDirty = renderToStaticMarkup(
      <MemoryPicker
        presentation="minimal"
        characters={[{ id: dirty('operator'), displayName: dirty('Operator: Vulpine'), speakerName: 'Operator', frequency: dirty('140.85') }]}
        current={dirty('operator')}
        faceOf={() => face}
        onCursor={noop}
        onSelect={noop}
        onClose={noop}
      />,
    );
    const minimalBenign = renderToStaticMarkup(
      <MemoryPicker
        presentation="minimal"
        characters={[{ id: 'operator', displayName: 'Operator: Vulpine', speakerName: 'Operator', frequency: '140.85' }]}
        current="operator"
        faceOf={() => face}
        onCursor={noop}
        onSelect={noop}
        onClose={noop}
      />,
    );
    expect(minimalDirty).toBe(minimalBenign);
    expect(minimalDirty).not.toMatch(UNSAFE_DISPLAY_RE);
  });

  test('ModelDropdown and modelWord sanitize wire labels, filter cleanly, and preserve benign output', async () => {
    expect(modelWord(dirty('codex'))).toBe('codex');
    expect(modelWord(JUNK_ONLY)).toBe('gateway default');
    expect(modelWord('codex')).toBe('codex');

    const closedDirty = renderToStaticMarkup(<ModelDropdown value={dirty('codex')} models={[dirty('codex'), dirty('claude')]} onChange={noop} />);
    const closedBenign = renderToStaticMarkup(<ModelDropdown value="codex" models={['codex', 'claude']} onChange={noop} />);
    expect(closedDirty).toBe(closedBenign);
    expect(closedDirty).not.toMatch(UNSAFE_DISPLAY_RE);

    const junkDead = renderToStaticMarkup(<ModelDropdown value={JUNK_ONLY} models={[JUNK_ONLY]} onChange={noop} />);
    expect(junkDead).toContain('disabled=""');
    expect(junkDead).toContain('<span>gateway default</span>');
    expect(junkDead).not.toMatch(UNSAFE_DISPLAY_RE);

    const dom = await installDom();
    try {
      const picked: string[] = [];
      const rawClaude = dirty('claude-sonnet');
      const mounted = await dom.render(<ModelDropdown value={dirty('codex')} models={[dirty('codex'), rawClaude, JUNK_ONLY]} onChange={(m) => picked.push(m)} />);
      mounted.host.querySelector<HTMLButtonElement>('.modelDropdownButton')!.click();
      await waitFor(() => mounted.host.querySelectorAll('[role="option"]').length === 2);
      const options = [...mounted.host.querySelectorAll<HTMLButtonElement>('[role="option"]')];
      expect(options.map((o) => o.textContent)).toEqual(['codex', 'claude-sonnet']);
      expect(mounted.host.innerHTML).not.toMatch(UNSAFE_DISPLAY_RE);
      options[1]!.click();
      expect(picked).toEqual([rawClaude]);
      mounted.unmount();
    } finally {
      await dom.uninstall();
    }
  });

  test('TranscriptDrawer and logFromLines sanitize observing headers, speakers, clocks, and captions', () => {
    const dirtyLines = [
      { speaker: dirty('You'), text: dirty('Status check'), at: dirty('14:30') },
      { speaker: dirty('Colonel'), text: dirty('All nominal'), at: dirty('14:31') },
    ];
    const benignLines = [
      { speaker: 'You', text: 'Status check', at: '14:30' },
      { speaker: 'Colonel', text: 'All nominal', at: '14:31' },
    ];
    expect(logFromLines(dirtyLines).log.turns).toHaveLength(1);

    for (const presentation of ['legacy', 'minimal'] as const) {
      const dirtyHtml = renderToStaticMarkup(
        <TranscriptDrawer
          presentation={presentation}
          lines={dirtyLines}
          liveCaption={dirty('Listening now')}
          observing={dirty('sess-9')}
          speakerName={(s) => dirty(s ?? 'Reply')}
          onCopy={noop}
          onClose={noop}
        />,
      );
      const benignHtml = renderToStaticMarkup(
        <TranscriptDrawer
          presentation={presentation}
          lines={benignLines}
          liveCaption="Listening now"
          observing="sess-9"
          speakerName={(s) => s ?? 'Reply'}
          onCopy={noop}
          onClose={noop}
        />,
      );
      expect(dirtyHtml).toBe(benignHtml);
      expect(dirtyHtml).toContain('data-observing="sess-9"');
      expect(dirtyHtml).toContain('observing sess-9 · read only');
      expect(dirtyHtml).toContain('<time>14:30</time>');
      expect(dirtyHtml).toContain('Colonel');
      expect(dirtyHtml).toContain('Listening now');
      expect(dirtyHtml).not.toMatch(UNSAFE_DISPLAY_RE);
    }

    const junkObservingHtml = renderToStaticMarkup(
      <TranscriptDrawer lines={[]} liveCaption={JUNK_ONLY} observing={JUNK_ONLY} onCopy={noop} onClose={noop} />,
    );
    expect(junkObservingHtml).toContain('data-observing=""');
    expect(junkObservingHtml).toContain('observing · read only');
    expect(junkObservingHtml).toContain('Nothing said yet.');
    expect(junkObservingHtml).not.toMatch(UNSAFE_DISPLAY_RE);
  });

  test('VigilKitChrome sanitizes live captions, describe rows, STT fault banners, and reading position', () => {
    expect(renderToStaticMarkup(<VigilLiveCaption text={dirty('partial words')} />)).toBe(
      renderToStaticMarkup(<VigilLiveCaption text="partial words" />),
    );
    expect(renderToStaticMarkup(<VigilLiveCaption text={JUNK_ONLY} />)).toBe('');

    const describeDirty = renderToStaticMarkup(
      <VigilChromeDescribe chrome={vigilVoiceChrome({ session: 'error', error: { message: dirty('Gateway timeout') } })} />,
    );
    const describeBenign = renderToStaticMarkup(
      <VigilChromeDescribe chrome={vigilVoiceChrome({ session: 'error', error: { message: 'Gateway timeout' } })} />,
    );
    expect(describeDirty).toBe(describeBenign);
    expect(describeDirty).toContain('title="Gateway timeout">Gateway timeout</dd>');
    expect(describeDirty).not.toMatch(UNSAFE_DISPLAY_RE);

    const describeJunk = renderToStaticMarkup(
      <VigilChromeDescribe chrome={vigilVoiceChrome({ session: 'error', error: { message: JUNK_ONLY } })} />,
    );
    expect(describeJunk).toContain('data-row-id="error"><dt>error</dt><dd title="none">none</dd>');
    expect(describeJunk).not.toMatch(UNSAFE_DISPLAY_RE);

    const sttDirty = renderToStaticMarkup(
      <VigilSttFaultBanner wire={{ sttBanner: dirty('Speech recognition lost.'), micReason: dirty('no recogniser') }} />,
    );
    const sttBenign = renderToStaticMarkup(
      <VigilSttFaultBanner wire={{ sttBanner: 'Speech recognition lost.', micReason: 'no recogniser' }} />,
    );
    expect(sttDirty).toBe(sttBenign);
    expect(sttDirty).toContain('data-recoverable="true"');
    expect(sttDirty).not.toMatch(UNSAFE_DISPLAY_RE);
    expect(renderToStaticMarkup(<VigilSttFaultBanner wire={{ sttBanner: JUNK_ONLY, micReason: JUNK_ONLY }} />)).toBe('');
    expect(renderToStaticMarkup(<VigilSttFaultBanner wire={{ sttBanner: 'Fault', micReason: JUNK_ONLY }} />)).toContain('data-recoverable="false"');

    const posDirty = renderToStaticMarkup(
      <VigilReadingPosition wire={{ read: null, position: { line: dirty('Doc, part 2 of 9.'), wordsRemaining: 340, state: dirty('paused') } }} />,
    );
    const posBenign = renderToStaticMarkup(
      <VigilReadingPosition wire={{ read: null, position: { line: 'Doc, part 2 of 9.', wordsRemaining: 340, state: 'paused' } }} />,
    );
    expect(posDirty).toBe(posBenign);
    expect(posDirty).toContain('data-state="paused"');
    expect(posDirty).not.toMatch(UNSAFE_DISPLAY_RE);
    expect(renderToStaticMarkup(<VigilReadingPosition wire={{ read: null, position: { line: JUNK_ONLY, wordsRemaining: 10, state: 'reading' } }} />)).toBe('');
    expect(renderToStaticMarkup(<VigilReadingPosition wire={{ read: JUNK_ONLY, position: { line: 'Still reading.', wordsRemaining: 10, state: 'reading' } }} />)).toContain('Still reading.');
  });

  test('OperationsPanel and personaWord sanitize diagnostics, plugins, device names, models, and status lines', () => {
    expect(personaWord({ supportCharacter: dirty('operator'), characters: [{ id: dirty('operator'), displayName: dirty('Colonel'), speakerName: 'Colonel' }] })).toBe('Colonel');
    expect(personaWord({ supportCharacter: dirty('operator'), characters: [{ id: dirty('operator'), displayName: JUNK_ONLY, speakerName: 'Colonel' }] })).toBe('operator');

    const basePlugins = pluginReadingsFromCounts();
    const makePlugins = (wrap: (s: string) => string): PluginReadings => ({
      ...basePlugins,
      herdr: {
        ...basePlugins.herdr,
        panel: {
          title: wrap('Fleet'),
          summary: wrap('1 active'),
          empty: wrap('No agents'),
          caption: wrap('Live fleet status'),
        },
        items: [{ key: 'h1', title: wrap('vulpine'), detail: wrap('running tests'), note: wrap('pane 4'), tone: 'attention', atMs: 1_700_000_000_000 }],
      },
      receipts: {
        ...basePlugins.receipts,
        panel: { ...basePlugins.receipts.panel, empty: wrap('No receipts'), caption: wrap('Receipt caption') },
        items: [],
      },
    });
    const makeRuntime = (wrap: (s: string) => string) => ({
      gatewayUrl: wrap('ws://127.0.0.1:28780'),
      agent: wrap('operator'),
      workspace: wrap('vulpine'),
      loadout: wrap('vigil'),
      persona: '',
      model: '',
      debugTraces: false,
      bargeInMinimumLevel: 0.18,
    });
    const makeSession = (wrap: (s: string) => string) => testVigilSession({
      connected: true,
      phase: 'idle',
      linkRow: wrap('linked'),
      sessionId: wrap('sess-42'),
      llmModel: wrap('codex'),
      pendingModel: wrap('claude'),
      availableModels: [wrap('codex'), wrap('claude')],
      sttStatus: wrap('Mic streaming'),
      micFault: wrap('Microphone busy'),
      micChoice: { deviceId: 'gone', deviceLabel: wrap('USB Mic'), inputChannel: 1, rawCapture: false },
      micDevices: [{ deviceId: 'dev-1', label: wrap('Studio Mic'), kind: 'audioinput' }],
      supportCharacter: 'operator',
      characters: [{ id: 'operator', displayName: wrap('Colonel'), speakerName: 'Colonel', frequency: '140.85' }],
      diagnostics: [{
        id: 'd1',
        at: 1_700_000_000_000,
        source: wrap('gateway'),
        event: wrap('session_ready'),
        data: { [wrap('note')]: wrap('ok'), nested: [wrap('alpha')] },
      }],
    });

    const dirtyHtml = renderToStaticMarkup(
      <OperationsPanel
        session={makeSession(dirty)}
        runtime={makeRuntime(dirty)}
        chrome={vigilVoiceChrome({ session: 'error', error: { message: dirty('Link hiccup') } })}
        plugins={makePlugins(dirty)}
        mirror={null}
        frameChoice="restored"
        activeFrame="restored"
        onChooseFrame={noop}
        pinnedMood={dirty('warm')}
        shownMood={dirty('warm')}
        onPinMood={noop}
        initialTab="diagnostics"
        onCopyTranscript={noop}
        onCopyDiagnostics={noop}
        onClose={noop}
      />,
    );
    const benignHtml = renderToStaticMarkup(
      <OperationsPanel
        session={makeSession((s) => s)}
        runtime={makeRuntime((s) => s)}
        chrome={vigilVoiceChrome({ session: 'error', error: { message: 'Link hiccup' } })}
        plugins={makePlugins((s) => s)}
        mirror={null}
        frameChoice="restored"
        activeFrame="restored"
        onChooseFrame={noop}
        pinnedMood="warm"
        shownMood="warm"
        onPinMood={noop}
        initialTab="diagnostics"
        onCopyTranscript={noop}
        onCopyDiagnostics={noop}
        onClose={noop}
      />,
    );
    expect(dirtyHtml).toBe(benignHtml);
    for (const token of ['USB Mic (by name)', 'Studio Mic', 'Mic streaming', 'Microphone busy', 'Requested claude', 'Live fleet status', 'running tests', 'pane 4', 'session_<wbr/>ready', 'alpha', 'Link hiccup']) {
      expect(dirtyHtml).toContain(token);
    }
    expect(dirtyHtml).not.toMatch(UNSAFE_DISPLAY_RE);

    type CircularDiagnostic = { label: string; self?: CircularDiagnostic };
    const circular: CircularDiagnostic = { label: dirty('loop') };
    circular.self = circular;
    const circularHtml = renderToStaticMarkup(
      <OperationsPanel
        session={testVigilSession({
          connected: true,
          sessionId: JUNK_ONLY,
          pendingModel: JUNK_ONLY,
          micDevices: [{ deviceId: 'dev-1', label: JUNK_ONLY, kind: 'audioinput' }],
          diagnostics: [{
            id: 'd-circ',
            at: 1_700_000_000_000,
            source: dirty('gw'),
            event: dirty('loop'),
            data: circular as never,
          }],
        })}
        runtime={{ ...makeRuntime((s) => s), workspace: JUNK_ONLY }}
        chrome={vigilVoiceChrome({ session: 'idle' })}
        plugins={basePlugins}
        mirror={null}
        frameChoice="restored"
        activeFrame="restored"
        onChooseFrame={noop}
        pinnedMood={JUNK_ONLY}
        shownMood={JUNK_ONLY}
        onPinMood={noop}
        initialTab="diagnostics"
        onCopyTranscript={noop}
        onCopyDiagnostics={noop}
        onClose={noop}
      />,
    );
    expect(circularHtml).toContain('<dt>Session</dt><dd title="pending">pending</dd>');
    expect(circularHtml).toContain('<dt>Workspace</dt><dd title="gateway default">gateway default</dd>');
    expect(circularHtml).toContain('>input 1</option>');
    expect(circularHtml).not.toContain('waiting for Gateway confirmation');
    expect(circularHtml).not.toMatch(UNSAFE_DISPLAY_RE);
  });

  test('MinimalSettingsPanel sanitizes runtime, mic, plugins, diagnostics, and wire refusals with benign identity', () => {
    const basePlugins = pluginReadingsFromCounts();
    const makePlugins = (wrap: (s: string) => string): PluginReadings => ({
      ...basePlugins,
      herdr: {
        ...basePlugins.herdr,
        panel: { title: wrap('Fleet'), summary: wrap('1 active'), empty: wrap('No agents'), caption: wrap('Live fleet') },
        items: [{ key: 'h1', title: wrap('vulpine'), detail: wrap('running'), note: wrap('pane 4'), tone: 'attention', atMs: 1_700_000_000_000 }],
      },
      receipts: {
        ...basePlugins.receipts,
        panel: { ...basePlugins.receipts.panel, empty: wrap('No receipts'), caption: wrap('Receipt caption') },
        items: [],
      },
    });
    const makeRuntime = (wrap: (s: string) => string) => ({
      gatewayUrl: wrap('ws://127.0.0.1:28780'),
      agent: wrap('operator'),
      workspace: wrap('vulpine'),
      loadout: wrap('vigil'),
      persona: '',
      model: '',
      debugTraces: false,
      bargeInMinimumLevel: 0.18,
    });
    const makeSession = (wrap: (s: string) => string) => testVigilSession({
      connected: true,
      phase: 'idle',
      error: wrap('Session hiccup'),
      linkRow: wrap('linked'),
      sessionId: wrap('sess-42'),
      llmModel: wrap('codex'),
      pendingModel: wrap('claude'),
      availableModels: [wrap('codex'), wrap('claude')],
      sttStatus: wrap('Mic streaming'),
      micFault: wrap('Microphone busy'),
      wire: { ...testVigilSession().wire, micReason: wrap('Gateway held mic') },
      micChoice: { deviceId: 'gone', deviceLabel: wrap('USB Mic'), inputChannel: 1, rawCapture: false },
      micDevices: [{ deviceId: 'dev-1', label: wrap('Studio Mic'), kind: 'audioinput' }],
      supportCharacter: 'operator',
      characters: [{ id: 'operator', displayName: wrap('Colonel'), speakerName: 'Colonel', frequency: '140.85' }],
      diagnostics: [{
        id: 'd1',
        at: 1_700_000_000_000,
        source: wrap('gateway'),
        event: wrap('session_ready'),
        data: { [wrap('note')]: wrap('ok'), nested: [wrap('alpha')] },
      }],
    });

    const dirtyHtml = renderToStaticMarkup(
      <MinimalSettingsPanel
        session={makeSession(dirty)}
        runtime={makeRuntime(dirty)}
        chrome={vigilVoiceChrome({ session: 'error', error: { message: dirty('Link hiccup') } })}
        plugins={makePlugins(dirty)}
        mirror={null}
        frameChoice="minimal"
        activeFrame="minimal"
        onChooseFrame={noop}
        pinnedMood=""
        shownMood="steady"
        onPinMood={noop}
        initialTab="diagnostics"
        onCopyTranscript={noop}
        onCopyDiagnostics={noop}
        onClose={noop}
      />,
    );
    const benignHtml = renderToStaticMarkup(
      <MinimalSettingsPanel
        session={makeSession((s) => s)}
        runtime={makeRuntime((s) => s)}
        chrome={vigilVoiceChrome({ session: 'error', error: { message: 'Link hiccup' } })}
        plugins={makePlugins((s) => s)}
        mirror={null}
        frameChoice="minimal"
        activeFrame="minimal"
        onChooseFrame={noop}
        pinnedMood=""
        shownMood="steady"
        onPinMood={noop}
        initialTab="diagnostics"
        onCopyTranscript={noop}
        onCopyDiagnostics={noop}
        onClose={noop}
      />,
    );
    expect(dirtyHtml).toBe(benignHtml);
    for (const token of ['USB Mic (by name)', 'Studio Mic', 'Mic streaming', 'Microphone busy', 'Gateway held mic', 'Requested claude', 'Session hiccup', 'Link hiccup', 'Live fleet', 'pane 4', 'session_<wbr/>ready', 'alpha']) {
      expect(dirtyHtml).toContain(token);
    }
    expect(dirtyHtml).not.toMatch(UNSAFE_DISPLAY_RE);

    type CircularDiagnostic = { label: string; self?: CircularDiagnostic };
    const circular: CircularDiagnostic = { label: dirty('loop') };
    circular.self = circular;
    const junkHtml = renderToStaticMarkup(
      <MinimalSettingsPanel
        session={testVigilSession({
          connected: true,
          sessionId: JUNK_ONLY,
          pendingModel: JUNK_ONLY,
          error: JUNK_ONLY,
          wire: { ...testVigilSession().wire, micReason: JUNK_ONLY },
          micDevices: [{ deviceId: 'dev-1', label: JUNK_ONLY, kind: 'audioinput' }],
          diagnostics: [{
            id: 'd-circ',
            at: 1_700_000_000_000,
            source: dirty('gw'),
            event: dirty('loop'),
            data: circular as never,
          }],
        })}
        runtime={{ ...makeRuntime((s) => s), workspace: JUNK_ONLY }}
        chrome={vigilVoiceChrome({ session: 'error', error: { message: JUNK_ONLY } })}
        plugins={basePlugins}
        mirror={null}
        frameChoice="minimal"
        activeFrame="minimal"
        onChooseFrame={noop}
        pinnedMood=""
        shownMood="steady"
        onPinMood={noop}
        initialTab="voice"
        onCopyTranscript={noop}
        onCopyDiagnostics={noop}
        onClose={noop}
      />,
    );
    expect(junkHtml).toContain('<dt>Session</dt><dd title="pending">pending</dd>');
    expect(junkHtml).toContain('<dt>Workspace</dt><dd title="gateway default">gateway default</dd>');
    expect(junkHtml).toContain('>Input 1</option>');
    expect(junkHtml).toContain('id="ops-talk-blocked"');
    expect(junkHtml).not.toContain('waiting for gateway confirmation');
    expect(junkHtml).not.toMatch(UNSAFE_DISPLAY_RE);
  });

  test('ParityOptions, SessionOptions, and DiagnosticsOptions sanitize wire display text while preserving raw selection IDs', async () => {
    const rawVoiceId = dirty('dry');
    const makeProfiles = (wrap: (s: string) => string, warmId = 'warm', dryId = 'dry') => ({
      ...NO_VOICE_PROFILES,
      currentPersona: 'operator',
      currentVoice: warmId,
      currentVoiceLabel: wrap('Warm'),
      voiceSource: wrap('persona default'),
      personas: [{ id: 'operator', displayName: wrap('Operator'), voices: [{ id: warmId, label: wrap('Warm') }, { id: dryId, label: wrap('Dry') }] }],
    });
    const voiceDirty = renderToStaticMarkup(
      <VoicePicker session={{ connected: true, voiceProfiles: makeProfiles(dirty), switchVoice: () => true }} />,
    );
    const voiceBenign = renderToStaticMarkup(
      <VoicePicker session={{ connected: true, voiceProfiles: makeProfiles((s) => s), switchVoice: () => true }} />,
    );
    expect(voiceDirty).toBe(voiceBenign);
    expect(voiceDirty).toContain('>Warm</option>');
    expect(voiceDirty).toContain('>Dry</option>');
    expect(voiceDirty).toContain('Effective voice: Warm · persona default.');
    expect(voiceDirty).not.toMatch(UNSAFE_DISPLAY_RE);

    const dom = await installDom();
    try {
      const pickedVoices: string[] = [];
      const page = await dom.render(
        <VoicePicker session={{ connected: true, voiceProfiles: makeProfiles(dirty, 'warm', rawVoiceId), switchVoice: (v) => { pickedVoices.push(v); return true; } }} />,
      );
      const select = page.host.querySelector<HTMLSelectElement>('#vigil-voice')!;
      expect([...select.options].map((o) => o.textContent)).toEqual(['Warm', 'Dry']);
      select.value = rawVoiceId;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      expect(pickedVoices).toEqual([rawVoiceId]);
      page.unmount();
    } finally {
      await dom.uninstall();
    }

    const roomDirty = renderToStaticMarkup(<RoomSection options={testOptions()} session={{ room: dirty('office'), connected: true }} />);
    const roomBenign = renderToStaticMarkup(<RoomSection options={testOptions()} session={{ room: 'office', connected: true }} />);
    expect(roomDirty).toBe(roomBenign);
    expect(roomDirty).toContain('This page declares the room office.');
    expect(roomDirty).not.toMatch(UNSAFE_DISPLAY_RE);
    const roomJunk = renderToStaticMarkup(<RoomSection options={testOptions()} session={{ room: JUNK_ONLY, connected: true }} />);
    expect(roomJunk).toContain("This page declares no room: the gateway&#x27;s default room.");
    expect(roomJunk).not.toMatch(UNSAFE_DISPLAY_RE);

    const rawSessId = dirty('glyph-7');
    const liveRow = { sessionId: rawSessId, role: dirty('full'), kind: dirty('overlay'), textOnly: false, observing: null, phase: dirty('speaking'), observable: true };
    expect(sessionOptionLabel(liveRow, null)).toBe('glyph-7 · overlay full · speaking');
    expect(observeStatus({ observeSwitch: dirty('glyph-7'), observing: dirty('glyph-7') })).toBe('Observing glyph-7 · read only (asked for glyph-7).');
    expect(observeStatus({ observeSwitch: JUNK_ONLY, observing: JUNK_ONLY })).toBe("Observing · read only (asked for the gateway's pick).");
    expect(sampleLabel(dirty('pie.v1'))).toBe('pie.v1 (unknown kind: the fallback card)');
    expect(verbListens({ id: 'v1', what: dirty('Status'), phrases: [dirty('sitrep')], enabled: 'off', when: dirty('always'), uses30d: 0 })).toBe('off (always)');

    const verbsDirty = renderToStaticMarkup(
      <DirectVerbsSection verbs={[{ id: dirty('sitrep'), what: dirty('Speaks status.'), phrases: [dirty('sitrep'), JUNK_ONLY], enabled: 'on', when: dirty('always'), uses30d: 3 }]} />,
    );
    const verbsBenign = renderToStaticMarkup(
      <DirectVerbsSection verbs={[{ id: 'sitrep', what: 'Speaks status.', phrases: ['sitrep'], enabled: 'on', when: 'always', uses30d: 3 }]} />,
    );
    expect(verbsDirty).toBe(verbsBenign);
    expect(verbsDirty).not.toMatch(UNSAFE_DISPLAY_RE);

    const sessOptsHtml = renderToStaticMarkup(
      <SessionOptions
        options={testOptions()}
        session={testVigilSession({
          connected: true,
          liveSessions: { type: 'live_sessions', requestId: null, observable: 1, ownSession: 'own', sessions: [liveRow] },
          observeSwitch: dirty('glyph-7'),
          observing: dirty('glyph-7'),
          directVerbs: [{ id: dirty('sitrep'), what: dirty('Speaks status.'), phrases: [dirty('sitrep')], enabled: 'on', when: dirty('always'), uses30d: 1 }],
        })}
        onShown={noop}
      />,
    );
    expect(sessOptsHtml).toContain('>glyph-7 · overlay full · speaking</option>');
    expect(sessOptsHtml).toContain('Observing glyph-7 · read only (asked for glyph-7).');

    const dirtyRig = { kind: 'clip' as const, manifestId: dirty('vulpi v4'), state: dirty('thinking'), decode: 'snapshots' as const, decodeMs: 120 };
    expect(rigLine(dirtyRig)).toBe('rig: vulpi v4 · clip · thinking · snapshots decoded in 120 ms');
    const baseOpts = testOptions();
    const diagDirty = renderToStaticMarkup(
      <DiagnosticsOptions
        options={testOptions({ lastRig: dirtyRig, camera: { ...baseOpts.camera, word: dirty('live') } })}
        session={{ connected: true, diagnostics: [], offersControl: () => true }}
        showcaseServed={false}
        wakeLockSupported
      />,
    );
    const diagBenign = renderToStaticMarkup(
      <DiagnosticsOptions
        options={testOptions({ lastRig: { kind: 'clip', manifestId: 'vulpi v4', state: 'thinking', decode: 'snapshots', decodeMs: 120 }, camera: { ...baseOpts.camera, word: 'live' } })}
        session={{ connected: true, diagnostics: [], offersControl: () => true }}
        showcaseServed={false}
        wakeLockSupported
      />,
    );
    expect(diagDirty).toBe(diagBenign);
    expect(diagDirty).not.toMatch(UNSAFE_DISPLAY_RE);
  });

  test('HerdrFocusConfirmationDialog, HerdrCommandConfirmationDialog, and VigilUpdateNeededNotice sanitize wire text with benign identity', () => {
    const focusDirty = renderToStaticMarkup(
      <HerdrFocusConfirmationDialog
        challenge={{ action: 'herdr.pane.focus', capability: 'herdr.pane.focus', paneId: dirty('ws:pane-1'), sessionId: 's1', nonce: dirty('nonce-1'), expiresAtMs: 99_999 }}
        onDecision={noop}
      />,
    );
    const focusBenign = renderToStaticMarkup(
      <HerdrFocusConfirmationDialog
        challenge={{ action: 'herdr.pane.focus', capability: 'herdr.pane.focus', paneId: 'ws:pane-1', sessionId: 's1', nonce: 'nonce-1', expiresAtMs: 99_999 }}
        onDecision={noop}
      />,
    );
    expect(focusDirty).toBe(focusBenign);
    expect(focusDirty).toContain('data-id="nonce-1"');
    expect(focusDirty).toContain('<code>ws:pane-1</code>');
    expect(focusDirty).not.toMatch(UNSAFE_DISPLAY_RE);

    const cmdDirty = renderToStaticMarkup(
      <HerdrCommandConfirmationDialog
        challenge={{ action: 'herdr.pane.command', capability: 'herdr.pane.command', ownershipId: 'own-1', recipe: 'working_directory', paneId: dirty('ws:pane-2'), sessionId: 's1', nonce: dirty('nonce-2'), expiresAtMs: 99_999 }}
        onDecision={noop}
      />,
    );
    const cmdBenign = renderToStaticMarkup(
      <HerdrCommandConfirmationDialog
        challenge={{ action: 'herdr.pane.command', capability: 'herdr.pane.command', ownershipId: 'own-1', recipe: 'working_directory', paneId: 'ws:pane-2', sessionId: 's1', nonce: 'nonce-2', expiresAtMs: 99_999 }}
        onDecision={noop}
      />,
    );
    expect(cmdDirty).toBe(cmdBenign);
    expect(cmdDirty).toContain('data-id="nonce-2"');
    expect(cmdDirty).toContain('<code>ws:pane-2</code>');
    expect(cmdDirty).not.toMatch(UNSAFE_DISPLAY_RE);

    const unknownRecipeHtml = renderToStaticMarkup(
      <HerdrCommandConfirmationDialog
        challenge={{
          action: 'herdr.pane.command',
          capability: 'herdr.pane.command',
          ownershipId: 'own-1',
          recipe: dirty('custom_recipe') as never,
          paneId: dirty('ws:pane-3'),
          sessionId: 's1',
          nonce: dirty('nonce-3'),
          expiresAtMs: 99_999,
        }}
        onDecision={noop}
      />,
    );
    expect(unknownRecipeHtml).toContain('<strong>custom_recipe</strong>');
    expect(unknownRecipeHtml).not.toMatch(UNSAFE_DISPLAY_RE);

    const updateDirty = renderToStaticMarkup(
      <VigilUpdateNeededNotice
        update={{
          side: dirty('gateway') as never,
          product: dirty('gateway'),
          version: dirty('0.1.0'),
          floor: dirty('0.2.0'),
          update_via: dirty('other') as never,
        }}
        onRetry={noop}
      />,
    );
    const updateBenign = renderToStaticMarkup(
      <VigilUpdateNeededNotice
        update={{ side: 'gateway', product: 'gateway', version: '0.1.0', floor: '0.2.0', update_via: 'other' }}
        onRetry={noop}
      />,
    );
    expect(updateDirty).toBe(updateBenign);
    expect(updateDirty).toContain('data-update-side="gateway"');
    expect(updateDirty).toContain('data-update-product="gateway"');
    expect(updateDirty).toContain('data-update-via="other"');
    expect(updateDirty).toContain('Your Vulpine Gateway runs 0.1.0; this Vigil needs 0.2.0 or newer.');
    expect(updateDirty).not.toMatch(UNSAFE_DISPLAY_RE);

    const junkWords = updateNeededWords({
      side: JUNK_ONLY as never,
      product: JUNK_ONLY,
      version: JUNK_ONLY,
      floor: JUNK_ONLY,
      update_via: JUNK_ONLY as never,
    });
    expect(junkWords.lead).toBe('This Vulpine runs an older build; the gateway needs the required version or newer.');
    expect(junkWords.guidance).toBe('Reload or update Vulpine to the required version or newer, then try again.');
  });

  test('LookOptions, HardpointTransitionSection, VigilCueIndicator, ErrorBoundary, and sibling secondary surfaces sanitize display text while preserving emoji ZWJ', async () => {
    const EMOJI_ZWJ = '\u{1F469}\u200d\u{1F4BB} \u{1F3F3}\ufe0f\u200d\u{1F308}';
    const baseSettings = readVigilSettings({ env: {}, search: '', origin: 'http://127.0.0.1:5173', storage: null });
    const baseOpts = testOptions();

    const makeLookOpts = (wrap: (s: string) => string) => testOptions({
      settings: { ...baseSettings, portrait: { ...baseSettings.portrait, kind: 'live2d' } },
      portraitStatus: wrap(`Live2D ready ${EMOJI_ZWJ}`),
      live2d: { emotes: [wrap('Emote-Happy')], wear: noop, worn: null },
      rigNames: [wrap('wave')],
      clipRoute: true,
      camera: {
        ...baseOpts.camera,
        state: 'live',
        word: wrap('live 720p'),
        choice: { deviceId: 'missing', deviceLabel: wrap('Desk Cam') },
        cameras: [{ deviceId: 'cam-1', label: wrap("Alex's iPhone Camera"), kind: 'videoinput' }],
      },
    });
    const makeClipVigil = (wrap: (s: string) => string) => ({
      requestAvatar: noop,
      sendAvatar: () => true,
      avatarSend: { name: 'wave', tone: 'routed' as const, line: wrap(`routed wave ${EMOJI_ZWJ}`) },
    });
    const lookDirty = renderToStaticMarkup(<LookOptions options={makeLookOpts(dirty)} vigil={makeClipVigil(dirty)} />);
    const lookBenign = renderToStaticMarkup(<LookOptions options={makeLookOpts((s) => s)} vigil={makeClipVigil((s) => s)} />);
    expect(lookDirty).toBe(lookBenign);
    expect(lookDirty).toContain(`Live2D ready ${EMOJI_ZWJ}`);
    expect(lookDirty).toContain('>happy</button>');
    expect(lookDirty).toContain('>wave</button>');
    expect(lookDirty).toContain(`routed wave ${EMOJI_ZWJ}`);
    expect(lookDirty).toContain('Desk Cam (by name)');
    expect(lookDirty).toContain("Alex&#x27;s iPhone Camera (iPhone, Continuity)");
    expect(cameraOptionLabel({ deviceId: 'c1', label: JUNK_ONLY, kind: 'videoinput' }, 2)).toBe('camera 3');
    expect(cameraOptionLabel({ deviceId: 'c2', label: dirty(`Cam ${EMOJI_ZWJ}`), kind: 'videoinput' }, 0)).toBe(`Cam ${EMOJI_ZWJ}`);

    const makeHardpoint = (wrap: (s: string) => string) => {
      const base = createHardpointTransitionState([
        {
          slot: 'stt',
          priorWorkingModelId: wrap('parakeet-v2'),
          options: [
            { modelId: wrap('parakeet-v2'), provider: wrap('local'), runtime: wrap('mlx'), pinStatus: 'pinned', compatible: true, footprintSummary: wrap('400 MB'), isAttached: true },
            { modelId: 'parakeet-v3', provider: wrap('local'), runtime: wrap('mlx'), pinStatus: 'unpinned', compatible: true, footprintSummary: wrap('520 MB'), isAttached: false },
            { modelId: wrap('legacy-v1'), provider: wrap('local'), runtime: wrap('cpu'), pinStatus: 'pinned', compatible: false, incompatibilityReason: wrap('ABI mismatch'), footprintSummary: wrap('100 MB'), isAttached: false },
          ],
        },
      ], 'stt');
      const selected = selectHardpointCandidate(base, 'parakeet-v3').state;
      const previewed = previewHardpointTransition(selected).state;
      const confirming = requestHardpointConfirm(previewed).state;
      const health: HardpointSlotHealthSummary = {
        slot: 'stt',
        slotLabel: wrap('Speech-to-Text'),
        status: 'degraded',
        statusBadge: { label: wrap('degraded'), tone: 'warn' },
        recommendedAction: 'rollback',
        advice: wrap(`Rollback recommended ${EMOJI_ZWJ}`),
        reasons: [wrap('probe timeout')],
        flapping: true,
        recentReceiptCount: 3,
        recentFailureCount: 2,
        recentRollbackCount: 1,
        consecutiveFailureCount: 2,
        rollbackInProgress: false,
        rollbackAvailable: true,
        rollbackTargetModelId: wrap('parakeet-v2'),
        attachedModelId: wrap('parakeet-v2'),
      };
      return {
        state: {
          ...confirming,
          preview: confirming.preview
            ? {
                ...confirming.preview,
                confirmPhrase: wrap(confirming.preview.confirmPhrase),
                warnings: [wrap('Unpinned digest warning')],
              }
            : null,
          lastNotice: wrap(`Switched ${EMOJI_ZWJ}`),
          autoRolledBackReason: wrap('probe failed'),
          lastError: { code: 'unknown_model' as const, detail: wrap('bad digest') },
        },
        slotHealth: { stt: health },
      };
    };
    const hpDirty = renderToStaticMarkup(<HardpointTransitionSection {...makeHardpoint(dirty)} mode="onboarding" />);
    const hpBenign = renderToStaticMarkup(<HardpointTransitionSection {...makeHardpoint((s) => s)} mode="onboarding" />);
    expect(hpDirty).toBe(hpBenign);
    expect(hpDirty).toContain('data-phase="confirm_pending"');
    expect(hpDirty).toContain(`Rollback recommended ${EMOJI_ZWJ}`);
    expect(hpDirty).toContain(`Switched ${EMOJI_ZWJ}`);
    expect(hpDirty).toContain('ABI mismatch');
    expect(hpDirty).toContain('Unpinned digest warning');
    expect(hpDirty).toContain('probe timeout');
    expect(hpDirty).toContain('bad digest');

    const cueDirty = renderToStaticMarkup(
      <VigilCueIndicator notice={{ feature: ANNOUNCE_CUE_FEATURE, kind: 'announce_cue', cue: { type: 'announce_cue', id: 'a1', source: dirty(`herdr_ops_${EMOJI_ZWJ}`), critical: true, here: true } }} />,
    );
    const cueBenign = renderToStaticMarkup(
      <VigilCueIndicator notice={{ feature: ANNOUNCE_CUE_FEATURE, kind: 'announce_cue', cue: { type: 'announce_cue', id: 'a1', source: `herdr_ops_${EMOJI_ZWJ}`, critical: true, here: true } }} />,
    );
    expect(cueDirty).toBe(cueBenign);
    expect(cueDirty).toContain(`Urgent announcement · herdr ops ${EMOJI_ZWJ}`);
    expect(cueNoticeLabel({ feature: ANNOUNCE_CUE_FEATURE, kind: 'announce_cue', cue: { type: 'announce_cue', id: 'a2', source: JUNK_ONLY, critical: false, here: true } })).toBe('Announcement');

    const chipHtml = renderToStaticMarkup(
      <ChipTapKey notice={{ id: 1, kind: 'radio', tone: 'info', text: dirty(`Run it ${EMOJI_ZWJ}?`), action: 'run_as_turn' }} onTap={noop} />,
    );
    expect(chipHtml).toContain(`aria-label="Run it ${EMOJI_ZWJ}? Run it"`);

    const composerDirty = renderToStaticMarkup(<TextComposer connected={false} disconnectedHint={dirty(`Offline ${EMOJI_ZWJ}`)} onSend={() => false} />);
    const composerBenign = renderToStaticMarkup(<TextComposer connected={false} disconnectedHint={`Offline ${EMOJI_ZWJ}`} onSend={() => false} />);
    expect(composerDirty).toBe(composerBenign);
    expect(renderToStaticMarkup(<TextComposer connected={false} disconnectedHint={JUNK_ONLY} onSend={() => false} />)).toContain('Reconnect to send.');

    const profileDirty = renderToStaticMarkup(
      <WorkspaceProfileControls
        party="assistant"
        options={testOptions({ portraitStatus: dirty(`Ready ${EMOJI_ZWJ}`) })}
        session={testVigilSession({ supportCharacter: 'op', characters: [{ id: 'op', displayName: dirty(`Colonel ${EMOJI_ZWJ}`), speakerName: 'Colonel', frequency: '140.85' }] })}
        avatar={{ enabled: true, load: noop, unload: noop }}
        openMemory={noop}
      />,
    );
    expect(profileDirty).toContain(`Colonel ${EMOJI_ZWJ}`);
    expect(profileDirty).toContain(`Ready ${EMOJI_ZWJ}`);

    const poisonedThrown = { toString() { throw new Error('boom'); } };
    expect(ErrorBoundary.getDerivedStateFromError(poisonedThrown).error.message).toBe('Unexpected render error');

    const dom = await installDom();
    const origError = console.error;
    console.error = noop;
    try {
      function Boom(): React.ReactElement {
        throw new Error(`${dirty(`Crash ${EMOJI_ZWJ}`)}\n${dirty('Line 2')}`);
      }
      const mounted = await dom.render(
        <ErrorBoundary name={dirty('Operations')} closeLabel={dirty('dismiss')} onClose={noop}><Boom /></ErrorBoundary>,
      );
      expect(mounted.host.querySelector('[data-boundary="Operations"]')).not.toBeNull();
      expect(mounted.host.querySelector('b')?.textContent).toBe('Operations failed to draw');
      expect(mounted.host.querySelector('code')?.textContent).toBe(`Crash ${EMOJI_ZWJ}\nLine 2`);
      expect(mounted.host.querySelector('button')?.textContent).toBe('dismiss');
      mounted.unmount();
    } finally {
      console.error = origError;
      await dom.uninstall();
    }

    const dirtyCueNotice: CueNotice = {
      feature: ANNOUNCE_CUE_FEATURE,
      kind: 'announce_cue',
      cue: {
        type: 'announce_cue',
        id: `${dirty('ann-7')}\n\tpart2`,
        source: `${dirty(`herdr_ops_${EMOJI_ZWJ}`)}\r\nline2`,
        critical: true,
        here: false,
      },
    };
    const diagClean = cueDiagnosticData(dirtyCueNotice);
    expect(diagClean).toEqual({
      feature: ANNOUNCE_CUE_FEATURE,
      id: 'ann-7 part2',
      source: `herdr_ops_${EMOJI_ZWJ} line2`,
      critical: true,
      here: false,
    });
    if (diagClean.feature === ANNOUNCE_CUE_FEATURE) {
      expect(diagClean.id).not.toMatch(/[\r\n\t]/);
      expect(diagClean.source).not.toMatch(/[\r\n\t]/);
      expect(diagClean.id).not.toMatch(UNSAFE_DISPLAY_RE);
      expect(diagClean.source.replaceAll(EMOJI_ZWJ, '')).not.toMatch(UNSAFE_DISPLAY_RE);
    }
    const benignClassified = classifyCueEvent({
      type: ANNOUNCE_CUE_FEATURE,
      id: 'ann-8',
      source: 'herdr_ops',
      critical: false,
      here: true,
    });
    expect(benignClassified?.kind).toBe('announce_cue');
    expect(cueDiagnosticData(benignClassified!)).toEqual({
      feature: ANNOUNCE_CUE_FEATURE,
      id: 'ann-8',
      source: 'herdr_ops',
      critical: false,
      here: true,
    });

    const runCardText = (props: { connected: boolean; linkRow: string; phase: string; eventCount: number }) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const root = yield* TestHost.mount(DiagnosticsSummaryCard, props);
          return root.text();
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer())),
      );
    const cardDirty = await runCardText({
      connected: true,
      linkRow: `${dirty(`linked\n${EMOJI_ZWJ}`)}\r\tnow`,
      phase: `${dirty(`speaking\u2028${EMOJI_ZWJ}`)}\nnext`,
      eventCount: 2,
    });
    const cardBenign = await runCardText({
      connected: true,
      linkRow: `linked ${EMOJI_ZWJ} now`,
      phase: `speaking ${EMOJI_ZWJ} next`,
      eventCount: 2,
    });
    expect(cardDirty).toBe(cardBenign);
    expect(cardDirty).toContain(`Link: linked ${EMOJI_ZWJ} now`);
    expect(cardDirty).toContain(`phase: speaking ${EMOJI_ZWJ} next · 2 diagnostic events`);
    expect(cardDirty).not.toMatch(/[\r\n\t\u2028\u2029]/);
    expect(cardDirty.replaceAll(EMOJI_ZWJ, '')).not.toMatch(UNSAFE_DISPLAY_RE);

    const cardJunk = await runCardText({
      connected: false,
      linkRow: JUNK_ONLY,
      phase: JUNK_ONLY,
      eventCount: 1,
    });
    expect(cardJunk).toContain('Link: offline');
    expect(cardJunk).toContain('phase: unknown · 1 diagnostic event');
    expect(cardJunk).not.toMatch(UNSAFE_DISPLAY_RE);

    const browserSttDirty = renderToStaticMarkup(
      <VigilBrowserStt
        offer={{ offered: true, reason: 'transport_closed', sessionId: 's1' }}
        loader="ready"
        device={`${dirty(`webgpu\n${EMOJI_ZWJ}`)}\tfast` as never}
        recording={false}
        onEnable={noop}
        onDictate={noop}
      />,
    );
    const browserSttBenign = renderToStaticMarkup(
      <VigilBrowserStt
        offer={{ offered: true, reason: 'transport_closed', sessionId: 's1' }}
        loader="ready"
        device={`webgpu ${EMOJI_ZWJ} fast` as never}
        recording={false}
        onEnable={noop}
        onDictate={noop}
      />,
    );
    expect(browserSttDirty).toBe(browserSttBenign);
    expect(browserSttDirty).toContain(`title="whisper-tiny.en on webgpu ${EMOJI_ZWJ} fast"`);
    expect(browserSttDirty).not.toMatch(/[\r\n\t\u2028\u2029]/);
    expect(browserSttDirty.replaceAll(EMOJI_ZWJ, '')).not.toMatch(UNSAFE_DISPLAY_RE);

    const browserSttJunk = renderToStaticMarkup(
      <VigilBrowserStt
        offer={{ offered: true, reason: 'transport_closed', sessionId: 's1' }}
        loader="ready"
        device={JUNK_ONLY as never}
        recording={false}
        onEnable={noop}
        onDictate={noop}
      />,
    );
    expect(browserSttJunk).toContain('title="whisper-tiny.en"');
    expect(browserSttJunk).not.toMatch(UNSAFE_DISPLAY_RE);
  });

  test('ConversationLog and OperationsPanel use prototype-safe lookups and sanitize dynamic status/time fields', () => {
    const protoLog: TurnLog = JSON.parse(JSON.stringify({
      turns: [
        {
          key: 'div-1',
          kind: 'session',
          atMs: 1_700_000_000_000,
          observed: false,
          readout: null,
          user: null,
          ask: null,
          actions: [],
          reply: '',
          replyDone: true,
          speaker: null,
          panels: [],
          error: null,
          interrupted: false,
          divider: { after: 'constructor' },
        },
        {
          key: 'turn-1',
          kind: 'turn',
          atMs: 1_700_000_001_000,
          observed: false,
          readout: null,
          user: null,
          ask: {
            method: 'confirm',
            title: dirty('Proceed?'),
            options: [],
            answer: null,
            answeredBy: null,
            outcome: dirty('timed_out'),
          },
          actions: [{ key: 'a1', label: dirty('Check'), via: 'tool', state: 'toString', ms: 12 }],
          reply: '',
          replyDone: true,
          speaker: null,
          panels: [],
          error: null,
          interrupted: false,
        },
      ],
      jobs: [{
        key: 'j1',
        turnKey: 'turn-1',
        kind: 'valueOf',
        label: dirty('Worker'),
        state: 'stopped',
        inferred: false,
        startedAtMs: 1_700_000_001_000,
        settledAtMs: 1_700_000_002_000,
        detail: dirty('done'),
        stopReason: dirty('user_cancelled'),
      }],
      dropped: 0,
      ended: null,
    }));
    const logHtml = renderToStaticMarkup(
      <ConversationLog
        log={protoLog}
        placement="inline"
        speakerName={() => 'Operator'}
        timeOf={() => dirty('12:00:00')}
      />,
    );
    expect(logHtml).toContain('<span class="clDividerWhy"></span>');
    expect(logHtml).toContain('aria-label="Check: , 12 ms"');
    expect(logHtml).toContain('<span class="clJobKind"></span>');
    expect(logHtml).toContain('<time>12:00:00</time>');
    expect(logHtml).toContain('(timed out)');
    expect(logHtml).not.toContain('function ');
    expect(logHtml).not.toMatch(UNSAFE_DISPLAY_RE);

    const protoPlugins: PluginReadings = Object.create(pluginReadingsFromCounts());
    const opsHtml = renderToStaticMarkup(
      <OperationsPanel
        session={testVigilSession({ connected: true })}
        runtime={{ gatewayUrl: 'ws://127.0.0.1:9/voice', agent: 'operator', workspace: '', loadout: 'vigil', persona: '', model: '', debugTraces: false, bargeInMinimumLevel: 0.18 }}
        chrome={vigilVoiceChrome({ session: 'idle' })}
        plugins={protoPlugins}
        mirror={null}
        frameChoice="restored"
        activeFrame="restored"
        onChooseFrame={noop}
        pinnedMood=""
        shownMood="steady"
        onPinMood={noop}
        initialTab={JSON.parse('"constructor"')}
        onCopyTranscript={noop}
        onCopyDiagnostics={noop}
        onClose={noop}
      />,
    );
    expect(opsHtml).toContain('id="ops-tab-look" role="tab" aria-label="Look" aria-selected="true"');
    expect(opsHtml).not.toContain('data-plugin-card=');
    expect(opsHtml).not.toContain('function ');
  });
});
