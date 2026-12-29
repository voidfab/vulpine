import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { pluginReadingsFromCounts } from '@voidfab/vulpine-voice-client/presentation';
import { runVigilMicrophoneStart } from '../src/vigilCaptureStart';
import { VigilChromeDescribe } from '../src/VigilKitChrome';
import { MemoryPicker } from '../src/memory/MemoryPicker';
import { MicrophoneStartCoordinator } from '../src/microphoneStartCoordinator';
import { ModelDropdown } from '../src/ModelDropdown';
import { OperationsPanel, type OperationsTab } from '../src/operations/OperationsPanel';
import type { MicrophonePcmStreamer, StreamingAudioPlayer, VigilPhase } from '../src/services/gatewayClient';
import { NOTHING_TO_SEND, REDIAL, noLinkLine } from '../src/session/actionGate';
import type { VigilSession } from '../src/session/useVigilSession';
import { createVigilMicController } from '../src/session/vigilMicLifecycle';
import { createVigilSessionActions } from '../src/session/vigilSessionActions';
import { transcriptMetadataText } from '../src/transcriptText';
import { vigilVoiceChrome } from '../src/voiceChrome';
import { installDom, testDouble, testVigilSession, waitFor, type Dom } from './dom/harness';
import {
  applyStateAction,
  createTestMicFault,
  createVigilActionsContext,
  createVigilClientDouble,
  createVigilMicContext,
  installFakeVigilGateway,
  loadVigilMainForTest,
} from './dom/sessionHarness';

const src = path.join(import.meta.dir, '..', 'src');
const readCss = (file: string) => readFile(path.join(src, file), 'utf8');
const stylesCss = await readCss('styles.css');
const framesCss = await readCss('frames.css');

const MIC_DENIED = 'The request is not allowed by the user agent or the platform in the current context, possibly because the user denied permission.';
const NO_LINK = 'No link: connect first.';
const MIC_BLOCKED = 'Microphone blocked: allow it for this page, then try the microphone again.';
const face = { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png', eyes1: 'blink.png' };
const noop = () => {};
const runtime = { gatewayUrl: 'ws://127.0.0.1:9/voice', agent: 'operator', workspace: '', loadout: 'vigil', persona: '', model: '', debugTraces: false, bargeInMinimumLevel: 0.18 };

function session(overrides: Partial<VigilSession> = {}): VigilSession {
  return testVigilSession({
    phase: 'idle', gatewayMood: '', notice: null, toolActivity: { activity: null, word: null, tone: null }, transcript: [], assistantResponse: '',
    supportCharacter: 'operator', characters: [{ id: 'operator', displayName: 'Operator: Vulpine', speakerName: 'Operator', frequency: '140.85' }],
    inputLevel: 0, outputLevel: 0, error: null, connected: true, liveCaption: '', sttStatus: 'PTT idle',
    llmModel: 'codex', pendingModel: '', availableModels: ['codex', 'claude'], pttActive: false, showStatus: true,
    autoMicEnabled: true, sessionId: 's1', diagnostics: [], herdrFocusChallenge: null, herdrCommandChallenge: null,
    decideHerdrFocus: noop, decideHerdrCommand: noop, placeCall: async () => {}, startPushToTalk: async () => {}, stopTalking: noop,
    interrupt: noop, newCall: noop, testCall: noop, toggleStatus: noop, toggleAutoMic: noop, switchCharacter: noop,
    switchModel: noop, clearDiagnostics: noop,
    micChoice: { deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false }, micDevices: [], chooseMic: noop, refreshMicDevices: async () => {},
    micFault: '', actionNotice: null,
    linkRow: 'linked',
    ...overrides,
  });
}

const offlineDenied = () => session({ connected: false, phase: 'error', error: MIC_DENIED, sttStatus: MIC_DENIED, llmModel: '', availableModels: [], sessionId: '', micFault: MIC_BLOCKED, linkRow: 'dialing' });

function panel(vigil: VigilSession, tab: OperationsTab, chrome = vigilVoiceChrome({ session: /* SAFETY: test fixture narrows runtime value to asserted type */ vigil.phase as 'idle', error: vigil.error ? { message: vigil.error } : null })) {
  return renderToStaticMarkup(<OperationsPanel
    session={vigil} runtime={runtime} chrome={chrome} plugins={pluginReadingsFromCounts()} mirror={null}
    frameChoice="auto" activeFrame="restored" onChooseFrame={noop} pinnedMood="" shownMood="steady" onPinMood={noop}
    initialTab={tab} onCopyTranscript={noop} onCopyDiagnostics={noop} onClose={noop}
  />);
}

function pane(html: string, tab: OperationsTab): string {
  const start = html.indexOf(`id="ops-pane-${tab}"`);
  const next = html.indexOf('id="ops-pane-', start + 1);
  return html.slice(start, next === -1 ? undefined : next);
}

function declarations(selector: string, property: string): string[] {
  const found: string[] = [];
  for (const css of [stylesCss, framesCss]) {
    const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const rule of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selectors = rule[1]!.split(',').map((s) => s.trim());
      if (!selectors.includes(selector)) continue;
      for (const declaration of rule[2]!.split(';')) {
        const [name, ...value] = declaration.split(':');
        if (name?.trim() === property) found.push(value.join(':').trim());
      }
    }
  }
  return found;
}

describe('a long value wraps, and every value carries its whole text', () => {
  test('the describe grid titles every row, and the session error takes the whole row', () => {
    const html = renderToStaticMarkup(<VigilChromeDescribe chrome={vigilVoiceChrome({ session: 'error', error: { message: MIC_DENIED } })} />);
    expect(html.match(/<dd/g)?.length).toBe(10);
    expect(html.match(/<dd title="/g)?.length).toBe(10);
    expect(html).toMatch(/data-row-id="error" data-wide="true"><dt>error<\/dt><dd title="The request is not allowed[^"]*permission\.">/);
    expect(html).not.toMatch(/data-row-id="led" data-wide/);
  });

  test('Diagnostics → Runtime: the microphone error reads on Voice, not twice; a short value keeps its cell', () => {
    const diagnostics = pane(panel(offlineDenied(), 'diagnostics'), 'diagnostics');
    expect(diagnostics).not.toContain('<dt>Microphone</dt>');
    expect(pane(panel(offlineDenied(), 'voice'), 'voice')).toMatch(/data-line="mic-status">The request is not allowed/);
    expect(diagnostics).toMatch(/<div><dt>Link<\/dt><dd title="dialing">dialing<\/dd><\/div>/);
  });

  test('the grid wraps its values and gives a wide row the whole grid row (the last rules in the cascade)', () => {
    expect(declarations('.operationsGrid dd', 'white-space').at(-1)).toBe('normal');
    expect(declarations('.operationsGrid dd', 'overflow-wrap').at(-1)).toBe('anywhere');
    expect(declarations('.operationsGrid>[data-wide]', 'grid-column').at(-1)).toBe('1/-1');
  });
});

describe('Escape closes Memory, like Operations and the transcript drawer', () => {
  let dom: Dom;
  beforeAll(async () => { dom = await installDom(); });
  afterAll(async () => { await dom.uninstall(); });
  const escape = (target: EventTarget) => target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

  test('with no persona to focus (offline), Escape on the window closes it, once per press', async () => {
    let closed = 0;
    const page = await dom.render(<MemoryPicker characters={[]} current="operator" faceOf={() => face} onCursor={noop} onSelect={noop} onClose={() => { closed += 1; }} />);
    expect(page.host.querySelector('.memoryOverlay')).not.toBeNull();
    await waitFor(() => { escape(window); return closed > 0; }, 1000, 'Memory closing on Escape');
    const before = closed;
    escape(window);
    expect(closed).toBe(before + 1);
    page.unmount();
    escape(window);
    expect(closed).toBe(before + 1);
  });

  test('with a persona focused, one Escape closes it once (no second close from the list)', async () => {
    let closed = 0;
    const characters = [{ id: 'operator', displayName: 'Operator: Vulpine', speakerName: 'Operator', frequency: '140.85' }];
    const page = await dom.render(<MemoryPicker characters={characters} current="operator" faceOf={() => face} onCursor={noop} onSelect={noop} onClose={() => { closed += 1; }} />);
    const option = page.host.querySelector<HTMLButtonElement>('[role="option"]')!;
    option.focus();
    await waitFor(() => { escape(option); return closed > 0; }, 1000, 'Memory closing on Escape');
    const before = closed;
    escape(option);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(closed).toBe(before + 1);
    page.unmount();
  });
});

describe('PUSH TO TALK and SEND SPEECH are gated on a link and a microphone', () => {
  const talk = (html: string) => {
    const voice = pane(html, 'voice');
    const button = (label: string) => voice.match(new RegExp(`<button[^>]*>${label}</button>`))?.[0] ?? '';
    return { voice, ptt: button('push to talk'), send: button('send speech') };
  };

  test('with no link both are disabled, the reason beside them, and the microphone error stays on its own line', () => {
    const { voice, ptt, send } = talk(panel(offlineDenied(), 'voice'));
    for (const button of [ptt, send]) {
      expect(button).toContain('disabled=""');
      expect(button).toContain(`title="${NO_LINK}"`);
      expect(button).toContain('aria-describedby="ops-talk-blocked"');
    }
    expect(voice).toContain(`<p class="operationsHint" id="ops-talk-blocked" data-tone="blocked">${NO_LINK}</p>`);
    expect(voice).toContain(`<p class="operationsHint" data-line="mic-status">${MIC_DENIED}</p>`);
  });

  test('linked with the microphone blocked, the reason is the microphone\'s', () => {
    const { voice, ptt } = talk(panel(session({ connected: true, micFault: MIC_BLOCKED, sttStatus: MIC_DENIED }), 'voice'));
    expect(ptt).toContain('disabled=""');
    expect(ptt).toContain(`title="${MIC_BLOCKED}"`);
    expect(voice).toContain(`id="ops-talk-blocked" data-tone="blocked">${MIC_BLOCKED}</p>`);
  });

  test('linked with a microphone, both are live and no reason shows', () => {
    const { voice, ptt, send } = talk(panel(session({ connected: true, micFault: '' }), 'voice'));
    expect(ptt).not.toContain('disabled');
    expect(send).not.toContain('disabled');
    expect(voice).not.toContain('ops-talk-blocked');
  });

  test('the session gates push to talk and leaves the status alone when nothing was capturing', async () => {
    const answers: string[] = [];
    let startCalls = 0;
    let sttStatus = 'PTT idle';
    let micFault = '';
    const micFaultRef = { current: '' };
    const listeningActive = { current: false };
    const setSttStatus = applyStateAction(() => sttStatus, (v) => { sttStatus = v; });
    const ctx = createVigilActionsContext({
      connected: false,
      listeningActive,
      gatewayMic: { current: undefined },
      bridge: { current: undefined },
      answer: (text: string) => { answers.push(text); },
      startListening: async () => { startCalls += 1; },
      setSttStatus,
    });

    await createVigilSessionActions(ctx).startPushToTalk();
    expect(startCalls).toBe(0);
    expect(answers.at(-1)).toBe(NO_LINK);

    ctx.connected = true;
    createVigilSessionActions(ctx).stopTalking();
    expect(answers.at(-1)).toBe(NOTHING_TO_SEND);
    expect(sttStatus).toBe('PTT idle');

    const setMicFault = createTestMicFault(micFaultRef, (v) => { micFault = v; });
    const idlePhaseRef: { current: VigilPhase } = { current: 'idle' };
    const mic = createVigilMicController(
      createVigilMicContext({
        deps: { phaseRef: idlePhaseRef, bridge: { current: undefined } },
        listeningActive,
        micPermissionRef: { current: '' },
        setMicFault,
        setSttStatus,
        enumerateDevices: async () => [],
      }),
    );
    mic.settleListeningStart({ kind: 'failed', error: MIC_DENIED, name: 'NotAllowedError' }, true, 0);
    expect(micFault).toBe(MIC_BLOCKED);
    mic.settleListeningStart({ kind: 'started' }, true, 0);
    expect(micFault).toBe('');
    expect(sttStatus).toBe('Rust Voice Gateway mic streaming');
  });

  test('a failed start carries the browser\'s error name', async () => {
    const outcome = await runVigilMicrophoneStart({
      coordinator: new MicrophoneStartCoordinator(), startGeneration: 1, currentGeneration: () => 1,
      start: async () => { throw Object.assign(new Error(MIC_DENIED), { name: 'NotAllowedError' }); },
    });
    expect(outcome).toMatchObject({ kind: 'failed', error: MIC_DENIED, name: 'NotAllowedError' });
  });

});

describe('CALL, END, TEST CALL, INTERRUPT and NEW SESSION answer when there is no link', () => {
  function offlineActionHarness() {
    const answers: string[] = [];
    let callSent = 0;
    let interruptSent = 0;
    let newSessionSent = 0;
    let playerStopped = 0;
    let micStopped = 0;
    let startCalls = 0;
    const ctx = createVigilActionsContext({
      connected: false,
      sessionConfirmed: { current: false },
      bridge: {
        current: createVigilClientDouble({
          call: () => { callSent += 1; },
          interrupt: () => { interruptSent += 1; },
          newSession: () => { newSessionSent += 1; },
          sendUtterance: () => false,
        }),
      },
      player: { current: testDouble<StreamingAudioPlayer>({ stop: () => { playerStopped += 1; } }) },
      gatewayMic: { current: testDouble<MicrophonePcmStreamer>({ stop: () => { micStopped += 1; } }) },
      autoMicEnabledRef: { current: false },
      activeTurnId: { current: 'turn-1' },
      charactersRef: { current: [{ id: 'operator', displayName: 'Operator', speakerName: 'Operator' }] },
      answer: (text: string) => { answers.push(text); },
      startListening: async () => { startCalls += 1; },
    });
    return {
      ctx,
      actions: createVigilSessionActions(ctx),
      answers,
      counts: () => ({ callSent, interruptSent, newSessionSent, playerStopped, micStopped, startCalls }),
    };
  }

  test('CALL answers and neither sends the call nor opens the mic', async () => {
    const h = offlineActionHarness();
    await h.actions.placeCall();
    expect(h.answers).toEqual([noLinkLine('call')]);
    expect(h.counts()).toMatchObject({ callSent: 0, startCalls: 0 });
  });

  test('END and INTERRUPT stop playback and the mic here, and say the gateway never heard it', () => {
    const h = offlineActionHarness();
    h.actions.interrupt();
    expect(h.answers).toEqual([noLinkLine('interrupt')]);
    expect(h.counts()).toMatchObject({ interruptSent: 0, playerStopped: 1, micStopped: 1 });
  });

  test('NEW SESSION redials and says so; TEST CALL answers when the line did not go', () => {
    const h = offlineActionHarness();
    h.actions.newCall();
    expect(h.answers).toEqual([REDIAL]);
    expect(h.counts()).toMatchObject({ newSessionSent: 1, playerStopped: 1, micStopped: 1 });
    h.actions.testCall();
    expect(h.answers.at(-1)).toBe(noLinkLine('test call'));
    expect(h.answers.at(-1)).not.toBe('Gateway is not connected; test message was not sent.');
  });

  test('the page shows each offline action answer in its toast and opens Operations on Voice from Voice settings', async () => {
    const dom = await installDom('http://127.0.0.1:5173/?frame=restored');
    const gateway = installFakeVigilGateway();
    try {
      const { App } = await loadVigilMainForTest();
      const restored = await dom.render(<App />);
      await waitFor(
        () => [...restored.host.querySelectorAll('button')].some((b) => b.textContent?.trim().toLowerCase() === 'call'),
        1500,
        'Restored frame call button',
      );
      const callButton = [...restored.host.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim().toLowerCase() === 'call',
      )!;
      callButton.click();
      await waitFor(
        () => restored.host.querySelector<HTMLElement>('.vigilToast[role="status"]')?.textContent === noLinkLine('call'),
        1500,
        'offline call toast',
      );
      expect(restored.host.querySelector('.vigilToast[role="status"]')?.textContent).toBe(noLinkLine('call'));
      restored.unmount();

      const beforeMinimal = gateway.sockets.length;
      window.history.replaceState(null, '', '/?frame=minimal');
      const minimal = await dom.render(<App />);
      await waitFor(() => gateway.sockets.length > beforeMinimal, 1500, 'minimal socket');
      gateway.latest()!.openAndHandshake({ features: [], sessionId: 's-voice-1' });
      await waitFor(
        () => [...minimal.host.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Voice settings'),
        1500,
        'Voice settings button',
      );
      const voiceBtn = [...minimal.host.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === 'Voice settings',
      )!;
      voiceBtn.click();
      await waitFor(
        () => {
          const pane = minimal.host.querySelector<HTMLElement>('#ops-pane-voice');
          return pane !== null && !pane.hidden;
        },
        2000,
        'Operations Voice pane opened',
      );
      expect(minimal.host.querySelector<HTMLElement>('#ops-pane-voice')?.hidden).toBe(false);
      minimal.unmount();
    } finally {
      gateway.restore();
      await dom.uninstall();
    }
  });
});

describe('one word for the model, and a dead control reads as dead', () => {
  test('the model control with no model and no list reads "gateway default", disabled, and says why', () => {
    const html = renderToStaticMarkup(<ModelDropdown value="" models={[]} onChange={noop} />);
    expect(html).toContain('disabled=""');
    expect(html).toContain('<span>gateway default</span>');
    expect(html).toContain('title="gateway default: the gateway has not listed its models"');
    expect(html).not.toContain('unknown');
  });

  test('Session and Diagnostics agree on the word', () => {
    const vigil = offlineDenied();
    expect(pane(panel(vigil, 'session'), 'session')).toContain('<span>gateway default</span>');
    expect(pane(panel(vigil, 'diagnostics'), 'diagnostics')).toContain('<dt>Model</dt><dd title="gateway default">gateway default</dd>');
    expect(panel(vigil, 'session')).not.toContain('unknown');
  });

  test('the copied transcript\'s metadata reads the same word', () => {
    expect(transcriptMetadataText(offlineDenied())).toContain('model: gateway default');
    expect(transcriptMetadataText(session({ llmModel: 'codex' }))).toContain('model: codex');
  });

  test('a disabled control in Operations or the status bar: half opacity, a dashed border, no hover color', () => {
    expect(declarations('.operationsModal button:disabled', 'opacity').at(-1)).toBe('.5');
    expect(declarations('.operationsModal button:disabled', 'border-style').at(-1)).toBe('dashed');
    expect(declarations('.modelDropdownButton:disabled', 'border-style').at(-1)).toBe('dashed');
    expect(declarations('.operationsModal button:disabled:hover', 'color').at(-1)).toBe('inherit');
    expect(declarations('.operationsModal .modelDropdownButton:disabled:hover', 'color').at(-1)).toBe('#8cbe9a');
  });
});
