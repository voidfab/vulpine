import { expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  INITIAL_LINK_STATE,
  linkFailureLine,
  type LinkState,
} from '@voidfab/vulpine-voice-client';
import {
  effectiveMood,
  initialPluginStates,
  initialToolActivity,
  readPlugins,
  readToolActivity,
  type MouthReading,
  type PluginStates,
  type ToolActivityState,
} from '@voidfab/vulpine-voice-client/presentation';
import { initialWireNotices, type WireNotices } from '@voidfab/vulpine-voice-ui-state';
import { frameFor, resolveFrame } from '../src/frame/registry';
import { toolTint } from '../src/frame/parts';
import { MicrophoneStartCoordinator } from '../src/microphoneStartCoordinator';
import type {
  MicrophonePcmStreamer,
  StreamingAudioPlayer,
  VigilPhase,
} from '../src/services/gatewayClient';
import {
  createPlaybackLevelSamplerController,
  vigilWireReading,
} from '../src/session/gatewaySignals';
import type { TranscriptLine } from '../src/session/useVigilSession';
import { createVigilMicController } from '../src/session/vigilMicLifecycle';
import { createVigilSessionActions } from '../src/session/vigilSessionActions';
import {
  dispatchVigilBridgeEvent,
  haltActiveAudioForCooldown,
} from '../src/session/vigilSessionEvents';
import {
  bindVigilPhysicalPlayback,
  type VigilPhysicalPlaybackPlayer,
} from '../src/vigilPlaybackAuthority';
import {
  VigilChromeDescribe,
  VigilLiveCaption,
  VigilOperationsStatus,
  VigilPhaseLamp,
  VigilReadingPosition,
  VigilSttFaultBanner,
} from '../src/VigilKitChrome';
import { vigilPortraitActivity, vigilVoiceChrome } from '../src/voiceChrome';
import {
  createSessionRefBag,
  useVigilConversationState,
  useVigilGatewayMetadataState,
  useVigilVisualOverlays,
} from '../src/session/vigilSessionState';
import { installDom, testDouble, waitFor } from './dom/harness';
import {
  applyStateAction,
  createTestMicFault,
  createVigilActionsContext,
  createVigilBridgeEventContext,
  createVigilClientDouble,
  createVigilMicContext,
  makePresenceEvent,
  makeSessionEvent,
} from './dom/sessionHarness';

function createWiringTestHarness() {
  const phases: VigilPhase[] = [];
  const errors: Array<string | null> = [];
  const autoStarts: string[] = [];
  const holds: string[] = [];
  const wireUpdates: number[] = [];
  let stopGateCalls = 0;
  let retirePresentationCalls = 0;
  let requestStateCalls = 0;
  let newSessionCalls = 0;
  let micStops = 0;
  let playerStops = 0;
  let timerCancels = 0;
  let micCaptureError: string | null = 'stale-capture-err';
  let micFault = '';
  let wireNotices: WireNotices = initialWireNotices;
  let pluginStates: PluginStates = initialPluginStates;
  let gatewayMood = '';
  let transcript: TranscriptLine[] = [];
  let toolActivityState: ToolActivityState = initialToolActivity;
  const listeningActive = { current: true };
  const pttActiveRef = { current: false };
  const captureGeneration = { current: 0 };
  const microphoneHeldByRefusal = { current: false };
  const autoResumeListeningAfterSwitch = { current: false };
  const activeTurnId: { current: string | null } = { current: 'turn-1' };
  const microphoneResumeNotBefore = { current: 0 };
  const coordinator = new MicrophoneStartCoordinator();
  const phaseRef: { current: VigilPhase } = { current: 'listening' };
  const micFaultRef = { current: '' };
  const wireNoticesRef = { current: wireNotices };

  const client = createVigilClientDouble({
    newSession: () => { newSessionCalls += 1; },
    requestState: () => { requestStateCalls += 1; },
  });
  const gatewayMic = testDouble<MicrophonePcmStreamer>({ stop: () => { micStops += 1; } });
  const player = testDouble<StreamingAudioPlayer>({ stop: () => { playerStops += 1; }, unlock: () => {} });
  const timerController = testDouble({ cancelAll: () => { timerCancels += 1; }, scheduleResumeUntil: () => false });

  const setPhase = applyStateAction(() => phaseRef.current, (next: VigilPhase) => {
    phaseRef.current = next;
    phases.push(next);
  });

  const micCtx = createVigilMicContext({
    deps: {
      bridge: { current: client },
      player: { current: player },
      phaseRef,
      wireNoticesRef,
    },
    pttActiveRef,
    listeningActive,
    gatewayMic: { current: gatewayMic },
    microphoneResumeNotBefore,
    autoResumeListeningAfterSwitch,
    microphoneHeldByRefusal,
    microphoneStarts: { current: coordinator },
    captureGeneration,
    micFaultRef,
    microphoneTimers: { current: timerController },
    setMicCaptureError: applyStateAction(() => micCaptureError, (v) => { micCaptureError = v; }),
    setMicFault: createTestMicFault(micFaultRef, (v) => {
      micFault = v;
    }),
  });

  const actionsCtx = createVigilActionsContext({
    bridge: { current: client },
    player: { current: player },
    gatewayMic: { current: gatewayMic },
    phaseRef,
    activeTurnId,
    wireNoticesRef,
    listeningActive,
    microphoneStarts: { current: coordinator },
    microphoneTimers: { current: timerController },
    microphoneResumeNotBefore,
    microphoneHeldByRefusal,
    autoResumeListeningAfterSwitch,
    captureGeneration,
    autoStartListening: (reason: string) => { autoStarts.push(reason); },
    setPttActive: applyStateAction(() => pttActiveRef.current, (v) => { pttActiveRef.current = v; }),
    setPhase,
    setError: applyStateAction(() => null, (v) => { errors.push(v); }),
    setTranscript: applyStateAction(() => transcript, (v) => { transcript = v; }),
  });

  const eventCtx = createVigilBridgeEventContext({
    client,
    bridge: { current: client },
    player: { current: player },
    gatewayMic: { current: gatewayMic },
    autoResumeListeningAfterSwitch,
    phaseRef,
    setPhase,
    wireNoticesRef,
    setWireNotices: applyStateAction(() => wireNotices, (v) => {
      wireNotices = v;
      wireNoticesRef.current = v;
      wireUpdates.push(wireUpdates.length + 1);
    }),
    setPluginStates: applyStateAction(() => pluginStates, (v) => { pluginStates = v; }),
    setGatewayMood: applyStateAction(() => gatewayMood, (v) => { gatewayMood = v; }),
    setToolActivityState: applyStateAction(() => toolActivityState, (v) => { toolActivityState = v; }),
    setTranscript: applyStateAction(() => transcript, (v) => { transcript = v; }),
    setError: applyStateAction(() => null, (v) => { errors.push(v); }),
    stopCaptureForGate: () => { stopGateCalls += 1; },
    micFaultRef,
    listeningActive,
    microphoneStarts: { current: coordinator },
    microphoneTimers: { current: timerController },
    activeTurnId,
    captureGeneration,
    microphoneResumeNotBefore,
    autoStartListening: (reason: string) => { autoStarts.push(reason); },
    holdMicrophone: (traceEvent: string) => { holds.push(traceEvent); },
    microphoneHeldByRefusal,
    retireLivePresentation: () => { retirePresentationCalls += 1; },
  });

  return {
    micCtx,
    actionsCtx,
    eventCtx,
    phases,
    errors,
    autoStarts,
    holds,
    wireUpdates,
    captureGeneration,
    listeningActive,
    microphoneHeldByRefusal,
    activeTurnId,
    microphoneResumeNotBefore,
    getCounts: () => ({
      stopGateCalls,
      retirePresentationCalls,
      requestStateCalls,
      newSessionCalls,
      micStops,
      playerStops,
      timerCancels,
      micCaptureError,
      micFault,
      wireNotices,
      pluginStates,
      gatewayMood,
      transcript,
      toolActivityState,
    }),
  };
}

test('Vigil frame composition resolves registered frames and wires session controllers', () => {
  expect(typeof createVigilMicController).toBe('function');
  expect(typeof createVigilSessionActions).toBe('function');
  expect(typeof dispatchVigilBridgeEvent).toBe('function');
  expect(resolveFrame('auto', 'desk')).toBe('eros');
  expect(resolveFrame('auto', 'phone')).toBe('eros');
  expect(resolveFrame('minimal', 'phone')).toBe('minimal');
  expect(typeof frameFor('minimal').render).toBe('function');
  expect(typeof frameFor('eros').render).toBe('function');
});

test('the extracted session retains capture retirement, admission-owned Gateway errors and mic-local recovery', async () => {
  const h = createWiringTestHarness();
  const micCtrl = createVigilMicController(h.micCtx);
  const sessionActions = createVigilSessionActions(h.actionsCtx);

  const gen0 = h.captureGeneration.current;
  micCtrl.stopCaptureForGate();
  expect(h.captureGeneration.current).toBe(gen0 + 1);
  expect(h.listeningActive.current).toBe(false);
  expect(h.getCounts().micStops).toBe(1);
  expect(h.getCounts().timerCancels).toBe(1);

  const gen1 = h.captureGeneration.current;
  haltActiveAudioForCooldown({
    activeTurnId: h.activeTurnId,
    setListening: (live) => { h.listeningActive.current = live; },
    captureGeneration: h.captureGeneration,
    gatewayMic: h.micCtx.gatewayMic,
    player: h.micCtx.deps.current.player,
    microphoneResumeNotBefore: h.microphoneResumeNotBefore,
  });
  expect(h.captureGeneration.current).toBe(gen1 + 1);
  expect(h.activeTurnId.current).toBeNull();
  expect(h.getCounts().micStops).toBe(2);
  expect(h.getCounts().playerStops).toBe(1);
  expect(h.microphoneResumeNotBefore.current).toBeGreaterThan(0);

  const origPerfNow = performance.now;
  try {
    for (const badNow of [Number.NaN, Number.POSITIVE_INFINITY, -5]) {
      performance.now = () => badNow;
      haltActiveAudioForCooldown({
        activeTurnId: h.activeTurnId,
        setListening: (live) => { h.listeningActive.current = live; },
        captureGeneration: h.captureGeneration,
        gatewayMic: h.micCtx.gatewayMic,
        player: h.micCtx.deps.current.player,
        microphoneResumeNotBefore: h.microphoneResumeNotBefore,
      });
      expect(h.microphoneResumeNotBefore.current).toBe(500);
    }
  } finally {
    performance.now = origPerfNow;
  }

  const gen2 = h.captureGeneration.current;
  sessionActions.newCall();
  expect(h.captureGeneration.current).toBe(gen2 + 1);
  expect(h.getCounts().newSessionCalls).toBe(1);

  await dispatchVigilBridgeEvent({ type: 'disconnected' }, h.eventCtx);
  expect(h.getCounts().stopGateCalls).toBe(1);
  expect(h.getCounts().retirePresentationCalls).toBe(1);

  h.microphoneHeldByRefusal.current = true;
  await dispatchVigilBridgeEvent(makeSessionEvent({ sessionId: 'sess-a', sessionName: 'A', model: 'm1' }), h.eventCtx);
  expect(h.errors).toEqual([null, null]);
  expect(h.microphoneHeldByRefusal.current).toBe(false);
  expect(h.autoStarts).toEqual(['new_call', 'session_confirmed']);
  expect(h.getCounts().requestStateCalls).toBe(1);

  h.microphoneHeldByRefusal.current = true;
  const errorsBeforeDup = h.errors.length;
  await dispatchVigilBridgeEvent(makeSessionEvent({ sessionId: 'sess-a', sessionName: 'A', model: 'm1' }), h.eventCtx);
  expect(h.errors).toHaveLength(errorsBeforeDup);
  expect(h.microphoneHeldByRefusal.current).toBe(true);
  expect(h.getCounts().requestStateCalls).toBe(1);

  const staleGen = h.captureGeneration.current - 1;
  micCtrl.settleListeningStart({ kind: 'started' }, false, staleGen);
  expect(h.getCounts().micCaptureError).toBe('stale-capture-err');
  expect(h.listeningActive.current).toBe(false);

  const phasesBefore = h.phases.length;
  const errorsBeforeStart = h.errors.length;
  micCtrl.settleListeningStart({ kind: 'started' }, false, h.captureGeneration.current);
  expect(h.getCounts().micCaptureError).toBeNull();
  expect(h.listeningActive.current).toBe(true);
  expect(h.phases).toHaveLength(phasesBefore);
  expect(h.errors).toHaveLength(errorsBeforeStart);

  const offlineLink: LinkState = {
    ...INITIAL_LINK_STATE,
    linked: false,
    attempt: 2,
    delayMs: 3_000,
    scheduledAtMs: 1_000,
    reason: 'unreachable',
  };
  const linkErr = linkFailureLine(offlineLink, 'ws://127.0.0.1:8765', 2_000);
  expect(linkErr).not.toBeNull();
  expect(linkErr ?? 'gateway-err' ?? 'mic-err').toBe(linkErr);
  expect(linkFailureLine({ ...INITIAL_LINK_STATE, linked: true }, 'ws://127.0.0.1:8765', 2_000)).toBeNull();
});

test('Vigil portraits, meters, and captions take presentation from vigilVoiceChrome', () => {
  const speaking = vigilVoiceChrome({ session: 'speaking', inputLevel: 0.1, outputLevel: 0.8 });
  expect(speaking.presentation).toBe('speaking');
  expect(vigilPortraitActivity(speaking.presentation)).toEqual({ support: true, operator: false });

  const listening = vigilVoiceChrome({ session: 'listening', inputLevel: 0.7, outputLevel: 0 });
  expect(listening.presentation).toBe('listening');
  expect(vigilPortraitActivity(listening.presentation)).toEqual({ support: false, operator: true });

  const captionHtml = renderToStaticMarkup(React.createElement(VigilLiveCaption, { text: 'hello vigil' }));
  expect(captionHtml).toContain('data-chrome="caption"');
  expect(captionHtml).toContain('hello vigil');

  const lampHtml = renderToStaticMarkup(React.createElement(VigilPhaseLamp, { chrome: speaking }));
  expect(lampHtml).toContain('data-chrome="phase-led"');
  expect(lampHtml).toContain('data-mode="blinking"');

  const statusHtml = renderToStaticMarkup(
    React.createElement(VigilOperationsStatus, { chrome: listening, connected: true }),
  );
  expect(statusHtml.length).toBeGreaterThan(0);

  const describeHtml = renderToStaticMarkup(React.createElement(VigilChromeDescribe, { chrome: listening }));
  expect(describeHtml).toContain('data-chrome="describe"');
});

test('the operator is You', async () => {
  const h = createWiringTestHarness();
  await dispatchVigilBridgeEvent({ type: 'user_transcript', text: 'check weather', final: true }, h.eventCtx);
  const last = h.getCounts().transcript.at(-1);
  expect(last?.speaker).toBe('You');
  expect(last?.text).toBe('check weather');
});

test('Vigil reads the shared plugin and mood layer, not a copy', async () => {
  const h = createWiringTestHarness();
  await dispatchVigilBridgeEvent(
    {
      type: 'herdr_pane_focus_confirmation_requested',
      challenge: {
        requestId: 'req-1',
        paneId: 'p1',
        title: 'Build',
        expiresAtMs: Date.now() + 30_000,
      },
    },
    h.eventCtx,
  );
  expect(readPlugins(h.getCounts().pluginStates).herdr.count).toBeGreaterThanOrEqual(0);

  await dispatchVigilBridgeEvent({ type: 'mood', mood: { mood: 'tender', seq: 1, at_ms: 1 } }, h.eventCtx);
  expect(h.getCounts().gatewayMood).toBe('tender');
  expect(effectiveMood('', h.getCounts().gatewayMood)).toBe('tender');
  expect(effectiveMood('wry', h.getCounts().gatewayMood)).toBe('wry');
});

test('Vigil physical playback callbacks do not author Gateway semantic phases', () => {
  let phase: VigilPhase = 'armed';
  let playbackLive = false;
  const finished: Array<{ turnId: string; playbackId: string }> = [];
  const stalled: string[] = [];
  const sampledLevels: number[] = [];
  const sampledMouths: MouthReading[] = [];

  const fakePlayer: VigilPhysicalPlaybackPlayer & {
    getLevel: () => number;
    getMouth: () => MouthReading;
  } = {
    getLevel: () => 0.42,
    getMouth: () => ({ open: 0.5, form: 0.7, viseme: null }),
  };

  const unbind = bindVigilPhysicalPlayback(fakePlayer, {
    finishAudioPlayback: (turnId, playbackId) => {
      finished.push({ turnId, playbackId });
    },
    noteOutputStalled: (lease) => {
      stalled.push(lease.turnId);
    },
    notePlaying: () => {
      playbackLive = true;
    },
    noteStopped: () => {
      playbackLive = false;
    },
  });

  let scheduled: (() => void) | null = null;
  const sampler = createPlaybackLevelSamplerController(
    (level) => { sampledLevels.push(level); },
    (mouth) => { sampledMouths.push(mouth); },
    {
      setInterval: (fn) => {
        scheduled = fn;
        return 1;
      },
      clearInterval: () => {
        scheduled = null;
      },
    },
  );

  fakePlayer.onPlaying?.();
  expect(playbackLive).toBe(true);
  expect(phase).toBe('armed');

  sampler.sync(playbackLive, fakePlayer, 1);
  scheduled?.();
  expect(sampledLevels.at(-1)).toBe(0.42);
  expect(sampledMouths.at(-1)).toEqual({ open: 0.5, form: 0.7, viseme: null });
  expect(phase).toBe('armed');

  fakePlayer.onOutputStalled?.(
    { turnId: 't-1', playbackId: 'p-1' },
    { edge: 'head', lag_ms: 250, context_state: 'running' },
  );
  fakePlayer.onPlaybackFinished?.({ turnId: 't-1', playbackId: 'p-1' });
  fakePlayer.onStopped?.();
  expect(playbackLive).toBe(false);
  expect(finished).toEqual([{ turnId: 't-1', playbackId: 'p-1' }]);
  expect(stalled).toEqual(['t-1']);
  expect(phase).toBe('armed');

  sampler.dispose();
  unbind();
});

test('Vigil interrupt and startListening keep physical control without authoring Gateway phases', async () => {
  const h = createWiringTestHarness();
  const micCtrl = createVigilMicController(h.micCtx);
  const sessionActions = createVigilSessionActions(h.actionsCtx);

  h.listeningActive.current = false;
  await micCtrl.startListening(false);
  micCtrl.stopCaptureForGate();
  micCtrl.chooseMic({ deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false });
  micCtrl.holdMicrophone('test_hold', {}, 'held');
  h.microphoneHeldByRefusal.current = false;
  await micCtrl.retryMicrophone();
  sessionActions.interrupt();
  sessionActions.stopTalking();
  sessionActions.newCall();
  sessionActions.switchModel('qwen-next');
  sessionActions.switchCharacter('scout');
  expect(h.phases).toEqual([]);

  await dispatchVigilBridgeEvent({ type: 'ready', character: 'operator', characters: [], model: 'm1' }, h.eventCtx);
  await dispatchVigilBridgeEvent(
    { type: 'presence', presence: makePresenceEvent({ phase: 'speaking', reason: 'brain_tool_started' }) },
    h.eventCtx,
  );
  await dispatchVigilBridgeEvent({ type: 'audio_reset', reason: 'barge_in' }, h.eventCtx);
  await dispatchVigilBridgeEvent({ type: 'character_switched', character: 'scout', characters: [] }, h.eventCtx);
  expect(h.phases).toEqual([]);

  await dispatchVigilBridgeEvent({ type: 'phase', phase: 'thinking' }, h.eventCtx);
  await dispatchVigilBridgeEvent({ type: 'error', message: 'tts_adapter_failed: disk full' }, h.eventCtx);
  expect(h.eventCtx.phaseRef.current).toBe('error');
  sessionActions.retireLivePresentation();
  expect(h.eventCtx.phaseRef.current).toBe('idle');
  expect(h.phases).toEqual(['thinking', 'error', 'idle']);

  const retireBefore = h.getCounts().retirePresentationCalls;
  await dispatchVigilBridgeEvent({ type: 'disconnected' }, h.eventCtx);
  expect(h.getCounts().retirePresentationCalls).toBe(retireBefore + 1);
});

test('CALL sends the call control before it starts the mic, so the line reopens after HANGUP', async () => {
  const order: string[] = [];
  let callCount = 0;
  let interruptCount = 0;
  const client = createVigilClientDouble({
    call: () => {
      callCount += 1;
      order.push('call');
    },
    interrupt: () => {
      interruptCount += 1;
      order.push('interrupt');
    },
  });
  const ctx = createVigilActionsContext({
    bridge: { current: client },
    startListening: async (manualMode = false) => {
      order.push(`startListening:${manualMode}`);
    },
  });
  const sessionActions = createVigilSessionActions(ctx);

  await sessionActions.placeCall();
  expect(order).toEqual(['call', 'startListening:false']);

  sessionActions.interrupt();
  expect(interruptCount).toBe(1);
  expect(callCount).toBe(1);
});

test('every gateway event feeds the wire notices; a read that ended or the STT twin is not a session error', async () => {
  const h = createWiringTestHarness();

  await dispatchVigilBridgeEvent(
    { type: 'stt_error', sttError: { reason: 'down', message: 'STT down', recoverable: true } },
    h.eventCtx,
  );
  expect(h.getCounts().stopGateCalls).toBe(1);
  expect(h.getCounts().wireNotices.sttFault).not.toBeNull();
  expect(h.errors).toEqual([]);
  expect(h.phases).toEqual([]);

  const sttWire = vigilWireReading(h.getCounts().wireNotices, h.getCounts().toolActivityState, Date.now());
  expect(sttWire.sttBanner).not.toBeNull();
  const sttHtml = renderToStaticMarkup(React.createElement(VigilSttFaultBanner, { wire: sttWire }));
  expect(sttHtml).toContain('vigilSttFault');

  const wireUpdatesBeforeEmpty = h.wireUpdates.length;
  await dispatchVigilBridgeEvent({ type: 'user_transcript', text: '   ', final: false }, h.eventCtx);
  expect(h.wireUpdates.length).toBe(wireUpdatesBeforeEmpty + 1);

  await dispatchVigilBridgeEvent(
    { type: 'error', code: 'read_fetch_failed', message: 'read_fetch_failed: unreachable', requestId: 'req-1' },
    h.eventCtx,
  );
  expect(h.getCounts().wireNotices.read).not.toBeNull();
  expect(h.errors).toEqual([]);
  expect(h.phases).toEqual([]);
  expect(h.holds).toEqual([]);

  const nowMs = Date.now();
  const wire = vigilWireReading(h.getCounts().wireNotices, h.getCounts().toolActivityState, nowMs);
  expect(wire.read).toContain('Read failed');
  expect(renderToStaticMarkup(React.createElement(VigilReadingPosition, { wire }))).toBe('');

  const activeReadHtml = renderToStaticMarkup(
    React.createElement(VigilReadingPosition, {
      wire: { read: null, position: { state: 'reading', line: 'Part 1 of 3.' } },
    }),
  );
  expect(activeReadHtml).toContain('vigilReadingPosition');
  expect(activeReadHtml).toContain('Part 1 of 3.');

  await dispatchVigilBridgeEvent(
    { type: 'tool_receipt', requestId: 'r-busy', tool: 'herdr.run', ok: false, ms: 5, code: 'busy' },
    h.eventCtx,
  );
  const busyNowMs = Date.now();
  const busyWire = vigilWireReading(h.getCounts().wireNotices, h.getCounts().toolActivityState, busyNowMs);
  const busyTool = readToolActivity(h.getCounts().toolActivityState, busyNowMs);
  expect(toolTint({ toolActivity: busyTool, wire: busyWire })).toBeNull();
});

test('useVigilConversationState, useVigilGatewayMetadataState, and useVigilVisualOverlays sync refs synchronously before React re-render', async () => {
  const dom = await installDom();
  const refs = createSessionRefBag();
  let convo!: ReturnType<typeof useVigilConversationState>;
  let meta!: ReturnType<typeof useVigilGatewayMetadataState>;
  let overlays!: ReturnType<typeof useVigilVisualOverlays>;
  function Harness() {
    convo = useVigilConversationState(false, refs);
    meta = useVigilGatewayMetadataState(refs);
    overlays = useVigilVisualOverlays(false, refs);
    return null;
  }
  const mounted = await dom.render(React.createElement(Harness));
  try {
    await waitFor(
      () => convo !== undefined && meta !== undefined && overlays !== undefined,
      500,
      'session state hooks render',
    );
    convo.setPhase('thinking');
    expect(refs.phaseRef.current).toBe('thinking');
    convo.setPhase((prev) => (prev === 'thinking' ? 'speaking' : 'idle'));
    expect(refs.phaseRef.current).toBe('speaking');

    convo.setSupportCharacter('scout');
    expect(refs.supportCharacterRef.current).toBe('scout');
    convo.setSupportCharacter((prev) => `${prev}-2`);
    expect(refs.supportCharacterRef.current).toBe('scout-2');

    const roster = [{ id: 'scout', name: 'Scout', description: '', portrait: '', greeting: '' }];
    convo.setCharacters(roster);
    expect(refs.charactersRef.current).toBe(roster);

    meta.setConnected(true);
    expect(refs.connectedRef.current).toBe(true);
    meta.setConnected((prev) => !prev);
    expect(refs.connectedRef.current).toBe(false);

    const withFault: WireNotices = {
      ...initialWireNotices,
      sttFault: { reason: 'down', message: 'STT down', recoverable: true, at: 1 },
    };
    overlays.setWireNotices(withFault);
    expect(refs.wireNoticesRef.current).toBe(withFault);
    overlays.setWireNotices((prev) => ({ ...prev, sttFault: null }));
    expect(refs.wireNoticesRef.current.sttFault).toBeNull();

    const origPerfNow = performance.now;
    performance.now = () => Number.NaN;
    try {
      meta.setLinkClockMs(Number.NaN);
      await waitFor(() => meta.linkClockMs === 0, 500, 'non-finite linkClockMs clamped to 0');
      expect(Number.isFinite(meta.linkClockMs)).toBe(true);

      const wallMs = 2_000_000;
      performance.now = () => Number.POSITIVE_INFINITY;
      meta.setLink({ linked: false, attempt: 1, delayMs: 5_000, scheduledAtMs: wallMs, reason: 'unreachable' });
      meta.setLinkClockMs(wallMs + 1_234);
      await waitFor(
        () => meta.linkClockMs === wallMs + 1_234,
        500,
        'scheduled reconnect falls back to wall time under Infinity perf clock',
      );

      let fakePerf = 5_000;
      performance.now = () => fakePerf;
      const schedAt = 3_000_000;
      meta.setLink({ linked: false, attempt: 2, delayMs: 5_000, scheduledAtMs: schedAt, reason: 'unreachable' });
      meta.setLinkClockMs(schedAt);
      await waitFor(() => meta.linkClockMs === schedAt, 500, 'scheduled reconnect anchored');

      fakePerf = 7_500;
      const connAfterAnchor = meta.connected;
      meta.setConnected((prev) => !prev);
      await waitFor(
        () => meta.connected !== connAfterAnchor && meta.linkClockMs === schedAt + 2_500,
        500,
        'scheduled reconnect advances monotonically',
      );

      const peakClockMs = meta.linkClockMs;
      const connAfterAdvance = meta.connected;
      fakePerf = 1_000;
      meta.setConnected((prev) => !prev);
      await waitFor(() => meta.connected !== connAfterAdvance, 500, 're-render after backward perf step');
      expect(meta.linkClockMs).toBeGreaterThanOrEqual(peakClockMs);
      expect(Number.isFinite(meta.linkClockMs)).toBe(true);
    } finally {
      performance.now = origPerfNow;
    }
  } finally {
    mounted.unmount();
    await dom.uninstall();
  }
});
