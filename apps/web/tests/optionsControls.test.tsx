import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { useEffect, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { basePaletteForMood, pluginReadingsFromCounts } from '@voidfab/vulpine-voice-client/presentation';
import type { AvatarForwardedEvent } from '@voidfab/vulpine-voice-client';
import { ErrorBoundary } from '../src/ErrorBoundary';
import { frameFor } from '../src/frame/registry';
import { observingLine, SoftKey } from '../src/frame/parts';
import type { VigilFrameProps, PortraitReading } from '../src/frame/types';
import { HerdrCommandConfirmationDialog } from '../src/HerdrCommandConfirmationDialog';
import { HerdrFocusConfirmationDialog } from '../src/HerdrFocusConfirmationDialog';
import { MemoryPicker } from '../src/memory/MemoryPicker';
import { MicrophoneStartCoordinator } from '../src/microphoneStartCoordinator';
import { OperationsPanel, type OperationsTab } from '../src/operations/OperationsPanel';
import { knobFill, LookOptions } from '../src/operations/sections/LookOptions';
import { SessionOptions } from '../src/operations/sections/SessionOptions';
import { useVigilOptions, type VigilOptions } from '../src/operations/vigilOptions';
import { RenderPanel } from '../src/render/RenderPanel';
import type { MicrophonePcmStreamer, VigilPhase } from '../src/services/gatewayClient';
import { MIC_BLOCKED, MIC_GONE, MIC_MISSING, MIC_READY, MIC_RETRY, micRetryable, NO_MIC_API } from '../src/session/actionGate';
import {
  answersAvatarSend, AVATAR_ANSWER_MS, avatarForwardedStatus, avatarQuietStatus, avatarRefusedStatus, avatarRoutedStatus,
  avatarSendName, avatarSentStatus, avatarUnofferedStatus, avatarUnsentStatus, isAvatarAnswerError,
  type AvatarSendStatus,
} from '../src/session/avatarSend';
import { createAvatarSendController, type AvatarSendController } from '../src/session/gatewaySignals';
import { observeApplyLine } from '../src/session/observeSession';
import type { VigilSession } from '../src/session/useVigilSession';
import { createVigilMicController, useDisposableController } from '../src/session/vigilMicLifecycle';
import { createVigilSessionActions } from '../src/session/vigilSessionActions';
import { dispatchVigilBridgeEvent } from '../src/session/vigilSessionEvents';
import { CLIP_ROUTE_KEY, persistClipRoute, SETTING_KEYS, storedClipRoute, type SettingsStorage } from '../src/settings';
import { MORE_KEY, rememberMore, ShowcaseBar, storedMore } from '../src/showcase/bar';
import { scriptedCall } from '../src/showcase/scripted';
import { StageGrid } from '../src/showcase/StageGrid';
import { TranscriptDrawer } from '../src/TranscriptDrawer';
import { vigilVoiceChrome } from '../src/voiceChrome';
import { installDom, testDouble, testVigilOptions, testVigilSession, waitFor, type Dom } from './dom/harness';
import {
  applyStateAction,
  createTestMicFault,
  createVigilActionsContext,
  createVigilBridgeEventContext,
  createVigilClientDouble,
  createVigilMicContext,
  installFakeVigilGateway,
  loadVigilMainForTest,
  loadVigilSessionHookForTest,
  type VigilMicContextOverrides,
} from './dom/sessionHarness';

type JsonValue = string | number | boolean | null | undefined | readonly JsonValue[] | { [key: string]: JsonValue };
type JsonRecord = Record<string, JsonValue>;

const src = path.join(import.meta.dir, '..', 'src');
const readCss = (file: string) => readFile(path.join(src, file), 'utf8');
const framesCss = await readCss('frames.css');

const ORIGIN = 'http://127.0.0.1:5173';
const face = { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png', eyes1: 'blink.png' };
const noop = () => {};
const runtime = { gatewayUrl: 'ws://127.0.0.1:9/voice', agent: 'operator', workspace: '', loadout: 'vigil', persona: '', model: '', debugTraces: false, bargeInMinimumLevel: 0.18 };

function session(overrides: Partial<VigilSession> = {}): VigilSession {
  return testVigilSession({
    phase: 'idle', gatewayMood: '', notice: null, toolActivity: { activity: null, word: null, tone: null }, transcript: [], assistantResponse: '',
    supportCharacter: 'operator', characters: [{ id: 'operator', displayName: 'Operator: Vulpine', speakerName: 'Operator', frequency: '140.85' }],
    inputLevel: 0, outputLevel: 0, error: null, connected: true, liveCaption: '', sttStatus: 'PTT idle',
    llmModel: 'codex', pendingModel: '', availableModels: ['codex'], pttActive: false, showStatus: true,
    autoMicEnabled: true, sessionId: 's1', diagnostics: [], herdrFocusChallenge: null, herdrCommandChallenge: null,
    decideHerdrFocus: noop, decideHerdrCommand: noop, placeCall: async () => {}, startPushToTalk: async () => {}, stopTalking: noop,
    interrupt: noop, newCall: noop, testCall: noop, toggleStatus: noop, toggleAutoMic: noop, switchCharacter: noop,
    switchModel: noop, clearDiagnostics: noop,
    micChoice: { deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false }, micDevices: [], chooseMic: noop, refreshMicDevices: async () => {},
    micFault: '', actionNotice: null, linkRow: 'linked', observing: null, observeSwitch: null,
    retryMicrophone: async () => {}, sendAvatar: () => true, avatarSend: null, applyObserveSwitch: () => true,
    replyNotice: { on: false, state: 'off' }, setReplyNotice: async () => {},
    ...overrides,
  });
}

function panel(vigil: VigilSession, tab: OperationsTab) {
  const chrome = vigilVoiceChrome({ session: 'idle', error: vigil.error ? { message: vigil.error } : null });
  return <OperationsPanel
    session={vigil} runtime={runtime} chrome={chrome} plugins={pluginReadingsFromCounts()} mirror={null}
    frameChoice="auto" activeFrame="restored" onChooseFrame={noop} pinnedMood="" shownMood="steady" onPinMood={noop}
    initialTab={tab} onCopyTranscript={noop} onCopyDiagnostics={noop} onClose={noop}
  />;
}

function frameProps(vigil: VigilSession, overrides: Partial<VigilFrameProps> = {}): VigilFrameProps {
  const chrome = vigilVoiceChrome({ session: 'idle', error: vigil.error ? { message: vigil.error } : null });
  const support: PortraitReading = { set: face, name: 'Operator', level: 0, active: false, state: vigil.error ? 'error' : 'idle' };
  const operator: PortraitReading = { set: face, name: 'You', level: 0, active: false, state: vigil.error ? 'error' : 'idle' };
  return {
    session: vigil, chrome, support, operator, frequency: '140.85', dialogLines: [], systemNotice: vigil.sttStatus,
    plugins: pluginReadingsFromCounts(), mood: { name: 'steady', palette: basePaletteForMood('steady') }, tick: 0, reducedMotion: true,
    openMemory: noop, openOperations: noop, copyTranscript: noop, openTranscript: noop,
    ...overrides,
  };
}

function words(markup: string): string {
  return markup.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
}

function memoryStorage(seed: Record<string, string> = {}): SettingsStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(seed));
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value); } };
}

describe('864: "try the microphone again" beside the blocked reason', () => {
  test('the button shows only while a start\'s fault holds (a denial, a missing or gone input), never for the page\'s own', () => {
    expect([MIC_BLOCKED, MIC_MISSING, MIC_GONE].map(micRetryable)).toEqual([true, true, true]);
    expect(micRetryable('')).toBe(false);
    expect(micRetryable(NO_MIC_API)).toBe(false);
    for (const fault of [MIC_BLOCKED, MIC_MISSING, MIC_GONE]) {
      expect(words(renderToStaticMarkup(panel(session({ micFault: fault }), 'voice')))).toContain(MIC_RETRY);
    }
    for (const fault of ['', NO_MIC_API]) {
      expect(words(renderToStaticMarkup(panel(session({ micFault: fault }), 'voice')))).not.toContain(MIC_RETRY);
    }
    const offline = words(renderToStaticMarkup(panel(session({ connected: false, micFault: MIC_BLOCKED }), 'voice')));
    expect(offline).toContain('No link: connect first.');
    expect(offline).toContain(MIC_RETRY);
  });

  test('the blocked words point at the button, not at a reload', () => {
    expect(MIC_BLOCKED).toBe('Microphone blocked: allow it for this page, then try the microphone again.');
    expect(MIC_BLOCKED).not.toContain('reload');
    expect(MIC_RETRY).toBe('try the microphone again');
  });

  test('the session runs the capture start once: listening with a link and auto mic, else opened and closed again', async () => {
    const answers: string[] = [];
    let micStops = 0;
    let micFault = MIC_BLOCKED;
    let sttStatus = '';
    let listening = false;
    let micCaptureError: string | null = 'old capture failure';
    const micFaultRef = { current: MIC_BLOCKED };
    const listeningActive = { current: false };
    const connectedRef = { current: false };
    const autoMicEnabledRef = { current: true };
    const idlePhaseRef: { current: VigilPhase } = { current: 'idle' };
    const makeCtx = (overrides: VigilMicContextOverrides = {}) =>
      createVigilMicContext({
        deps: {
          bridge: { current: undefined },
          player: { current: undefined },
          phaseRef: idlePhaseRef,
          connectedRef,
          answer: (t: string) => { answers.push(t); },
        },
        autoMicEnabledRef,
        listeningActive,
        gatewayMic: { current: testDouble<MicrophonePcmStreamer>({ stop: () => { micStops += 1; } }) },
        micStartFaultRef: { current: MIC_BLOCKED },
        micFaultRef,
        micPermissionRef: { current: '' },
        setMicCaptureError: applyStateAction(() => micCaptureError, (v) => { micCaptureError = v; }),
        setSttStatus: applyStateAction(() => sttStatus, (v) => { sttStatus = v; }),
        setListening: (live: boolean) => { listening = live; listeningActive.current = live; },
        setMicFault: createTestMicFault(micFaultRef, (v) => { micFault = v; }),
        startCapture: async () => true,
        enumerateDevices: async () => [],
        ...overrides,
      });

    let captureAttempts = 0;
    await createVigilMicController(makeCtx({ micApiFault: NO_MIC_API, startCapture: async () => { captureAttempts += 1; return true; } })).retryMicrophone();
    expect(answers.at(-1)).toBe(NO_MIC_API);
    expect(captureAttempts).toBe(0);

    await createVigilMicController(makeCtx()).retryMicrophone();
    expect(micStops).toBe(1);
    expect(micFault).toBe('');
    expect(micCaptureError).toBeNull();
    expect(sttStatus).toBe(MIC_READY);
    expect(listening).toBe(false);
    expect(MIC_READY).toBe('Microphone allowed: push to talk can record.');

    connectedRef.current = true;
    await createVigilMicController(makeCtx()).retryMicrophone();
    expect(listening).toBe(true);
    expect(sttStatus).toBe('Rust Voice Gateway mic streaming');

    listening = false;
    listeningActive.current = false;
    const captureModes: boolean[] = [];
    let releaseFirstStart!: () => void;
    const sharedCoordinator = new MicrophoneStartCoordinator();
    const sharedCtx = makeCtx({
      microphoneStarts: { current: sharedCoordinator },
      startCapture: async (manualMode: boolean) => {
        captureModes.push(manualMode);
        if (captureModes.length === 1) {
          await new Promise<void>((resolve) => { releaseFirstStart = resolve; });
        }
        return true;
      },
    });
    const sharedMic = createVigilMicController(sharedCtx);
    const firstListening = sharedMic.startListening(true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(sharedCoordinator.inFlight).toBe(true);
    await sharedMic.retryMicrophone();
    expect(captureModes).toEqual([true]);
    releaseFirstStart();
    await firstListening;

    listening = false;
    listeningActive.current = false;
    connectedRef.current = false;
    await sharedMic.retryMicrophone();
    expect(captureModes).toEqual([true, false]);
  });

  describe('happy-dom', () => {
    let dom: Dom;
    beforeAll(async () => { dom = await installDom(); });
    afterAll(async () => { await dom.uninstall(); });

    test('a press calls the session\'s retry', async () => {
      let retried = 0;
      const page = await dom.render(panel(session({ micFault: MIC_BLOCKED, retryMicrophone: async () => { retried += 1; } }), 'voice'));
      const button = [...page.host.querySelectorAll('button')].find((b) => b.textContent === MIC_RETRY)!;
      expect(button.getAttribute('title')).toBe(MIC_BLOCKED);
      button.click();
      expect(retried).toBe(1);
      page.unmount();
    });
  });
});

describe('866: the armed echo on a linked CALL, END and INTERRUPT', () => {
  let dom: Dom;
  beforeAll(async () => { dom = await installDom(); });
  afterAll(async () => { await dom.uninstall(); });

  const press = (host: HTMLElement, label: string) => {
    const button = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim().toLowerCase() === label)!;
    button.click();
    return button;
  };

  test('every frame\'s CALL and END echo ~300 ms when linked, and never without a link', async () => {
    for (const frame of ['restored'] as const) {
      let calls = 0;
      const linked = await dom.render(<>{frameFor(frame).render(frameProps(session({ connected: true, placeCall: () => { calls += 1; } })))}</>);
      const call = press(linked.host, 'call');
      await waitFor(() => call.hasAttribute('data-armed'), 500, `${frame}: the call echo`);
      expect(calls).toBe(1);
      const end = press(linked.host, 'end');
      await waitFor(() => end.hasAttribute('data-armed'), 500, `${frame}: the end echo`);
      await waitFor(() => !call.hasAttribute('data-armed') && !end.hasAttribute('data-armed'), 1000, `${frame}: the echo to end`);
      linked.unmount();
      const offline = await dom.render(<>{frameFor(frame).render(frameProps(session({ connected: false })))}</>);
      const silent = press(offline.host, 'call');
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(silent.hasAttribute('data-armed')).toBe(false);
      offline.unmount();
    }
  });

  test('Operations\' INTERRUPT echoes when linked', async () => {
    let interrupted = 0;
    const ops = await dom.render(panel(session({ connected: true, interrupt: () => { interrupted += 1; } }), 'voice'));
    const opsInterrupt = press(ops.host, 'interrupt');
    await waitFor(() => opsInterrupt.hasAttribute('data-armed'), 500, 'Operations\' interrupt echo');
    expect(interrupted).toBe(1);
    ops.unmount();
  });

  test('the other soft keys never echo (only a press that went to the gateway does)', async () => {
    const page = await dom.render(<SoftKey label="ops" onClick={noop} />);
    const key = press(page.host, 'ops');
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(key.hasAttribute('data-armed')).toBe(false);
    page.unmount();
  });

  test('the echo is a ring and a glow, a still ring under reduced motion', () => {
    expect(framesCss).toContain('.softKey[data-armed],button[data-armed]{animation:keyArmed .3s ease-out}');
    expect(framesCss).toContain('@media (prefers-reduced-motion:reduce){.softKey[data-armed],button[data-armed]{animation:none;box-shadow:inset 0 0 0 2px currentColor}}');
  });
});

describe('892: the clip buttons through the gateway', () => {
  const clipOptions = (clipRoute: boolean, setClipRoute: (on: boolean) => void = noop): VigilOptions => {
    const base = testVigilOptions();
    return testVigilOptions({
      settings: { ...base.settings, portrait: { ...base.settings.portrait, kind: 'clip', folder: '/clips' }, roamAfterMs: 45_000, effect: { kind: 'none', cell: 10, tint: 0, scanlines: 0.35 }, observe: { on: false, sessionId: '' } },
      portraitStatus: 'clip rig vulpi v4', rigNames: ['idle', 'roam'], clipRoute, setClipRoute,
    });
  };

  test('the words of each answer', () => {
    expect(avatarSendName({ type: 'play_animation', animation: 'roam' })).toBe('roam');
    expect(avatarSendName({ type: 'clear' })).toBe('clear');
    expect(avatarSentStatus('roam')).toEqual({ name: 'roam', tone: 'waiting', line: 'sent roam through the gateway; waiting for its answer' });
    expect(avatarUnsentStatus('roam').line).toBe('No link: connect first. roam not sent.');
    expect(avatarUnofferedStatus('roam')).toEqual({ name: 'roam', tone: 'refused', line: 'roam not sent: this gateway does not offer avatar actions' });
    expect(avatarRoutedStatus('roam')).toEqual({ name: 'roam', tone: 'routed', line: 'routed: the gateway sent roam back; drawn here' });
    expect(avatarRefusedStatus('roam', 'avatar_action_refused', 'avatar_action_refused: rate_limited')).toEqual({ name: 'roam', tone: 'refused', line: 'refused: rate_limited' });
    expect(avatarRefusedStatus('roam', 'avatar_session_busy', 'avatar_session_busy: that session\'s avatar queue is full').line).toBe('refused: avatar_session_busy');
    expect(avatarQuietStatus('roam').line).toBe(`sent roam; no answer in ${AVATAR_ANSWER_MS / 1000} s`);
    const forwarded = (outcome: AvatarForwardedEvent['outcome']): AvatarForwardedEvent => ({ type: 'avatar_forwarded', sessionId: 's2', outcome, actionId: 'a1', receipt: null, reason: null });
    expect(avatarForwardedStatus('roam', forwarded('queued'))).toEqual({ name: 'roam', tone: 'quiet', line: 'queued: s2 did not take it in time' });
    expect(avatarForwardedStatus('roam', forwarded('refused')).tone).toBe('refused');
    expect(isAvatarAnswerError('avatar_action_refused')).toBe(true);
    expect(isAvatarAnswerError('avatar_session_ui')).toBe(true);
    expect(isAvatarAnswerError('observe_unavailable')).toBe(false);
    expect(isAvatarAnswerError(undefined)).toBe(false);
    expect(answersAvatarSend('roam', { type: 'play_animation', animation: 'roam', source: 'requested_emotion' })).toBe(true);
    expect(answersAvatarSend('roam', { type: 'play_animation', animation: 'idle' })).toBe(false);
    expect(answersAvatarSend(null, { type: 'clear' })).toBe(false);
  });

  test('remembered per browser under its own versioned key, off by default', () => {
    const storage = memoryStorage();
    expect(storedClipRoute(storage)).toBe(false);
    persistClipRoute(storage, true);
    expect(storage.data.get(CLIP_ROUTE_KEY)).toBe('{"gateway":true}');
    expect(CLIP_ROUTE_KEY).toBe('vigil.clipRoute.v1');
    expect(storedClipRoute(storage)).toBe(true);
    expect(storedClipRoute(memoryStorage({ [CLIP_ROUTE_KEY]: '{not json' }))).toBe(false);
    expect(storedClipRoute(null)).toBe(false);
    expect(Object.values(SETTING_KEYS)).not.toContain(CLIP_ROUTE_KEY);
  });

  test('the session sends to its own session, settles on the routed action, a refusal or the wait, and keeps a refusal off the session\'s error', async () => {
    let status: AvatarSendStatus | null = null;
    let sessionError: string | null = null;
    const sentTargets: Array<string | null> = [];
    let offersAvatar = true;
    let sendAccepted = true;
    const controller = createAvatarSendController((next) => { status = next; });
    try {
      const bridge = createVigilClientDouble({
        offersControl: (type: string) => type === 'avatar_action' && offersAvatar,
        sendAvatarAction: (_action: unknown, target: string | null) => {
          sentTargets.push(target);
          return sendAccepted;
        },
      });
      const actionsCtx = createVigilActionsContext({
        connected: true,
        sessionId: 'sess-own',
        bridge: { current: bridge },
        avatarSendController: { current: controller },
      });
      const sessionActions = createVigilSessionActions(actionsCtx);
      const action = { type: 'play_animation' as const, animation: 'roam' };

      expect(sessionActions.sendAvatar(action)).toBe(true);
      expect(sentTargets).toEqual(['sess-own']);
      expect(status?.tone).toBe('waiting');
      const eventCtx = createVigilBridgeEventContext({
        client: bridge,
        player: { current: undefined },
        gatewayMic: { current: undefined },
        avatarSendController: { current: controller },
        avatarNames: { current: ['roam'] },
        supportCharacterRef: { current: 'Operator' },
        fallbackCharacter: 'Operator',
        workspaceOverride: '',
        setError: applyStateAction(() => sessionError, (v) => { sessionError = v; }),
        autoMicEnabledRef: { current: false },
        sessionConfirmed: { current: true },
      });
      await dispatchVigilBridgeEvent({ type: 'avatar_action', action }, eventCtx);
      expect(status?.tone).toBe('routed');

      expect(sessionActions.sendAvatar(action)).toBe(true);
      await dispatchVigilBridgeEvent({ type: 'error', code: 'avatar_action_refused', message: 'avatar_action_refused: rate_limited' }, eventCtx);
      expect(status).toEqual(avatarRefusedStatus('roam', 'avatar_action_refused', 'avatar_action_refused: rate_limited'));
      expect(sessionError).toBeNull();

      sendAccepted = false;
      offersAvatar = false;
      expect(sessionActions.sendAvatar(action)).toBe(false);
      expect(status).toEqual(avatarUnofferedStatus('roam'));
      actionsCtx.connected = false;
      expect(sessionActions.sendAvatar(action)).toBe(false);
      expect(status).toEqual(avatarUnsentStatus('roam'));
    } finally {
      controller.dispose();
    }

    const dom = await installDom();
    try {
      const seenStatuses: Array<AvatarSendStatus | null> = [];
      let mountedController: AvatarSendController | null = null;
      let timerScheduled = 0;
      let timerCleared = 0;
      function Probe() {
        const ref = useDisposableController<AvatarSendController>(() =>
          createAvatarSendController(
            (next) => { seenStatuses.push(next); },
            {
              schedule: (_fn, _ms) => {
                timerScheduled += 1;
                return () => { timerCleared += 1; };
              },
            },
          ),
        );
        useEffect(() => { mountedController = ref.current; });
        return null;
      }
      const rendered = await dom.render(<Probe />);
      await waitFor(() => mountedController !== null, 1000, 'avatar controller mounted');
      mountedController!.begin('roam');
      expect(timerScheduled).toBe(1);
      expect(seenStatuses.at(-1)?.tone).toBe('waiting');
      rendered.unmount();
      expect(timerCleared).toBe(1);
    } finally {
      await dom.uninstall();
    }
  });

  describe('happy-dom', () => {
    let dom: Dom;
    beforeAll(async () => { dom = await installDom(); });
    afterAll(async () => { await dom.uninstall(); });

    test('off: a press acts on this page; on: it goes through the gateway and the answer shows under the buttons', async () => {
      const requested: unknown[] = [];
      const sent: unknown[] = [];
      const routes: boolean[] = [];
      const vigil = session({ requestAvatar: (action: JsonRecord) => { requested.push(action); }, sendAvatar: (action: JsonRecord) => { sent.push(action); return true; } });
      const off = await dom.render(<LookOptions options={clipOptions(false, (on) => routes.push(on))} vigil={vigil} />);
      const toggle = off.host.querySelector<HTMLInputElement>('#vigil-clip-gateway')!;
      expect(toggle.closest('label')?.textContent?.trim()).toBe('send through the gateway');
      expect(toggle.checked).toBe(false);
      [...off.host.querySelectorAll<HTMLButtonElement>('[aria-label="Avatar clips"] button')].find((b) => b.textContent === 'roam')!.click();
      expect(requested).toEqual([{ type: 'play_animation', animation: 'roam' }]);
      expect(sent).toEqual([]);
      toggle.click();
      expect(routes).toEqual([true]);
      off.unmount();
      const on = await dom.render(<LookOptions options={clipOptions(true)} vigil={/* SAFETY: test fixture narrows runtime value to asserted type */ { ...vigil, avatarSend: avatarRoutedStatus('roam') } as VigilSession} />);
      [...on.host.querySelectorAll<HTMLButtonElement>('[aria-label="Avatar clips"] button')].find((b) => b.textContent === 'clear')!.click();
      expect(sent).toEqual([{ type: 'clear' }]);
      expect(requested.length).toBe(1);
      const line = on.host.querySelector('[data-line="clip-route"]')!;
      expect(line.textContent).toBe('routed: the gateway sent roam back; drawn here');
      expect(line.getAttribute('data-tone')).toBe('routed');
      expect(on.host.textContent).toContain('the Admin row counts it routed or refused with the receipt');
      on.unmount();
    });
  });
});

describe('893: Observe applied without a reload', () => {
  test('the session rebuilds its Client Core per observe switch, disposing the old one', async () => {
    let connected = true;
    let observing: string | null = 's1';
    let phase: VigilPhase = 'speaking';
    let observeSwitch: string | true | null = null;
    let autoMic = true;
    let micStops = 0;
    const turnLogInputs: string[] = [];
    const coordinator = new MicrophoneStartCoordinator();
    const captureGeneration = { current: 0 };
    const sessionConfirmed = { current: true };
    const autoMicEnabledRef = { current: true };
    const ctx = createVigilActionsContext({
      get observeSwitch() { return observeSwitch; },
      bridge: { current: undefined },
      gatewayMic: { current: testDouble<MicrophonePcmStreamer>({ stop: () => { micStops += 1; } }) },
      phaseRef: { current: 'speaking' },
      assistantText: { current: 'partial' },
      assistantLineIndex: { current: 1 },
      activeTurnId: { current: 'turn-1' },
      sessionConfirmed,
      microphoneHeldByRefusal: { current: true },
      autoResumeListeningAfterSwitch: { current: true },
      autoMicEnabledRef,
      microphoneStarts: { current: coordinator },
      captureGeneration,
      logTurn: (input) => { turnLogInputs.push(input.type); },
      setPhase: applyStateAction(() => phase, (v) => { phase = v; }),
      setConnected: applyStateAction(() => connected, (v) => { connected = v; }),
      setObserving: applyStateAction(() => observing, (v) => { observing = v; }),
      setAutoMicEnabled: applyStateAction(() => autoMic, (v) => { autoMic = v; autoMicEnabledRef.current = v; }),
      setObserveSwitch: applyStateAction(() => observeSwitch, (v) => { observeSwitch = v; }),
    });
    const sessionActions = createVigilSessionActions(ctx);
    expect(sessionActions.applyObserveSwitch(null)).toBe(false);
    expect(sessionActions.applyObserveSwitch('s9')).toBe(true);
    expect(observeSwitch).toBe('s9');
    expect(connected).toBe(false);
    expect(observing).toBeNull();
    expect(phase).toBe('idle');
    expect(turnLogInputs).toEqual(['disconnected']);
    expect(sessionConfirmed.current).toBe(false);
    expect(captureGeneration.current).toBe(1);
    expect(micStops).toBe(1);
    expect(autoMic).toBe(false);
    expect(autoMicEnabledRef.current).toBe(false);

    expect(observeApplyLine(null)).toBe('Observe off: binding again as this page (voice both ways).');
    expect(observeApplyLine(true)).toBe("Observe on: binding again as an observer (text only, read only), asking for the gateway's pick.");
    expect(observeApplyLine('s9')).toBe('Observe on: binding again as an observer (text only, read only), asking for s9.');

    const dom = await installDom(`${ORIGIN}/?frame=restored`);
    const gateway = installFakeVigilGateway();
    try {
      const { useVigilSession } = await loadVigilSessionHookForTest();
      let liveSession: VigilSession | null = null;
      function SessionProbe() {
        const s = useVigilSession();
        useEffect(() => { liveSession = s; });
        return null;
      }
      const rendered = await dom.render(<SessionProbe />);
      await waitFor(() => gateway.sockets.length === 1 && liveSession !== null, 1000, 'initial client socket');
      expect(gateway.sockets[0]!.closed).toBe(false);

      expect(liveSession!.applyObserveSwitch('s9')).toBe(true);
      await waitFor(() => gateway.sockets.length === 2, 1000, 'rebound client socket');
      expect(gateway.sockets[0]!.closed).toBe(true);
      expect(gateway.sockets[1]!.closed).toBe(false);
      expect(liveSession!.observeSwitch).toBe('s9');

      expect(liveSession!.applyObserveSwitch(null)).toBe(true);
      await waitFor(() => gateway.sockets.length === 3, 1000, 'restored own-session socket');
      expect(gateway.sockets[1]!.closed).toBe(true);
      expect(liveSession!.observeSwitch).toBeNull();

      rendered.unmount();
      expect(gateway.sockets[2]!.closed).toBe(true);
    } finally {
      gateway.restore();
      await dom.uninstall();
    }
  });

  describe('happy-dom', () => {
    let dom: Dom;
    beforeAll(async () => { dom = await installDom(`${ORIGIN}/?frame=restored`); });
    afterAll(async () => { await dom.uninstall(); });

    test('apply remembers the choice, mirrors it in the address bar and rebinds in place (the page never reloads)', async () => {
      let latest: VigilOptions | null = null;
      const switches: (string | true | null)[] = [];
      let reloads = 0;
      const location = testDouble<{ reload: () => void }>(window.location);
      const realReload = location.reload;
      location.reload = () => { reloads += 1; };
      function Probe() {
        const options = useVigilOptions({ reportRig: noop, applyObserveSwitch: (next: string | true | null) => { switches.push(next); return true; } }, noop);
        useEffect(() => { latest = options; });
        return null;
      }
      const mounted = await dom.render(<Probe />);
      await waitFor(() => latest !== null, 1000, 'the options');
      latest!.applyObserve({ on: true, sessionId: ' s9 ' });
      await waitFor(() => latest?.settings.observe.sessionId === 's9', 1000, 'the observe setting');
      expect(switches).toEqual(['s9']);
      expect(window.localStorage.getItem(SETTING_KEYS.observe)).toBe('{"on":true,"sessionId":"s9"}');
      expect(window.location.search).toBe('?frame=restored&observe=s9');
      latest!.applyObserve({ on: false, sessionId: 's9' });
      await waitFor(() => latest?.settings.observe.on === false, 1000, 'observe off');
      expect(switches).toEqual(['s9', null]);
      expect(window.location.search).toBe('?frame=restored');
      expect(reloads).toBe(0);
      location.reload = realReload;
      mounted.unmount();
    });

    test('the Session tab\'s button reads "apply" and binds again on a press', async () => {
      const applied: unknown[] = [];
      const base = testVigilOptions();
      const options = testVigilOptions({ settings: { ...base.settings, observe: { on: true, sessionId: 's2' } }, applyObserve: (choice) => { applied.push(choice); } });
      const page = await dom.render(<SessionOptions options={options} session={session({ observeSwitch: null })} onShown={noop} />);
      const apply = [...page.host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'apply')!;
      expect(apply.getAttribute('title')).toBe('Binds again with the other hello; the page does not reload.');
      expect(page.host.textContent).not.toContain('(reloads)');
      apply.click();
      expect(applied).toEqual([{ on: true, sessionId: 's2' }]);
      page.unmount();
    });
  });
});

describe('894: "observing <id> · read only" on every frame', () => {
  const observingSession = session({ observing: 'a1b2', observeSwitch: 'a1b2' });
  const askingSession = session({ observing: null, observeSwitch: true });

  test('the words: the observed id once the gateway confirms, else what was asked; nothing while the page binds as itself', () => {
    expect(observingLine({ observing: 'a1b2', observeSwitch: 'a1b2' })).toBe('observing a1b2 · read only');
    expect(observingLine({ observing: null, observeSwitch: true })).toBe("observer · read only · asking for the gateway's pick");
    expect(observingLine({ observing: null, observeSwitch: 's7' })).toBe('observer · read only · asking for s7');
    expect(observingLine({ observing: null, observeSwitch: null })).toBe('');
  });

  test('Restored draws the chip', () => {
    const shown = words(renderToStaticMarkup(<>{frameFor('restored').render(frameProps(observingSession))}</>));
    expect(shown).toContain('observing a1b2 · read only');
    const asking = words(renderToStaticMarkup(<>{frameFor('restored').render(frameProps(askingSession))}</>));
    expect(asking).toContain("observer · read only · asking for the gateway's pick");
    const own = renderToStaticMarkup(<>{frameFor('restored').render(frameProps(session()))}</>);
    expect(own).not.toContain('read only');
    const restored = renderToStaticMarkup(<>{frameFor('restored').render(frameProps(observingSession))}</>);
    expect(restored).toContain('class="observeChip "');
    expect(restored).toContain('data-observing="observing"');
  });

  test('the chip holds while an error shows (the notice line gives way to errors; the chip does not)', () => {
    const shown = words(renderToStaticMarkup(<>{frameFor('restored').render(frameProps(session({ observing: 'a1b2', observeSwitch: 'a1b2', error: 'No gateway answered' })))}</>));
    expect(shown).toContain('observing a1b2 · read only');
    expect(shown).toContain('No gateway answered');
  });

  test('the chip\'s look: a hollow ring in mono caps at a 10 px floor, placed per frame', () => {
    expect(framesCss).toContain('.observeChip{display:inline-block;');
    expect(framesCss).toContain('clamp(.625rem,1.1cqw,.8rem)');
    for (const rule of ['.rsSub>.observeChip{']) expect(framesCss).toContain(rule);
  });
});

describe('895: the styled sliders', () => {
  test('the track fills to the value; WebKit and Firefox both draw the overlay\'s green; 44 px of hit height', () => {
    expect(knobFill(10, 4, 32)).toBe('21.4%');
    expect(knobFill(0, 0, 1)).toBe('0%');
    expect(knobFill(1, 0, 1)).toBe('100%');
    expect(knobFill(9, 0, 1)).toBe('100%');
    expect(knobFill(1, 1, 1)).toBe('0%');
    for (const rule of [
      '.vigilOptions input[type="range"]{-webkit-appearance:none;appearance:none;height:2.75rem;min-height:44px;',
      '.vigilOptions input[type="range"]::-webkit-slider-runnable-track{',
      'linear-gradient(90deg,#4fd08a var(--fill,0%),#173b2d var(--fill,0%))',
      '.vigilOptions input[type="range"]::-webkit-slider-thumb{',
      '.vigilOptions input[type="range"]::-moz-range-track{',
      '.vigilOptions input[type="range"]::-moz-range-progress{',
      '.vigilOptions input[type="range"]::-moz-range-thumb{',
      '.vigilOptions input[type="range"]:focus-visible{outline:2px solid #d8d965;outline-offset:2px}',
    ]) expect(framesCss).toContain(rule);
  });

  test('each knob carries its fill', () => {
    const base = testVigilOptions();
    const options = testVigilOptions({ settings: { ...base.settings, portrait: { ...base.settings.portrait, kind: 'portrait', folder: '/clips' }, roamAfterMs: 45_000, effect: { kind: 'ascii', cell: 18, tint: 0.5, scanlines: 1 }, observe: { on: false, sessionId: '' }, decode: { composeAtScale: true } } });
    const markup = renderToStaticMarkup(<LookOptions options={options} vigil={session()} />);
    expect(markup).toContain('id="vigil-ascii-cell" type="range" min="2" max="32" step="1" style="--fill:53.3%"');
    expect(markup).toContain('id="vigil-ascii-tint" type="range" min="0" max="1" step="0.05" style="--fill:50%"');
    expect(markup).toContain('id="vigil-ascii-scan" type="range" min="0" max="1" step="0.05" style="--fill:100%"');
  });
});

describe('the showcase: the error ticker opens Voice and "more" is remembered', () => {
  test('the scripted call hands the frames openVoice', () => {
    let voice = 0;
    const { props } = scriptedCall({
      phase: 'error', progress: 1, level: 0, history: [], stations: [], station: 0, tuning: false, mood: 'wry', tick: 0,
      plugins: pluginReadingsFromCounts(), supportFace: () => face, operatorFace: face, controls: { micChoice: { deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false }, showStatus: true, autoMicEnabled: true, llmModel: 'codex' }, nowMs: 0,
    }, { chooseMic: noop, toggleStatus: noop, toggleAutoMic: noop, switchCharacter: noop, switchModel: noop, openMemory: noop, openOperations: noop, openTranscript: noop, openVoice: () => { voice += 1; } });
    props.openVoice?.();
    expect(voice).toBe(1);
  });

  test('"more" is stored per viewer under a versioned key; a refused storage reads closed', () => {
    const storage = memoryStorage();
    expect(MORE_KEY).toBe('vigil.showcaseMore.v1');
    expect(storedMore(storage)).toBe(false);
    rememberMore(storage, true);
    expect(storage.data.get(MORE_KEY)).toBe('open');
    expect(storedMore(storage)).toBe(true);
    rememberMore(storage, false);
    expect(storedMore(storage)).toBe(false);
    expect(storedMore(null)).toBe(false);
    expect(storedMore({ getItem: () => { throw new Error('denied'); } })).toBe(false);
    expect(() => rememberMore({ setItem: () => { throw new Error('denied'); } }, true)).not.toThrow();
  });

  describe('happy-dom', () => {
    let dom: Dom;
    beforeAll(async () => { dom = await installDom(); });
    afterAll(async () => { await dom.uninstall(); });

    test('one click keeps the full bar on the next load', async () => {
      window.localStorage.removeItem(MORE_KEY);
      const bar = () => <ShowcaseBar title="Vigil frames" always={<nav aria-label="Phase" />} more={<nav aria-label="Events" />} />;
      const first = await dom.render(bar());
      const toggle = first.host.querySelector<HTMLButtonElement>('button.scMoreToggle')!;
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      toggle.click();
      await waitFor(() => toggle.getAttribute('aria-expanded') === 'true', 1000, '"more" to open');
      expect(window.localStorage.getItem(MORE_KEY)).toBe('open');
      first.unmount();
      const second = await dom.render(bar());
      expect(second.host.querySelector('button.scMoreToggle')!.getAttribute('aria-expanded')).toBe('true');
      second.unmount();
      window.localStorage.removeItem(MORE_KEY);
    });
  });
});

describe('829: one throwing overlay no longer blanks the live page', () => {
  const broken = <T,>(): T => /* SAFETY: test fixture narrows runtime value to asserted type */ new Proxy({}, { get: (_target, key) => { if (key === Symbol.toPrimitive || key === 'then') return undefined; throw new Error('a field the panel reads is missing'); } }) as T;

  const OVERLAYS: { name: string; overlay: boolean; closeLabel?: string; node: () => ReactNode; component: string; drawn?: string; boundaryName?: string }[] = [
    { name: 'Render panel', overlay: false, node: () => <RenderPanel frame={broken()} onDismiss={noop} />, component: 'RenderPanel', drawn: '{slot.floating}' },
    { name: 'Herdr focus confirmation', overlay: true, closeLabel: 'deny', node: () => <HerdrFocusConfirmationDialog challenge={broken()} onDecision={noop} />, component: 'HerdrFocusConfirmationDialog' },
    { name: 'Herdr command confirmation', overlay: true, closeLabel: 'deny', node: () => <HerdrCommandConfirmationDialog challenge={broken()} onDecision={noop} />, component: 'HerdrCommandConfirmationDialog' },
    { name: 'Transcript', overlay: true, node: () => <TranscriptDrawer lines={broken()} liveCaption="" onCopy={noop} onClose={noop} />, component: 'TranscriptDrawer' },
    { name: 'Memory', overlay: true, node: () => <MemoryPicker characters={broken()} current="operator" faceOf={() => face} onCursor={noop} onSelect={noop} onClose={noop} />, component: 'MemoryPicker' },
    { name: 'Operations', overlay: true, node: () => <OperationsPanel
      session={broken()} runtime={runtime} chrome={vigilVoiceChrome({ session: 'idle' })} plugins={pluginReadingsFromCounts()} mirror={null}
      frameChoice="auto" activeFrame="restored" onChooseFrame={noop} pinnedMood="" shownMood="steady" onPinMood={noop}
      onCopyTranscript={noop} onCopyDiagnostics={noop} onClose={noop}
    />, component: 'OperationsPanel', boundaryName: '{settingsTitle}' },
    { name: 'Settings', overlay: true, node: () => <OperationsPanel
      session={broken()} runtime={runtime} chrome={vigilVoiceChrome({ session: 'idle' })} plugins={pluginReadingsFromCounts()} mirror={null}
      frameChoice="eros" activeFrame="eros" onChooseFrame={noop} pinnedMood="" shownMood="steady" onPinMood={noop}
      onCopyTranscript={noop} onCopyDiagnostics={noop} onClose={noop}
    />, component: 'OperationsPanel', boundaryName: '{settingsTitle}' },
  ];

  test('main.tsx draws each overlay inside its own named boundary (a confirmation that cannot draw is denied)', async () => {
    const { framePresentation, renderVigilPresentation } = await loadVigilMainForTest();
    expect(framePresentation('eros').settingsTitle).toBe('Settings');
    expect(framePresentation('minimal').settingsTitle).toBe('Settings');
    expect(framePresentation('restored').settingsTitle).toBe('Operations');

    const ThrowNow = (): ReactNode => { throw new Error('overlay boom'); };
    const dom = await installDom();
    const realError = console.error;
    console.error = noop;
    try {
      const renderMain = (
        activeFrame: 'restored' | 'eros',
        vigil: VigilSession,
        overrides: Partial<Parameters<typeof renderVigilPresentation>[0]> = {},
      ) => {
        const pres = framePresentation(activeFrame);
        return renderVigilPresentation({
          activeFrame,
          ...pres,
          frameProps: frameProps(vigil),
          slot: { floating: null, inline: null },
          browserStt: { state: { status: 'idle' }, device: 'webgpu', recording: false, enable: async () => {}, dictate: async () => {} },
          copyNotice: '',
          options: testVigilOptions(),
          workspaceControls: { panels: { assistant: false, user: false }, setPanelVisible: noop, mode: 'chat', setMode: noop, avatarEnabled: false },
          profileActions: { loadAvatar: noop, unloadAvatar: noop, startVisibleCamera: async () => {} },
          transcript: { open: false, close: noop, speakerName: () => 'Operator' },
          memory: { open: false, close: noop, select: noop },
          operations: null,
          settings: { frameChoice: 'auto', onChooseFrame: noop, pinnedMood: '', shownMood: 'steady', onPinMood: noop, onCopyDiagnostics: noop, onClose: noop },
          ...overrides,
        });
      };

      let dismissed = 0;
      const renderVigil = session({ dismissRender: () => { dismissed += 1; } });
      const floatingPage = await dom.render(renderMain('restored', renderVigil, { slot: { floating: <ThrowNow />, inline: null } }));
      const floatingFault = floatingPage.host.querySelector<HTMLElement>('[data-boundary="Render panel"]')!;
      expect(floatingFault.className).toBe('vigilFault');
      floatingFault.querySelector('button')!.click();
      expect(dismissed).toBe(1);
      floatingPage.unmount();

      const inlinePage = await dom.render(renderMain('eros', renderVigil, { slot: { floating: null, inline: <ThrowNow /> } }));
      const inlineFault = inlinePage.host.querySelector<HTMLElement>('[data-boundary="Render panel"]')!;
      inlineFault.querySelector('button')!.click();
      expect(dismissed).toBe(2);
      inlinePage.unmount();

      const focusDecisions: boolean[] = [];
      const focusPage = await dom.render(renderMain('restored', session({
        herdrFocusChallenge: broken(),
        decideHerdrFocus: (allow: boolean) => { focusDecisions.push(allow); },
      })));
      const focusFault = focusPage.host.querySelector<HTMLElement>('[data-boundary="Herdr focus confirmation"]')!;
      expect(focusFault.className).toBe('vigilFault vigilFaultOverlay');
      expect(focusFault.querySelector('button')!.textContent).toBe('deny');
      focusFault.querySelector('button')!.click();
      expect(focusDecisions).toEqual([false]);
      focusPage.unmount();

      const cmdDecisions: boolean[] = [];
      const cmdPage = await dom.render(renderMain('restored', session({
        herdrCommandChallenge: broken(),
        decideHerdrCommand: (allow: boolean) => { cmdDecisions.push(allow); },
      })));
      const cmdFault = cmdPage.host.querySelector<HTMLElement>('[data-boundary="Herdr command confirmation"]')!;
      expect(cmdFault.className).toBe('vigilFault vigilFaultOverlay');
      expect(cmdFault.querySelector('button')!.textContent).toBe('deny');
      cmdFault.querySelector('button')!.click();
      expect(cmdDecisions).toEqual([false]);
      cmdPage.unmount();

      let closedTranscript = 0;
      const trPage = await dom.render(renderMain('restored', session({ turnLog: broken() }), {
        transcript: { open: true, close: () => { closedTranscript += 1; }, speakerName: () => 'Operator' },
      }));
      const trFault = trPage.host.querySelector<HTMLElement>('[data-boundary="Transcript"]')!;
      expect(trFault.className).toBe('vigilFault vigilFaultOverlay');
      trFault.querySelector('button')!.click();
      expect(closedTranscript).toBe(1);
      trPage.unmount();

      let closedMemory = 0;
      const memPage = await dom.render(renderMain('restored', session({ characters: broken() }), {
        memory: { open: true, close: () => { closedMemory += 1; }, select: noop },
      }));
      const memFault = memPage.host.querySelector<HTMLElement>('[data-boundary="Memory"]')!;
      expect(memFault.className).toBe('vigilFault vigilFaultOverlay');
      memFault.querySelector('button')!.click();
      expect(closedMemory).toBe(1);
      memPage.unmount();

      for (const [activeFrame, expectedName] of [['restored', 'Operations'], ['eros', 'Settings']] as const) {
        let closedOps = 0;
        const opsPage = await dom.render(renderMain(activeFrame, session({ micDevices: broken() }), {
          operations: 'voice',
          settings: { frameChoice: activeFrame, onChooseFrame: noop, pinnedMood: '', shownMood: 'steady', onPinMood: noop, onCopyDiagnostics: noop, onClose: () => { closedOps += 1; } },
        }));
        await waitFor(() => opsPage.host.querySelector(`[data-boundary="${expectedName}"]`) !== null, 2000, `${expectedName} boundary`);
        const opsFault = opsPage.host.querySelector<HTMLElement>(`[data-boundary="${expectedName}"]`)!;
        expect(opsFault.className).toBe('vigilFault vigilFaultOverlay');
        opsFault.querySelector('button')!.click();
        expect(closedOps).toBe(1);
        opsPage.unmount();
      }
    } finally {
      console.error = realError;
      await dom.uninstall();
    }
  });

  describe('happy-dom', () => {
    let dom: Dom;
    const realError = console.error;
    beforeAll(async () => { dom = await installDom(); console.error = noop; });
    afterAll(async () => { console.error = realError; await dom.uninstall(); });

    test('each overlay that throws says "<name> failed to draw" in place, the page beside it keeps drawing, and its button closes it', async () => {
      for (const { name, overlay, closeLabel, node } of OVERLAYS) {
        let closed = 0;
        const page = await dom.render(<main className="shell">
          <p data-probe="frame">the frame keeps running</p>
          <ErrorBoundary name={name} overlay={overlay} closeLabel={closeLabel} onClose={() => { closed += 1; }}>{node()}</ErrorBoundary>
        </main>);
        const fault = page.host.querySelector<HTMLElement>(`[data-boundary="${name}"]`);
        expect(fault, name).not.toBeNull();
        expect(fault!.getAttribute('role')).toBe('alert');
        expect(fault!.className).toBe(overlay ? 'vigilFault vigilFaultOverlay' : 'vigilFault');
        expect(fault!.querySelector('b')!.textContent).toBe(`${name} failed to draw`);
        expect(fault!.querySelector('code')!.textContent).toBe('a field the panel reads is missing');
        expect(page.host.querySelector('[data-probe="frame"]')!.textContent).toBe('the frame keeps running');
        const button = fault!.querySelector('button')!;
        expect(button.textContent).toBe(closeLabel ?? 'close');
        button.click();
        expect(closed, name).toBe(1);
        page.unmount();
      }
    });
  });

  test('the showcase stages share the ErrorBoundary component and its CSS look', async () => {
    const dom = await installDom();
    const realError = console.error;
    console.error = noop;
    try {
      const restoredFrame = frameFor('restored');
      const page = await dom.render(
        <StageGrid
          view="all"
          frames={[restoredFrame]}
          props={frameProps(session(), { support: broken() })}
        />,
      );
      const faults = [...page.host.querySelectorAll<HTMLElement>('[data-boundary]')];
      expect(faults.length).toBeGreaterThan(0);
      for (const fault of faults) {
        expect(fault.className).toBe('vigilFault');
        expect(fault.getAttribute('role')).toBe('alert');
        expect(fault.querySelector('b')?.textContent).toContain('failed to draw');
      }
      page.unmount();
    } finally {
      console.error = realError;
      await dom.uninstall();
    }
    expect(framesCss).toContain('.vigilFault{display:grid;');
    expect(framesCss).toContain('.vigilFaultOverlay{position:fixed;');
    expect(await readCss('showcase/showcase.css')).not.toContain('.scFault{');
  });
});
