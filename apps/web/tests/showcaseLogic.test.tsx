import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { pluginReadingsFromCounts } from '@voidfab/vulpine-voice-client/presentation';

import { frameFor } from '../src/frame/registry';
import { VIGIL_FRAME_IDS, type VigilFrameId } from '../src/frame/types';
import { OPERATIONS_TABS, OperationsPanel } from '../src/operations/OperationsPanel';
import type { VigilSession } from '../src/session/useVigilSession';
import { ErrorBoundary } from '../src/ErrorBoundary';
import { SCRIPTED_REFUSAL, SHOWCASE_MIC_DEVICES, scriptedCall, scriptedError, showcaseStations, type ScriptedCall } from '../src/showcase/scripted';
import { installDom, testDouble, waitFor, type Dom } from './dom/harness';


const face = { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png', eyes1: 'blink.png' };
const noop = () => {};
const runtime = { gatewayUrl: 'ws://127.0.0.1:8780', agent: 'operator', workspace: '', loadout: 'vigil', persona: '', model: '', debugTraces: false, bargeInMinimumLevel: 0.18 };
const actions = { chooseMic: noop, toggleStatus: noop, toggleAutoMic: noop, switchCharacter: noop, switchModel: noop, openMemory: noop, openOperations: noop, openTranscript: noop, openVoice: noop };

function call(phase: ScriptedCall['phase'], over: Partial<ScriptedCall> = {}): ScriptedCall {
  return {
    phase, progress: 1, level: 0.5, history: [{ speaker: 'You', text: 'Keep going on the sweep.', at: '14:28' }],
    stations: showcaseStations([]), station: 0, tuning: false, mood: 'wry', tick: 0, plugins: pluginReadingsFromCounts(),
    supportFace: () => face, operatorFace: face,
    controls: { micChoice: { deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false }, showStatus: true, autoMicEnabled: true, llmModel: 'codex' },
    nowMs: 1_000, ...over,
  };
}
const render = (id: VigilFrameId, phase: ScriptedCall['phase']) => renderToStaticMarkup(<>{frameFor(id).render(scriptedCall(call(phase), actions).props)}</>);

describe('the showcase synthesizes stations when no persona faces are installed', () => {
  test('no faces: the committed roster (the Operator at 140.85) and samples, four stations to tune through', () => {
    const stations = showcaseStations([]);
    expect(stations).toHaveLength(4);
    expect(stations[0]).toMatchObject({ id: 'operator', speakerName: 'Operator', frequency: '140.85' });
    expect(new Set(stations.map((s) => s.id)).size).toBe(4);
    expect(new Set(stations.map((s) => s.frequency)).size).toBe(4);
    for (const sample of stations.slice(1)) expect(sample.displayName).toStartWith('Sample station');
  });

  test('installed faces lead, still padded to four so tune moves', () => {
    const stations = showcaseStations(['vulpi-operator']);
    expect(stations[0]!.id).toBe('vulpi-operator');
    expect(stations).toHaveLength(4);
  });

  test('tune moves the station: the frequency and the name change on every frame', () => {
    const first = scriptedCall(call('idle'), actions).props;
    const second = scriptedCall(call('idle', { station: 1 }), actions).props;
    expect(first.frequency).toBe('140.85');
    expect(second.frequency).not.toBe(first.frequency);
    expect(second.support.name).not.toBe(first.support.name);
    expect(second.session.supportCharacter).toBe(showcaseStations([])[1]!.id);
    expect(scriptedCall(call('idle', { tuning: true }), actions).props.support.state).toBe('tuning');
  });
});

describe('the error pin plays a scripted refusal, so every frame draws its error chrome', () => {
  const words = "My voice would not start, so I couldn't connect.";

  test('the refusal is one from the gateway\'s catalog, in the live session\'s own words', () => {
    expect(SCRIPTED_REFUSAL).toStartWith('tts_adapter_failed: ');
    expect(scriptedError('error')).toBe(words);
    for (const phase of ['idle', 'listening', 'armed', 'thinking', 'speaking'] as const) expect(scriptedError(phase)).toBeNull();
  });

  test('the session, the chrome and both portraits carry it, as the live page does', () => {
    const { session, chrome, props } = scriptedCall(call('error'), actions);
    expect(session.error).toBe(words);
    expect(chrome.error).toEqual({ message: words });
    expect(props.support.state).toBe('error');
    expect(props.operator.state).toBe('error');
    expect(scriptedCall(call('idle'), actions).session.error).toBeNull();
  });

  for (const id of VIGIL_FRAME_IDS) {
    test(`${id}: the error phase draws differently from idle and shows the refusal`, () => {
      const idle = render(id, 'idle');
      const error = render(id, 'error');
      expect(error).not.toBe(idle);
      expect(error).toContain(words.replace("'", '&#x27;'));
      if (id === 'eros' || id === 'minimal') {
        const escaped = words.replace("'", '&#x27;').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        expect(error).toMatch(new RegExp(`<p id="[^"]+" class="minimalError" role="alert">${escaped}</p>`));
        expect(error).toContain('Needs attention');
        expect(error).not.toContain('portraitScreen');
        expect(idle).not.toContain('class="minimalError"');
        expect(idle).not.toContain('Needs attention');
      } else expect(error).toContain('data-state="error"');
    });
  }
});

describe('in the showcase: the armed caption shows on every frame', () => {
  for (const id of VIGIL_FRAME_IDS) {
    test(`${id}: the words being heard are on screen while armed`, () => {
      const html = render(id, 'armed');
      expect(html.toLowerCase()).toContain('what&#x27;s holding up pane four?'.toLowerCase());
    });
  }
});

describe('the Operations panel opens over the showcase session', () => {
  const panel = (session: VigilSession, tab: (typeof OPERATIONS_TABS)[number]) => renderToStaticMarkup(<OperationsPanel
    session={session} runtime={runtime} chrome={scriptedCall(call('idle'), actions).chrome} plugins={pluginReadingsFromCounts()} mirror={null}
    frameChoice="auto" activeFrame="restored" onChooseFrame={noop} pinnedMood="" shownMood="wry" onPinMood={noop}
    initialTab={tab} onCopyTranscript={noop} onCopyDiagnostics={noop} onClose={noop}
  />);

  test('every tab draws (the Voice tab threw on vigil.micDevices before)', () => {
    const { session } = scriptedCall(call('idle'), actions);
    for (const tab of OPERATIONS_TABS) expect(panel(session, tab)).toContain(`id="ops-pane-${tab}"`);
  });

  test('the Voice tab lists the scripted inputs; the persona and the model come from the scripted call', () => {
    const { session } = scriptedCall(call('idle', { station: 1 }), actions);
    const html = panel(session, 'voice');
    for (const device of SHOWCASE_MIC_DEVICES) expect(html).toContain(device.label);
    expect(html).not.toContain('<dt>Frequency</dt>');
    expect(html).toContain(`<dt>Persona</dt><dd>${showcaseStations([])[1]!.displayName}</dd>`);
    expect(panel(session, 'session')).toContain('codex');
  });
});

describe('the error boundary keeps a thrown panel from blanking the page', () => {
  let dom: Dom;
  const errors: unknown[][] = [];
  const realError = console.error;
  beforeAll(async () => {
    dom = await installDom();
    console.error = (...args: unknown[]) => { errors.push(args); };
  });
  afterAll(async () => {
    console.error = realError;
    await dom.uninstall();
  });

  test('the old stub\'s crash shows as a fault in place; the rest of the page keeps drawing', async () => {
    const thin = testDouble<VigilSession>({ ...scriptedCall(call('idle'), actions).session, micDevices: undefined });
    let closed = 0;
    const page = await dom.render(<main>
      <p className="frames">the frames</p>
      <ErrorBoundary name="Operations" overlay onClose={() => { closed += 1; }}>
        <OperationsPanel session={thin} runtime={runtime} chrome={scriptedCall(call('idle'), actions).chrome} plugins={pluginReadingsFromCounts()} mirror={null}
          frameChoice="auto" activeFrame="restored" onChooseFrame={noop} pinnedMood="" shownMood="wry" onPinMood={noop}
          onCopyTranscript={noop} onCopyDiagnostics={noop} onClose={noop} />
      </ErrorBoundary>
    </main>);
    await waitFor(() => !!page.host.querySelector('[data-boundary="Operations"]'), 2000, 'the boundary\'s fault');
    const fault = page.host.querySelector('[data-boundary="Operations"]')!;
    expect(fault.getAttribute('role')).toBe('alert');
    expect(fault.textContent).toContain('Operations failed to draw');
    expect(fault.textContent).toContain('micDevices');
    expect(page.host.querySelector('.frames')?.textContent).toBe('the frames');
    expect(page.host.querySelector('.operationsOverlay')).toBeNull();
    (/* SAFETY: test double models host platform interface */ fault.querySelector('button') as HTMLButtonElement).click();
    await waitFor(() => closed === 1, 2000, 'the close button');
    expect(errors.length).toBeGreaterThan(0);
    page.unmount();
  });

  test('the same panel over the showcase session draws, and the boundary stays out of the way', async () => {
    const page = await dom.render(<ErrorBoundary name="Operations" overlay onClose={noop}>
      <OperationsPanel session={scriptedCall(call('idle'), actions).session} runtime={runtime} chrome={scriptedCall(call('idle'), actions).chrome} plugins={pluginReadingsFromCounts()} mirror={null}
        frameChoice="auto" activeFrame="restored" onChooseFrame={noop} pinnedMood="" shownMood="wry" onPinMood={noop}
        onCopyTranscript={noop} onCopyDiagnostics={noop} onClose={noop} />
    </ErrorBoundary>);
    await waitFor(() => !!page.host.querySelector('.operationsOverlay'), 2000, 'the operations overlay');
    expect(page.host.querySelector('[data-boundary]')).toBeNull();
    expect(page.host.querySelectorAll('#vigil-mic-device option').length).toBe(1 + SHOWCASE_MIC_DEVICES.length);
    page.unmount();
  });
});
