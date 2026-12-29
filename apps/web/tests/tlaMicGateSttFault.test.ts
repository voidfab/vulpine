import { describe, expect, test } from 'bun:test';
import React from 'react';
import {
  initialWireNotices,
  readWireNotices,
  reduceWireNotices,
  type WireNotices,
} from '@voidfab/vulpine-voice-ui-state';
import { MinimalDock } from '../src/frame/MinimalFrame';
import {
  createMicDeviceWatcher,
  createMicPermissionWatcher,
  createVigilMicController,
  type MicPermissionStatusLike,
} from '../src/session/vigilMicLifecycle';
import { dispatchVigilBridgeEvent } from '../src/session/vigilSessionEvents';
import type { MicrophonePcmStreamer } from '../src/services/gatewayClient';
import { installDom, testDouble, testVigilSession, waitFor } from './dom/harness';
import {
  applyStateAction,
  createTestMicFault,
  createVigilBridgeEventContext,
  createVigilClientDouble,
  createVigilMicContext,
} from './dom/sessionHarness';

import { MicrophoneStartCoordinator } from '../src/microphoneStartCoordinator';
import {
  applyVigilMicrophoneStartSettlement,
  runVigilMicrophoneStart,
  type VigilMicrophoneUiState,
} from '../src/vigilCaptureStart';
import {
  MIC_BLOCKED,
  MIC_GONE,
  MIC_MISSING,
  micFaultFrom,
  micFaultOnDeviceChange,
  micFaultOnPermission,
} from '../src/session/actionGate';
import {
  bindMicCaptureFault,
  isMicCaptureLive,
  micFaultAfterChoice,
  micFaultAfterDeviceChange,
  micPermissionAfterCaptureStart,
  reconcileMicDevicesAfterRefresh,
  type VigilDeviceLike,
} from '../src/deviceSelection';
import { vigilMicGate, vigilVoiceChrome } from '../src/voiceChrome';
import type { MicrophoneCaptureFault } from '@voidfab/vulpine-voice-client';

function createRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

type PendingStart = {
  startGen: number;
  manual: boolean;
  promise: ReturnType<typeof runVigilMicrophoneStart>;
  resolve: (ok: boolean) => void;
  reject: (err: Error) => void;
};

type FakeStreamer = {
  id: number;
  faultCb: ((fault: MicrophoneCaptureFault) => void) | null;
  stopped: number;
  onCaptureFault: (cb: (fault: MicrophoneCaptureFault) => void) => void;
  stop: () => void;
};

type TraceHarness = {
  coordinator: MicrophoneStartCoordinator;
  generation: number;
  connected: boolean;
  micFault: string;
  micFaultRef: { current: string };
  setMicFault: (next: string | ((prev: string) => string)) => void;
  permission: 'prompt' | 'granted' | 'denied';
  notices: WireNotices;
  ui: VigilMicrophoneUiState;
  inFlight: PendingStart | null;
  selectedDeviceId: string;
  pinnedPresent: boolean;
  nextStreamerId: number;
  currentStreamer: FakeStreamer | null;
  staleStreamers: FakeStreamer[];
  pendingRefresh: { generation: number; faultBeforeRefresh: string } | null;
};

function createFakeStreamer(id: number): FakeStreamer {
  const streamer: FakeStreamer = {
    id,
    faultCb: null,
    stopped: 0,
    onCaptureFault(cb) {
      streamer.faultCb = cb;
    },
    stop() {
      streamer.stopped += 1;
    },
  };
  return streamer;
}

function currentTraceDevices(h: TraceHarness): VigilDeviceLike[] {
  return h.pinnedPresent
    ? [{ deviceId: 'usb-1', label: 'USB Mic', kind: 'audioinput', readyState: 'live' }]
    : [];
}

function ensureTraceStreamer(h: TraceHarness): FakeStreamer {
  if (h.currentStreamer) return h.currentStreamer;
  const streamer = createFakeStreamer(++h.nextStreamerId);
  h.currentStreamer = streamer;
  bindMicCaptureFault(streamer, {
    isCurrent: () => h.currentStreamer === streamer,
    isActive: () => isMicCaptureLive(h.ui.captureActive, h.coordinator.inFlight),
    selectedDeviceId: () => h.selectedDeviceId,
    permission: () => h.permission,
    apiFault: '',
    stopCaptureForGate: () => stopTraceForGate(h),
    onRetired: (fault) => {
      h.setMicFault(fault);
    },
  });
  return streamer;
}

function currentTraceGate(h: TraceHarness) {
  return vigilMicGate(
    { connected: h.connected, micFault: h.micFault, error: null, wire: readWireNotices(h.notices, 1000, 'Vigil') },
    vigilVoiceChrome({ session: h.connected ? 'idle' : 'connecting' }),
  );
}

function stopTraceForGate(h: TraceHarness) {
  h.coordinator.cancelSuccessor();
  h.generation += 1;
  h.ui = { ...h.ui, captureActive: false, pttActive: false };
  h.currentStreamer?.stop();
}

function beginTraceStart(h: TraceHarness, manual: boolean, retry = false) {
  const gate = currentTraceGate(h);
  if (h.inFlight || h.ui.pttActive) return;
  if (retry ? !gate.retry || h.ui.captureActive : gate.blocked) return;
  ensureTraceStreamer(h);
  const startGen = h.generation;
  let resolve!: (ok: boolean) => void;
  let reject!: (err: Error) => void;
  const promise = runVigilMicrophoneStart({
    coordinator: h.coordinator,
    startGeneration: startGen,
    currentGeneration: () => h.generation,
    start: () => new Promise<boolean>((res, rej) => { resolve = res; reject = rej; }),
  });
  h.inFlight = { startGen, manual, promise, resolve, reject };
}

async function settleTraceStart(h: TraceHarness, roll: number) {
  const active = h.inFlight;
  if (!active) return;
  h.inFlight = null;
  if (roll < 0.45) active.resolve(true);
  else if (roll < 0.6) active.resolve(false);
  else {
    const errName =
      h.permission === 'denied' || roll < 0.75
        ? 'NotAllowedError'
        : roll < 0.88
          ? 'NotFoundError'
          : 'OverconstrainedError';
    active.reject(Object.assign(new Error(errName), { name: errName }));
  }
  const outcome = await active.promise;
  if (active.startGen !== h.generation || outcome.kind === 'refused' || outcome.kind === 'retired') return;
  if (outcome.kind === 'started') {
    const nextPerm = micPermissionAfterCaptureStart(h.permission);
    if (nextPerm === 'granted' || nextPerm === 'prompt' || nextPerm === 'denied') h.permission = nextPerm;
    h.ui = applyVigilMicrophoneStartSettlement(h.ui, outcome, active.manual);
    h.setMicFault('');
  } else if (outcome.kind === 'failed') {
    h.ui = applyVigilMicrophoneStartSettlement(h.ui, outcome, active.manual);
    const raw = micFaultFrom(outcome.name);
    h.setMicFault(h.permission === 'denied' ? micFaultOnPermission(h.permission, raw) : raw);
  } else {
    h.ui = applyVigilMicrophoneStartSettlement(h.ui, outcome, active.manual);
  }
}

function applyTracePermission(h: TraceHarness, roll: number) {
  h.permission = roll < 0.4 ? 'denied' : roll < 0.7 ? 'granted' : 'prompt';
  h.setMicFault((fault) => micFaultOnPermission(h.permission, fault));
  if (h.permission === 'denied') stopTraceForGate(h);
}

function applyTraceDeviceChange(h: TraceHarness, pinnedPresent: boolean) {
  const previousFault = h.micFaultRef.current;
  h.pinnedPresent = pinnedPresent;
  h.setMicFault((fault) => micFaultAfterDeviceChange(fault, h.permission));
  if (!h.pendingRefresh) {
    h.pendingRefresh = { generation: h.generation, faultBeforeRefresh: previousFault };
  }
}

function settleTraceDeviceRefresh(h: TraceHarness) {
  const pending = h.pendingRefresh;
  if (!pending) return;
  h.pendingRefresh = null;
  const reconciled = reconcileMicDevicesAfterRefresh({
    stale: pending.generation !== h.generation,
    active: isMicCaptureLive(h.ui.captureActive, h.coordinator.inFlight),
    devices: currentTraceDevices(h),
    selectedDeviceId: h.selectedDeviceId,
    permission: h.permission,
    faultBeforeRefresh: pending.faultBeforeRefresh,
  });
  if (reconciled.retireCapture) stopTraceForGate(h);
  if (reconciled.nextFault !== null) h.setMicFault(reconciled.nextFault);
}

function applyTraceChooseMic(h: TraceHarness, pickPinned: boolean) {
  if (pickPinned && !h.pinnedPresent) return;
  h.selectedDeviceId = pickPinned ? 'usb-1' : '';
  h.setMicFault(micFaultAfterChoice(h.permission));
  const previous = h.currentStreamer;
  h.currentStreamer = null;
  if (previous) h.staleStreamers.push(previous);
  stopTraceForGate(h);
  previous?.stop();
}

function assertTraceInvariants(h: TraceHarness) {
  const gate = currentTraceGate(h);
  expect(h.micFaultRef.current).toBe(h.micFault);
  if (h.notices.sttFault !== null) {
    expect(gate.blocked).not.toBe('');
    expect(gate.retry).toBe(false);
    expect(h.ui.captureActive).toBe(false);
    expect(h.ui.pttActive).toBe(false);
  }
  if (h.permission === 'denied') {
    expect(h.micFault).toBe(MIC_BLOCKED);
    expect(h.ui.captureActive).toBe(false);
    expect(h.ui.pttActive).toBe(false);
  }
  if (h.micFault === MIC_GONE || h.micFault === MIC_MISSING) {
    expect(h.ui.captureActive).toBe(false);
    expect(h.ui.pttActive).toBe(false);
  }
  if (gate.blocked) {
    expect(h.ui.captureActive).toBe(false);
    expect(h.ui.pttActive).toBe(false);
  }
  if (h.ui.pttActive) expect(h.ui.captureActive).toBe(true);
}

async function runTraceStep(h: TraceHarness, rng: () => number) {
  const action = Math.floor(rng() * 14);
  if (action === 0) beginTraceStart(h, rng() < 0.5, false);
  else if (action === 1) await settleTraceStart(h, rng());
  else if (action === 2) {
    const sess = rng() < 0.5 ? 's1' : 's2';
    h.notices = reduceWireNotices(
      h.notices,
      { type: 'stt_error', sttError: { reason: 'transport_closed', recoverable: rng() < 0.7, session_id: sess } },
      1000,
    );
    stopTraceForGate(h);
  } else if (action === 3) {
    const sess = rng() < 0.5 ? 's1' : 's2';
    h.notices = reduceWireNotices(h.notices, { type: 'stt_recovered', sttRecovered: { session_id: sess } }, 1000);
  } else if (action === 4) applyTracePermission(h, rng());
  else if (action === 5) applyTraceDeviceChange(h, rng() < 0.5);
  else if (action === 6 && (h.ui.pttActive || h.ui.captureActive || h.coordinator.inFlight)) stopTraceForGate(h);
  else if (action === 7) {
    h.connected = !h.connected;
    if (!h.connected) stopTraceForGate(h);
  } else if (action === 8 && h.inFlight) {
    h.coordinator.requestSuccessor('auto_resume');
  } else if (action === 9) {
    beginTraceStart(h, false, true);
  } else if (action === 10) {
    applyTraceChooseMic(h, rng() < 0.5);
  } else if (action === 11 && h.currentStreamer?.faultCb) {
    h.currentStreamer.faultCb({ kind: 'track_ended' });
  } else if (action === 12 && h.staleStreamers.length > 0) {
    const stale = h.staleStreamers.shift()!;
    const before = { fault: h.micFault, active: h.ui.captureActive, gen: h.generation };
    stale.faultCb?.({ kind: 'track_ended' });
    expect({ fault: h.micFault, active: h.ui.captureActive, gen: h.generation }).toEqual(before);
  } else if (action === 13) {
    settleTraceDeviceRefresh(h);
  }
  assertTraceInvariants(h);
}

describe('TLA parity: MicrophoneStartCoordinator + vigilMicGate + stt_error/stt_recovered + stopTalking + permission callbacks', () => {
  test('stt_error arriving mid-flight retires getUserMedia, blocks gate, and suppresses retry', async () => {
    const coordinator = new MicrophoneStartCoordinator();
    let generation = 0;
    let release!: (ok: boolean) => void;
    let notices: WireNotices = initialWireNotices;
    let ui: VigilMicrophoneUiState = {
      phase: 'idle',
      error: null,
      captureError: null,
      captureActive: false,
      pttActive: false,
    };

    const startPromise = runVigilMicrophoneStart({
      coordinator,
      startGeneration: generation,
      currentGeneration: () => generation,
      start: () => new Promise<boolean>((resolve) => { release = resolve; }),
    });
    expect(coordinator.requestSuccessor('audio_reset')).toBe(false);

    notices = reduceWireNotices(
      notices,
      { type: 'stt_error', sttError: { reason: 'transport_closed', recoverable: true, session_id: 's1' } },
      100,
    );
    coordinator.cancelSuccessor();
    generation += 1;

    const gateDuringFault = vigilMicGate(
      { connected: true, micFault: '', error: null, wire: readWireNotices(notices, 100, 'Vigil') },
      vigilVoiceChrome({ session: 'idle' }),
    );
    expect(gateDuringFault.blocked).toContain('Mic refused');
    expect(gateDuringFault.retry).toBe(false);

    release(true);
    const outcome = await startPromise;
    expect(outcome.kind).toBe('retired');
    expect(outcome.successorReason).toBeUndefined();
    ui = applyVigilMicrophoneStartSettlement(ui, outcome, true);
    expect(ui.captureActive).toBe(false);
    expect(ui.pttActive).toBe(false);

    notices = reduceWireNotices(notices, { type: 'stt_recovered', sttRecovered: { session_id: 's2' } }, 200);
    const stillBlocked = vigilMicGate(
      { connected: true, micFault: '', error: null, wire: readWireNotices(notices, 200, 'Vigil') },
      vigilVoiceChrome({ session: 'idle' }),
    );
    expect(stillBlocked.blocked).toContain('Mic refused');
    expect(stillBlocked.retry).toBe(false);

    notices = reduceWireNotices(notices, { type: 'stt_recovered', sttRecovered: { session_id: 's1' } }, 300);
    const recoveredGate = vigilMicGate(
      { connected: true, micFault: '', error: null, wire: readWireNotices(notices, 300, 'Vigil') },
      vigilVoiceChrome({ session: 'idle' }),
    );
    expect(recoveredGate.blocked).toBe('');
    expect(recoveredGate.notices.micCtaEnabled).toBe(true);
  });

  test('dirty/control-only sttBanner fails closed in vigilMicGate and disables retry', () => {
    const gate = vigilMicGate(
      {
        connected: true,
        micFault: MIC_BLOCKED,
        error: null,
        wire: { sttBanner: '\u0007\u001b[31m', micReason: null, waking: null },
      },
      vigilVoiceChrome({ session: 'idle' }),
    );
    expect(gate.blocked).not.toBe('');
    expect(gate.retry).toBe(false);
  });

  test('permission callback transitioning to denied fences in-flight capture and blocks gate; devicechange preserves denied', async () => {
    const coordinator = new MicrophoneStartCoordinator();
    let generation = 0;
    let release!: (ok: boolean) => void;
    let micFault = '';

    const pending = runVigilMicrophoneStart({
      coordinator,
      startGeneration: generation,
      currentGeneration: () => generation,
      start: () => new Promise<boolean>((resolve) => { release = resolve; }),
    });

    micFault = micFaultOnPermission('denied', micFault);
    coordinator.cancelSuccessor();
    generation += 1;
    expect(micFault).toBe(MIC_BLOCKED);

    release(true);
    const outcome = await pending;
    expect(outcome.kind).toBe('retired');
    expect(coordinator.inFlight).toBe(false);

    expect(micFaultOnPermission('granted', MIC_BLOCKED)).toBe('');
    expect(micFaultOnPermission('granted', MIC_MISSING)).toBe(MIC_MISSING);
    expect(micFaultOnPermission('denied', micFaultOnDeviceChange(MIC_MISSING))).toBe(MIC_BLOCKED);
  });

  test('production controllers wire stt_error capture retirement, stale stt_recovered guard, permission stop, chooseMic/refresh guards, permission reconciliation, and MinimalDock retry gate', async () => {
    const noop = () => {};
    let wireNotices: WireNotices = initialWireNotices;
    const wireNoticesRef = { current: wireNotices };
    const listeningActive = { current: true };
    const pttActiveRef = { current: false };
    const captureGeneration = { current: 1 };
    const micFaultRef = { current: '' };
    const micPermissionRef = { current: 'granted' };
    const micDevicesRef = { current: [{ deviceId: 'usb-1', label: 'USB Mic', kind: 'audioinput' }] };
    const micChoiceRef = { current: { deviceId: 'usb-1', deviceLabel: 'USB Mic', inputChannel: 1, rawCapture: false } };
    const autoStarts: string[] = [];
    const answers: string[] = [];
    let micStops = 0;
    let startCalls = 0;
    let micFault = '';
    const client = createVigilClientDouble();
    const makeMic = () => testDouble<MicrophonePcmStreamer>({ stop: () => { micStops += 1; } });
    const gatewayMic: { current: MicrophonePcmStreamer | undefined } = { current: makeMic() };

    const micCtx = createVigilMicContext({
      deps: {
        bridge: { current: client },
        wireNoticesRef,
        answer: (text: string) => { answers.push(text); },
      },
      pttActiveRef,
      listeningActive,
      gatewayMic,
      captureGeneration,
      micChoiceRef,
      micDevicesRef,
      micDevicesEnumeratedRef: { current: true },
      micFaultRef,
      micPermissionRef,
      setMicFault: createTestMicFault(micFaultRef, (v) => {
        micFault = v;
      }),
      startCapture: async () => { startCalls += 1; return true; },
      enumerateDevices: async () => micDevicesRef.current,
    });
    const micCtrl = createVigilMicController(micCtx);

    const eventCtx = createVigilBridgeEventContext({
      client,
      bridge: { current: client },
      player: { current: undefined },
      gatewayMic,
      state: { admittedSessionId: 's1', observedFrom: '' },
      workspaceOverride: '',
      wireNoticesRef,
      setWireNotices: applyStateAction(() => wireNotices, (v) => {
        wireNotices = v;
        wireNoticesRef.current = v;
      }),
      stopCaptureForGate: micCtrl.stopCaptureForGate,
      micFaultRef,
      listeningActive,
      microphoneStarts: micCtx.microphoneStarts,
      setListening: micCtx.setListening,
      setPttActive: micCtx.setPttActive,
      captureGeneration,
      microphoneResumeNotBefore: micCtx.microphoneResumeNotBefore,
      autoStartListening: (reason: string) => { autoStarts.push(reason); },
      holdMicrophone: micCtrl.holdMicrophone,
      sessionConfirmed: { current: true },
      microphoneHeldByRefusal: micCtx.microphoneHeldByRefusal,
    });

    await dispatchVigilBridgeEvent(
      { type: 'stt_error', sttError: { reason: 'transport_closed', recoverable: true, session_id: 's1' } },
      eventCtx,
    );
    expect(listeningActive.current).toBe(false);
    expect(micStops).toBe(1);
    await micCtrl.startListening(false);
    await micCtrl.retryMicrophone();
    expect(startCalls).toBe(0);
    expect(answers.length).toBe(1);

    await dispatchVigilBridgeEvent({ type: 'stt_recovered', sttRecovered: { session_id: 's2' } }, eventCtx);
    expect(wireNoticesRef.current.sttFault).not.toBeNull();
    expect(autoStarts).toEqual([]);

    await dispatchVigilBridgeEvent({ type: 'stt_recovered', sttRecovered: { session_id: 's1' } }, eventCtx);
    expect(wireNoticesRef.current.sttFault).toBeNull();
    expect(autoStarts).toEqual(['stt_recovered']);

    let permState = 'granted';
    let onPermChange: (() => void) | null = null;
    const permStatus: MicPermissionStatusLike = {
      get state() { return permState; },
      addEventListener: (_t, cb) => { onPermChange = cb; },
      removeEventListener: () => { onPermChange = null; },
    };
    listeningActive.current = true;
    const permWatcher = createMicPermissionWatcher({ current: micCtx }, { query: async () => permStatus });
    await Promise.resolve();
    permState = 'denied';
    onPermChange!();
    expect(listeningActive.current).toBe(false);
    expect(micFault).toBe(MIC_BLOCKED);
    expect(micStops).toBe(2);
    permWatcher.dispose();

    micPermissionRef.current = 'denied';
    await micCtrl.startListening(false);
    expect(micPermissionRef.current).toBe('granted');
    expect(micFault).toBe('');
    listeningActive.current = false;
    micPermissionRef.current = 'denied';
    micCtx.deps.current.connectedRef.current = false;
    await micCtrl.retryMicrophone();
    expect(micPermissionRef.current).toBe('granted');
    micCtx.deps.current.connectedRef.current = true;

    const prevMic = makeMic();
    gatewayMic.current = prevMic;
    micPermissionRef.current = 'denied';
    const genBeforeChoice = captureGeneration.current;
    micCtrl.chooseMic({ deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false });
    expect(gatewayMic.current).toBeUndefined();
    expect(captureGeneration.current).toBeGreaterThan(genBeforeChoice);
    expect(micFault).toBe(MIC_BLOCKED);

    micPermissionRef.current = 'granted';
    micFault = '';
    micFaultRef.current = '';
    micChoiceRef.current = { deviceId: 'usb-1', deviceLabel: 'USB Mic', inputChannel: 1, rawCapture: false };
    gatewayMic.current = makeMic();
    listeningActive.current = true;
    let listed: VigilDeviceLike[] = [];
    const devWatcher = createMicDeviceWatcher({ current: micCtx }, {
      enumerateDevices: async () => listed,
      addEventListener: noop,
      removeEventListener: noop,
    });
    await waitFor(() => !listeningActive.current && micFault === MIC_GONE, 500, 'device watcher retires unplugged mic');
    expect(listeningActive.current).toBe(false);
    expect(micFault).toBe(MIC_GONE);
    devWatcher.dispose();

    const dom = await installDom();
    try {
      let retries = 0;
      const baseProps = {
        support: { name: 'Vigil', title: 'Vigil', character: 'operator', face: { base: 'b.png', mouth1: 'm1.png', mouth2: 'm2.png' } },
        chrome: vigilVoiceChrome({ session: 'idle' }),
        dialogLines: [],
        panel: null,
        systemNotice: '',
        openMemory: noop,
        openOperations: noop,
        openTranscript: noop,
        copyTranscript: noop,
      };
      const blockedSession = testVigilSession({
        connected: true,
        micFault: MIC_BLOCKED,
        wire: { sttBanner: 'Speech recognition offline', micReason: 'Mic refused: STT down', waking: null, door: null, read: null, position: null },
        retryMicrophone: async () => { retries += 1; },
      });
      const mounted = await dom.render(React.createElement(MinimalDock, { ...baseProps, session: blockedSession }));
      expect(mounted.host.querySelector('[data-action="retry-microphone"]')).toBeNull();

      const retryableSession = testVigilSession({
        connected: true,
        micFault: MIC_BLOCKED,
        wire: { sttBanner: null, micReason: null, waking: null, door: null, read: null, position: null },
        retryMicrophone: async () => { retries += 1; },
      });
      mounted.rerender(React.createElement(MinimalDock, { ...baseProps, session: retryableSession }));
      await waitFor(
        () => mounted.host.querySelector('[data-action="retry-microphone"]') !== null,
        500,
        'retry-microphone button renders when sttBanner clears',
      );
      const retryBtn = mounted.host.querySelector<HTMLButtonElement>('[data-action="retry-microphone"]');
      expect(retryBtn).not.toBeNull();
      retryBtn!.click();
      await waitFor(() => retries === 1, 500, 'retryMicrophone invoked');
      expect(retries).toBe(1);
    } finally {
      await dom.uninstall();
    }
  });

  test('track_ended races with chooseMic, retryMicrophone, devicechange, and stale replaced streamers preserve all gate invariants', async () => {
    expect(micFaultAfterChoice('denied')).toBe(MIC_BLOCKED);
    expect(micFaultAfterChoice('granted')).toBe('');
    expect(micFaultAfterChoice('')).toBe('');

    let faultCb: ((fault: MicrophoneCaptureFault) => void) | null = null;
    const streamer = { onCaptureFault: (cb: (fault: MicrophoneCaptureFault) => void) => { faultCb = cb; } };
    let current = true;
    let active = true;
    let permission = 'denied';
    let stops = 0;
    const faults: string[] = [];
    bindMicCaptureFault(streamer, {
      isCurrent: () => current,
      isActive: () => active,
      selectedDeviceId: () => 'usb-1',
      permission: () => permission,
      apiFault: '',
      stopCaptureForGate: () => {
        stops += 1;
        active = false;
      },
      onRetired: (fault) => faults.push(fault),
    });
    faultCb!({ kind: 'track_ended' });
    expect(stops).toBe(1);
    expect(faults).toEqual([MIC_BLOCKED]);

    faultCb!({ kind: 'track_ended' });
    expect(stops).toBe(1);

    active = true;
    current = false;
    permission = 'granted';
    faultCb!({ kind: 'track_ended' });
    expect(stops).toBe(1);

    expect(
      reconcileMicDevicesAfterRefresh({
        stale: true,
        active: true,
        devices: [],
        selectedDeviceId: 'usb-2',
        permission: 'granted',
        faultBeforeRefresh: '',
      }),
    ).toEqual({ retireCapture: false, nextFault: null });

    expect(
      reconcileMicDevicesAfterRefresh({
        stale: false,
        active: false,
        devices: [],
        selectedDeviceId: 'usb-1',
        permission: 'granted',
        faultBeforeRefresh: MIC_GONE,
      }),
    ).toEqual({ retireCapture: false, nextFault: MIC_GONE });

    expect(
      reconcileMicDevicesAfterRefresh({
        stale: false,
        active: false,
        devices: [{ deviceId: 'usb-1', label: 'USB Mic', kind: 'audioinput', readyState: 'live' }],
        selectedDeviceId: 'usb-1',
        permission: 'granted',
        faultBeforeRefresh: MIC_GONE,
      }),
    ).toEqual({ retireCapture: false, nextFault: null });

    const coordinator = new MicrophoneStartCoordinator();
    let generation = 0;
    let releaseRetry!: (ok: boolean) => void;
    let micFault = MIC_GONE;
    const micFaultRef = { current: micFault };
    const setMicFault = createTestMicFault(micFaultRef, (next) => {
      micFault = next;
    });
    let retryCb: ((fault: MicrophoneCaptureFault) => void) | null = null;
    bindMicCaptureFault(
      { onCaptureFault: (cb) => { retryCb = cb; } },
      {
        isCurrent: () => true,
        isActive: () => isMicCaptureLive(false, coordinator.inFlight),
        selectedDeviceId: () => 'usb-1',
        permission: () => 'granted',
        apiFault: '',
        stopCaptureForGate: () => {
          coordinator.cancelSuccessor();
          generation += 1;
        },
        onRetired: (fault) => setMicFault(fault),
      },
    );
    const retryPromise = runVigilMicrophoneStart({
      coordinator,
      startGeneration: generation,
      currentGeneration: () => generation,
      start: () => new Promise<boolean>((resolve) => { releaseRetry = resolve; }),
    });
    retryCb!({ kind: 'track_ended' });
    expect(micFaultRef.current).toBe(MIC_GONE);
    releaseRetry(true);
    const retryOutcome = await retryPromise;
    expect(retryOutcome.kind).toBe('retired');
    expect(micFault).toBe(MIC_GONE);
  });

  test('proven retryMicrophone/startListening capture reconciles stale denied permission so devicechange/chooseMic never re-assert MIC_BLOCKED (Safari/WebKit TLA parity)', async () => {
    expect(micPermissionAfterCaptureStart('denied')).toBe('granted');
    expect(micPermissionAfterCaptureStart('granted')).toBe('granted');
    expect(micPermissionAfterCaptureStart('prompt')).toBe('prompt');
    expect(micPermissionAfterCaptureStart('')).toBe('');

    const coordinator = new MicrophoneStartCoordinator();
    let generation = 0;
    let permission = 'denied';
    let micFault = MIC_BLOCKED;
    const micFaultRef = { current: micFault };
    const setMicFault = createTestMicFault(micFaultRef, (next) => {
      micFault = next;
    });

    const failedOutcome = await runVigilMicrophoneStart({
      coordinator,
      startGeneration: generation,
      currentGeneration: () => generation,
      start: async () => {
        throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
      },
    });
    expect(failedOutcome.kind).toBe('failed');
    expect(permission).toBe('denied');
    expect(micFaultAfterDeviceChange(micFault, permission)).toBe(MIC_BLOCKED);
    expect(micFaultAfterChoice(permission)).toBe(MIC_BLOCKED);

    const startedOutcome = await runVigilMicrophoneStart({
      coordinator,
      startGeneration: generation,
      currentGeneration: () => generation,
      start: async () => true,
    });
    expect(startedOutcome.kind).toBe('started');
    permission = micPermissionAfterCaptureStart(permission);
    setMicFault('');
    expect(permission).toBe('granted');
    expect(micFault).toBe('');

    setMicFault((fault) => micFaultAfterDeviceChange(fault, permission));
    expect(micFault).toBe('');
    expect(
      reconcileMicDevicesAfterRefresh({
        stale: false,
        active: true,
        devices: [],
        selectedDeviceId: 'usb-1',
        permission,
        faultBeforeRefresh: '',
      }),
    ).toEqual({ retireCapture: true, nextFault: MIC_GONE });
    setMicFault(micFaultAfterChoice(permission));
    expect(micFault).toBe('');
  });

  test('randomized interleaved trace parity preserves all mic-gate/STT/permission/track_ended/chooseMic/devicechange invariants', async () => {
    const rng = createRng(0x5eed2026);
    const micFaultRef = { current: '' };
    const harness: TraceHarness = {
      coordinator: new MicrophoneStartCoordinator(),
      generation: 0,
      connected: true,
      micFault: '',
      micFaultRef,
      setMicFault: () => {},
      permission: 'prompt',
      notices: initialWireNotices,
      ui: { phase: 'idle', error: null, captureError: null, captureActive: false, pttActive: false },
      inFlight: null,
      selectedDeviceId: '',
      pinnedPresent: true,
      nextStreamerId: 0,
      currentStreamer: null,
      staleStreamers: [],
      pendingRefresh: null,
    };
    harness.setMicFault = createTestMicFault(micFaultRef, (next) => {
      harness.micFault = next;
    });
    for (let step = 0; step < 500; step += 1) {
      await runTraceStep(harness, rng);
    }
  });
});
