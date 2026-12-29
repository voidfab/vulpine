import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { basePaletteForMood, pluginReadingsFromCounts, pluginReadingsFromEntries, VOICE_PLUGIN_IDS, type PluginReadings } from '@voidfab/vulpine-voice-client/presentation';

import { VIGIL_FRAMES, frameFor, isVigilFrameChoice, resolveFrame } from '../src/frame/registry';
import { VIGIL_FRAME_IDS, type VigilFrameProps, type PortraitReading } from '../src/frame/types';
import { MemoryPicker } from '../src/memory/MemoryPicker';
import { TranscriptDrawer } from '../src/TranscriptDrawer';
import { OperationsPanel, OPERATIONS_TABS } from '../src/operations/OperationsPanel';
import type { VigilSession } from '../src/session/useVigilSession';
import { vigilVoiceChrome } from '../src/voiceChrome';
import { faceAt, faceFor, MOUTH_MIN_HOLD_MS } from '../src/portrait/faceFrames';
import { portraitLifeStyle } from '../src/portrait/PortraitScreen';
import { PortraitScreen } from '../src/portrait/PortraitScreen';
import { initialWireNotices, isWireNoticeError, readWireNotices, reduceWireNotices, STT_WAKING_WORDS } from '@voidfab/vulpine-voice-ui-state';
import { initialToolActivity, readToolActivity, reduceToolActivity } from '@voidfab/vulpine-voice-client/presentation';
import type { VoiceClientEvent } from '@voidfab/vulpine-voice-client';
import { noticeLine, toolTint } from '../src/frame/parts';
import { VigilReadingPosition, VigilSttFaultBanner } from '../src/VigilKitChrome';
import { vigilWireReading } from '../src/session/gatewaySignals';
import { testVigilSession } from './dom/harness';

const face = { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png', eyes1: 'blink.png' };
const noop = () => {};

function session(overrides: Partial<VigilSession> = {}): VigilSession {
  return testVigilSession({
    phase: 'speaking', gatewayMood: 'wry', notice: null, toolActivity: { activity: null, word: null, tone: null }, transcript: [], assistantResponse: '', supportCharacter: 'operator',
    characters: [
      { id: 'operator', displayName: 'Operator: Vulpine', speakerName: 'Operator', frequency: '140.85' },
      { id: 'relay', displayName: 'Relay Desk', speakerName: 'Relay', frequency: '141.12' },
    ],
    inputLevel: 0.2, outputLevel: 0.6, error: null, connected: true, liveCaption: '', sttStatus: 'mic streaming',
    llmModel: 'codex', pendingModel: '', availableModels: ['codex', 'claude'], pttActive: false, showStatus: true,
    autoMicEnabled: true, sessionId: 's1', diagnostics: [], herdrFocusChallenge: null, herdrCommandChallenge: null,
    decideHerdrFocus: noop, decideHerdrCommand: noop, placeCall: async () => {}, startPushToTalk: async () => {}, stopTalking: noop,
    interrupt: noop, newCall: noop, testCall: noop, toggleStatus: noop, toggleAutoMic: noop, switchCharacter: noop,
    switchModel: noop, clearDiagnostics: noop,
    micChoice: { deviceId: 'mixer', deviceLabel: 'USB Mixer XS', inputChannel: 1, rawCapture: true },
    micDevices: [{ deviceId: 'mixer', label: 'USB Mixer XS', kind: 'audioinput' }], chooseMic: noop, refreshMicDevices: async () => {},
    linkRow: 'linked',
    ...overrides,
  });
}

const blocked: PluginReadings = pluginReadingsFromEntries(
  [{ continuityId: 'c1', target: 'vulpine', paneId: 'p4', status: 'blocked', observerGeneration: 1, observedAtMs: 1_000 }],
  [{ eventId: 'e1', workId: 'sweep', state: 'completed', generation: 1, settledAtMs: 2_000, payloadRetained: false }],
);

function props(overrides: Partial<VigilFrameProps> = {}): VigilFrameProps {
  const chrome = vigilVoiceChrome({ session: 'speaking', inputLevel: 0.2, outputLevel: 0.6 });
  const support: PortraitReading = { set: face, name: 'Colonel', level: 0.6, active: true, state: 'speaking' };
  const operator: PortraitReading = { set: face, name: 'You', level: 0.2, active: false, state: 'speaking' };
  return {
    session: session(), chrome, support, operator, frequency: '140.85',
    dialogLines: [
      { speaker: 'You', text: "What's holding up pane four?", at: '14:31' },
      { speaker: 'Colonel', text: 'Pane four stopped on an **approval**.', at: '14:31' },
    ],
    systemNotice: 'mic streaming', plugins: pluginReadingsFromCounts(), mood: { name: 'wry', palette: basePaletteForMood('wry') },
    tick: 0, reducedMotion: false, openMemory: noop, openOperations: noop, copyTranscript: noop, openTranscript: noop,
    ...overrides,
  };
}

const render = (id: (typeof VIGIL_FRAME_IDS)[number], p: VigilFrameProps) => renderToStaticMarkup(<>{frameFor(id).render(p)}</>);

describe('Vigil frames', () => {
  test('Eros is first, then explicit Minimal and the one codec frame, Restored', () => {
    expect(VIGIL_FRAMES.map((frame) => frame.id)).toEqual(['eros', 'minimal', 'restored']);
    expect(isVigilFrameChoice('auto')).toBe(true);
    expect(isVigilFrameChoice('rack')).toBe(false);
  });

  test('auto starts Eros on every screen without overriding explicit frame choices', () => {
    expect(resolveFrame('auto', 'phone')).toBe('eros');
    expect(resolveFrame('auto', 'desk')).toBe('eros');
    expect(resolveFrame('auto', 'second-screen')).toBe('eros');
    expect(resolveFrame('restored', 'phone')).toBe('restored');
  });

  test('every legacy frame keeps its frequency and operator names (the workspace frames have no radio furniture)', () => {
    for (const id of VIGIL_FRAME_IDS.filter((id) => id !== 'minimal' && id !== 'eros')) {
      const html = render(id, props());
      expect(html).toContain('140.85');
      expect(html).toMatch(/YOU|You/);
    }
  });

  test('the new frames show every phase on the portraits, including thinking', () => {
    const thinking = props({ support: { set: face, name: 'Colonel', level: 0, active: true, state: 'thinking' } });
    for (const id of ['restored'] as const) {
      expect(render(id, thinking)).toContain('data-state="thinking"');
    }
  });

  test('tuning and errors fill the support portrait with static', () => {
    const tuning = props({ support: { set: face, name: 'Relay', level: 0, active: false, state: 'tuning' } });
    expect(render('restored', tuning)).toContain('class="portraitStatic"');
    const quiet = render('restored', props());
    expect(quiet).not.toContain('portraitStatic');
  });

  test('a blocked pane rings Restored', () => {
    expect(render('restored', props({ plugins: blocked }))).toContain('INCOMING CALL');
  });

  test('with nothing live Restored does not ring', () => {
    expect(render('restored', props())).not.toContain('INCOMING CALL');
  });

  test('Restored shows the last two lines as subtitles, without markdown marks', () => {
    const html = render('restored', props());
    expect(html).toContain('Pane four stopped on an approval.');
    expect(html).not.toContain('**');
  });
});

describe('link, errors and the transcript', () => {
  const NEW_FRAMES = ['restored'] as const;

  test('every new frame says whether the gateway is linked', () => {
    for (const id of NEW_FRAMES) {
      expect(render(id, props())).toContain('data-linked="true"');
      expect(render(id, props({ session: session({ connected: false }) }))).toContain('no link');
    }
  });

  test('every new frame shows the session error in words, not only as static', () => {
    const failed = props({ session: session({ error: 'The session settings would not load, so I could not connect.' }) });
    for (const id of NEW_FRAMES) expect(render(id, failed).toLowerCase()).toContain('would not load');
  });

  test("every new frame shows the gateway's chip as a sentence", () => {
    const lost = props({ session: session({ notice: { id: 7, kind: 'radio', tone: 'lost', text: 'Request lost. Say it again.' } }) });
    for (const id of NEW_FRAMES) expect(render(id, lost).toLowerCase()).toContain('request lost');
    const both = props({ session: session({ error: 'The brain would not start.', notice: { id: 7, kind: 'radio', tone: 'lost', text: 'Request lost. Say it again.' } }) });
    for (const id of NEW_FRAMES) expect(render(id, both).toLowerCase()).toContain('would not start');
  });

  test("every new frame shows the brain's tool activity; a chip outranks it", () => {
    const searching = props({ session: session({ toolActivity: { activity: 'searching', word: 'searching', tone: 'running' } }) });
    for (const id of NEW_FRAMES) expect(render(id, searching).toLowerCase()).toContain('searching…');
    const failed = props({ session: session({ toolActivity: { activity: 'home', word: 'home', tone: 'error' } }) });
    for (const id of NEW_FRAMES) expect(render(id, failed).toLowerCase()).toContain('home: it failed');
    const chip = props({ session: session({ notice: { id: 1, kind: 'radio', tone: 'ok', text: 'Roger.' }, toolActivity: { activity: 'home', word: 'home', tone: 'running' } }) });
    for (const id of NEW_FRAMES) expect(render(id, chip).toLowerCase()).not.toContain('home…');
  });

  test("the support portrait wears the tool's outcome as a tint", () => {
    const reading: PortraitReading = { set: face, name: 'Colonel', level: 0, active: true, state: 'thinking', tool: 'error' };
    expect(renderToStaticMarkup(<PortraitScreen reading={reading} role="support" tick={0} reducedMotion={false} />)).toContain('data-tool="error"');
    expect(renderToStaticMarkup(<PortraitScreen reading={{ ...reading, tool: null }} role="support" tick={0} reducedMotion={false} />)).not.toContain('data-tool');
  });

  test('the transcript drawer holds every line, not the last two', () => {
    const lines = Array.from({ length: 6 }, (_, i) => ({ speaker: i % 2 ? 'Colonel' : 'You', text: `line ${i}`, at: '14:3' + i }));
    const html = renderToStaticMarkup(<TranscriptDrawer lines={lines} liveCaption="" onCopy={noop} onClose={noop} />);
    for (let i = 0; i < 6; i += 1) expect(html).toContain(`line ${i}`);
    expect(html).toContain('copy with metadata');
  });
});

describe('Vigil memory', () => {
  test('every persona is a portrait card with its frequency', () => {
    const s = session();
    const html = renderToStaticMarkup(<MemoryPicker characters={s.characters} current="relay" faceOf={() => face} onCursor={noop} onSelect={noop} onClose={noop} />);
    expect(html.match(/class="memoryRow memoryCard/g)?.length).toBe(2);
    expect(html).toContain('src="base.png"');
    expect(html).toContain('141.12');
    expect(html).toMatch(/memoryCard selected/);
  });
});

describe('Vigil Operations dressing room', () => {
  const runtime = { gatewayUrl: 'ws://127.0.0.1:8780', agent: 'operator', workspace: '', loadout: 'default', persona: 'vulpi-operator', model: '', debugTraces: false, bargeInMinimumLevel: 0.18 };
  const panel = (tab: (typeof OPERATIONS_TABS)[number]) => renderToStaticMarkup(<OperationsPanel
    session={session()} runtime={runtime} chrome={vigilVoiceChrome({ session: 'listening' })} plugins={blocked} mirror={<span className="m" />}
    frameChoice="restored" activeFrame="restored" onChooseFrame={noop} pinnedMood="" shownMood="wry" onPinMood={noop}
    initialTab={tab} onCopyTranscript={noop} onCopyDiagnostics={noop} onClose={noop}
  />);

  test('four tabs with a mirror on top; Look is the default', () => {
    const html = panel('look');
    for (const label of ['Look', 'Voice', 'Session', 'Diagnostics']) expect(html).toContain(`role="tab" aria-label="${label}"`);
    expect(html.match(/role="tab"/g)).toHaveLength(4);
    expect(html).toContain('class="opsMirror"');
    expect(html).toContain('Restored</b>');
    expect(html).toContain('Eros on every screen.');
  });

  test('every control of the old flat panel and the classic status strip is still reachable', () => {
    const html = panel('look');
    for (const control of ['auto mic on', 'push to talk', 'send speech', 'interrupt', 'test call', 'new session', 'copy transcript verbatim', 'copy JSON', 'clear']) {
      expect(html).toContain(control);
    }
    for (const frame of VIGIL_FRAMES) expect(html).toContain(`<b>${frame.label}</b>`);
    expect(html).not.toContain('follow vulpine');
  });

  test('the Voice tab picks the input device and channel, with a live level', () => {
    const html = panel('voice');
    expect(html).toContain('id="vigil-mic-device"');
    expect(html).toContain('USB Mixer XS</option>');
    expect(html).toContain('id="vigil-mic-channel"');
    expect(html).toMatch(/id="vigil-mic-raw"[^>]*checked/);
    expect(html).toContain('aria-valuenow="20"');
  });

  test('the Session tab lists each plugin at panel density with its caption', () => {
    const html = panel('session');
    for (const id of VOICE_PLUGIN_IDS) expect(html).toContain(`data-plugin-card="${id}"`);
    expect(html).toContain('Needs attention');
    expect(html).toContain(blocked.receipts.panel.caption);
  });
});

describe('the mouth follows the played audio', () => {
  test('a silent or idle face shows the base frame', () => {
    expect(faceFor(face, 0, true, 0, 0)).toEqual({ src: 'base.png', shape: 0 });
    expect(faceFor(face, 0.9, false, 0, 0)).toEqual({ src: 'base.png', shape: 0 });
  });

  test('the half and open mouths follow how open the mouth is', () => {
    expect(faceFor(face, 0.3, true, 0, 0)).toEqual({ src: 'm1.png', shape: 1 });
    expect(faceFor(face, 0.9, true, 0, 0)).toEqual({ src: 'm2.png', shape: 2 });
  });

  test('a mouth hovering at a threshold holds its frame instead of flickering', () => {
    let shape = faceFor(face, 0.3, true, 0, 0).shape;
    const seen = new Set<string>();
    for (let i = 0; i < 40; i += 1) {
      const out = faceFor(face, 0.45 + (i % 2 ? 0.02 : -0.02), true, 0, shape);
      shape = out.shape;
      seen.add(out.src);
    }
    expect([...seen]).toEqual(['m1.png']);
  });

  test('idle life blinks the face: the half lid on the way, the shut frame at the bottom', () => {
    const lidded = { ...face, eyes2: 'half.png' };
    expect(faceFor(lidded, 0.9, true, 0.3, 0).src).toBe('half.png');
    expect(faceFor(lidded, 0.9, true, 0.9, 0).src).toBe('blink.png');
    expect(faceFor(face, 0.9, true, 0.3, 0).src).toBe('m2.png');
    const reading: PortraitReading = { set: face, name: 'Colonel', level: 0, active: false, state: 'idle' };
    expect(renderToStaticMarkup(<PortraitScreen reading={reading} role="support" tick={235} reducedMotion={false} />)).not.toContain('blink.png');
    expect(renderToStaticMarkup(<PortraitScreen reading={reading} role="support" tick={235} reducedMotion={true} />)).not.toContain('transform');
  });

  test('a mouth frame is held at least MOUTH_MIN_HOLD_MS, like a vigil flap, not re-picked every render', () => {
    let hold: { shape: 0 | 1 | 2; since: number } = { shape: 0, since: 0 };
    const shown: string[] = [];
    for (let t = 0; t <= 1000; t += 33) {
      const out = faceAt(face, t % 66 === 0 ? 0.9 : 0.02, true, 0, hold, t);
      hold = out.hold;
      shown.push(out.src);
    }
    let changes = 0;
    for (let i = 1; i < shown.length; i += 1) if (shown[i] !== shown[i - 1]) changes += 1;
    expect(changes).toBeLessThanOrEqual(Math.ceil(1000 / MOUTH_MIN_HOLD_MS));
    expect(changes).toBeGreaterThan(2);
    expect(MOUTH_MIN_HOLD_MS).toBeGreaterThanOrEqual(90);
  });

  test('the idle motion moves the pixel art by whole pixels and never rotates it', () => {
    const style = portraitLifeStyle({ blink: 0, gaze: { x: 0.37, y: -0.61 }, breath: 0.8, sway: 0.9, moodWeight: 0, beat: null });
    const transform = String(style?.transform ?? '');
    expect(transform).not.toContain('rotate');
    for (const n of transform.match(/-?\d+(\.\d+)?px/g) ?? []) expect(Number.isInteger(parseFloat(n))).toBe(true);
  });

  test('the support portrait reads the mouth, not the raw level', () => {
    const reading: PortraitReading = { set: face, name: 'Colonel', level: 0.02, mouth: { open: 0.9, form: 0.3, viseme: 'ih' }, active: true, state: 'speaking' };
    const html = renderToStaticMarkup(<PortraitScreen reading={reading} role="support" tick={0} reducedMotion={false} />);
    expect(html).toContain('m2.png');
  });
});

describe("this week's wire on the Vigil", () => {
  const NEW_FRAMES = ['restored'] as const;
  const wireEvent = <T extends { type: string }>(event: T): { type: string } => event;
  const fresh = <T extends { type: string }>(event: T) => readWireNotices(reduceWireNotices(initialWireNotices, wireEvent(event), 0), 0, 'Vigil');
  const busy = fresh({ type: 'tool_receipt', tool: 'pi_home_act', ok: false, code: 'busy' });

  test('a busy door receipt reads busy on every frame, not "it failed", and does not tint red', () => {
    const s = session({ toolActivity: { activity: 'home', word: 'home', tone: 'error' }, wire: busy });
    for (const id of NEW_FRAMES) {
      const html = render(id, props({ session: s })).toLowerCase();
      expect(html).toContain('home: busy');
      expect(html).not.toContain('it failed');
    }
    expect(toolTint(s)).toBeNull();
    const timedOut = fresh({ type: 'tool_receipt', tool: 'pi_home_act', ok: false, code: 'timeout' });
    expect(noticeLine({ error: null, toolActivity: { activity: 'home', word: 'home', tone: 'error' }, wire: timedOut })).toBe('home: timed out');
    const failed = fresh({ type: 'tool_receipt', tool: 'pi_home_act', ok: false, code: 'runner_unavailable' });
    expect(noticeLine({ error: null, toolActivity: { activity: 'home', word: 'home', tone: 'error' }, wire: failed })).toBe('home: it failed');
    expect(toolTint({ toolActivity: { activity: 'home', word: 'home', tone: 'error' }, wire: failed })).toBe('error');
  });

  test('a cancelled read says so on every frame; a chip still outranks it', () => {
    const cancelled = fresh({ type: 'error', message: 'read_fetch_cancelled: stopped' });
    for (const id of NEW_FRAMES) expect(render(id, props({ session: session({ wire: cancelled }) })).toLowerCase()).toContain('read cancelled.');
    const superseded = fresh({ type: 'error', message: 'read_fetch_superseded: newer read' });
    expect(noticeLine({ error: null, wire: superseded })).toBe('Read replaced by a newer one.');
    expect(noticeLine({ error: null, notice: { text: 'Roger.' }, wire: cancelled })).toBe('Roger.');
  });

  test('the STT fault banner shows on the fault and is gone on recovery', () => {
    let state = reduceWireNotices(initialWireNotices, wireEvent({ type: 'stt_error', sttError: { reason: 'transport_closed', recoverable: true, session_id: 's1' } }), 0);
    const html = renderToStaticMarkup(<VigilSttFaultBanner wire={readWireNotices(state, 0, 'Vigil')} />);
    expect(html).toContain('class="vigilSttFault"');
    expect(html).toContain('Typed turns still work');
    state = reduceWireNotices(state, wireEvent({ type: 'stt_recovered', sttRecovered: { session_id: 's1' } }), 1);
    expect(renderToStaticMarkup(<VigilSttFaultBanner wire={readWireNotices(state, 1, 'Vigil')} />)).toBe('');
    const ends = reduceWireNotices(initialWireNotices, wireEvent({ type: 'stt_error', sttError: { reason: 'transport_read_failed', recoverable: false } }), 0);
    expect(renderToStaticMarkup(<VigilSttFaultBanner wire={readWireNotices(ends, 0, 'Vigil')} />)).toContain('Vigil reconnects for a new one.');
  });

  test('renders Fox is waking up during stt_loading across Vigil frames and clears on stt_ready or disconnect', () => {
    let state = reduceWireNotices(initialWireNotices, wireEvent({ type: 'stt_loading', sttLoading: { session_id: 's1' } }), 0);
    const waking = readWireNotices(state, 0, 'Vigil');
    expect(noticeLine({ error: null, wire: waking })).toBe(STT_WAKING_WORDS);
    expect(noticeLine({ error: 'link down', wire: waking })).toBe('');
    expect(noticeLine({ error: null, notice: { text: 'Roger.' }, wire: waking })).toBe('Roger.');
    expect(render('restored', props({ session: session({ wire: waking }) }))).toContain(STT_WAKING_WORDS.toUpperCase());
    expect(render('minimal', props({ systemNotice: '', session: session({ wire: waking }) }))).toContain(STT_WAKING_WORDS);
    expect(render('eros', props({ systemNotice: '', session: session({ wire: waking }) }))).toContain(STT_WAKING_WORDS);

    const otherReady = reduceWireNotices(state, wireEvent({ type: 'stt_ready', sttReady: { session_id: 's2' } }), 1);
    expect(noticeLine({ error: null, wire: readWireNotices(otherReady, 1, 'Vigil') })).toBe(STT_WAKING_WORDS);

    state = reduceWireNotices(state, wireEvent({ type: 'stt_ready', sttReady: { session_id: 's1' } }), 2);
    const ready = readWireNotices(state, 2, 'Vigil');
    expect(noticeLine({ error: null, wire: ready })).toBe('');
    expect(render('minimal', props({ systemNotice: '', session: session({ wire: ready }) }))).not.toContain(STT_WAKING_WORDS);

    const disconnected = reduceWireNotices(
      reduceWireNotices(initialWireNotices, wireEvent({ type: 'stt_loading', sttLoading: { session_id: 's1' } }), 3),
      wireEvent({ type: 'disconnected' }),
      4,
    );
    expect(noticeLine({ error: null, wire: readWireNotices(disconnected, 4, 'Vigil') })).toBe('');
  });
});

describe('Vigil on the typed fields', () => {
  const NEW_FRAMES = ['restored'] as const;
  const receipt = (code: string | null): VoiceClientEvent => ({ type: 'tool_receipt', requestId: 'r1', tool: 'pi_home_act', ok: false, ms: 3, code });
  const cancelTyped: Extract<VoiceClientEvent, { type: 'error' }> = { type: 'error', message: 'read_fetch_cancelled: the page fetch was cancelled', code: 'read_fetch_cancelled', requestId: 'r-read' };
  const progress = (extra: Partial<Extract<VoiceClientEvent, { type: 'reading_progress' }>> = {}): VoiceClientEvent => ({
    type: 'reading_progress', entryId: 'e1', state: 'reading', cursor: 1, segments: 9, wordsTotal: 900, wordsRemaining: 340,
    position: 'The page, part 2 of 9, about 340 words left.', ...extra,
  });
  const inactive: VoiceClientEvent = { type: 'reading_progress', requestId: 'r-stop', active: false, entryId: '', state: 'stopped', cursor: 0, segments: 0, wordsTotal: 0, wordsRemaining: 0, position: 'Nothing is being read.' };

  test("the door's word comes from ToolActivityState.code, with no door state kept beside it", () => {
    const activity = reduceToolActivity(initialToolActivity, receipt('busy'), 0);
    const wire = vigilWireReading(initialWireNotices, activity, 10);
    expect(wire.door).toEqual({ tool: 'home', outcome: 'busy', word: 'busy' });
    const toolActivity = readToolActivity(activity, 10);
    expect(noticeLine({ error: null, toolActivity, wire })).toBe('home: busy');
    expect(toolTint({ toolActivity, wire })).toBeNull();
    const failed = reduceToolActivity(initialToolActivity, receipt('runner_unavailable'), 0);
    expect(noticeLine({ error: null, toolActivity: readToolActivity(failed, 10), wire: vigilWireReading(initialWireNotices, failed, 10) })).toBe('home: it failed');
    const bare = reduceToolActivity(initialToolActivity, receipt(null), 0);
    expect(vigilWireReading(initialWireNotices, bare, 10).door).toBeNull();
  });

  test('a typed cancel is a wire notice by its code; an old frame by its message', () => {
    expect(isWireNoticeError(cancelTyped)).toBe(true);
    expect(isWireNoticeError({ message: 'the page fetch was cancelled', code: 'read_fetch_cancelled' })).toBe(true);
    expect(isWireNoticeError({ message: 'read_fetch_superseded: newer read' })).toBe(true);
    expect(isWireNoticeError({ message: 'session_required: start a session', code: 'session_required' })).toBe(false);
  });

  test('the position line shows on the read, and the inactive answer clears it', () => {
    let state = reduceWireNotices(initialWireNotices, progress(), 0);
    let html = renderToStaticMarkup(<VigilReadingPosition wire={vigilWireReading(state, initialToolActivity, 1)} />);
    expect(html).toContain('class="vigilReadingPosition"');
    expect(html).toContain('data-words-remaining="340"');
    expect(html).toContain('The page, part 2 of 9, about 340 words left.');
    state = reduceWireNotices(state, progress({ state: 'paused' }), 2);
    expect(renderToStaticMarkup(<VigilReadingPosition wire={vigilWireReading(state, initialToolActivity, 3)} />)).toContain('Paused. The page');
    state = reduceWireNotices(state, inactive, 4);
    expect(renderToStaticMarkup(<VigilReadingPosition wire={vigilWireReading(state, initialToolActivity, 5)} />)).toBe('');
  });

  test('a stop during the fetch: "Read cancelled." on every frame, never beside the position line', () => {
    let state = reduceWireNotices(initialWireNotices, progress(), 0);
    state = reduceWireNotices(state, cancelTyped, 1);
    state = reduceWireNotices(state, inactive, 2);
    const wire = vigilWireReading(state, initialToolActivity, 3);
    expect(wire.read).toBe('Read cancelled.');
    expect(renderToStaticMarkup(<VigilReadingPosition wire={wire} />)).toBe('');
    for (const id of NEW_FRAMES) {
      const html = render(id, props({ session: session({ wire }) }));
      expect(html.toLowerCase()).toContain('read cancelled.');
      expect(html).not.toContain('about 340 words left');
    }
  });
});
