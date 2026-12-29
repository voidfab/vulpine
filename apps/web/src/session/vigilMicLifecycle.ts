import { useCallback, useEffect, useRef, useState } from 'react';
import { sttFaultBanner, sttFaultMicReason, type SttFault, type WireNotices } from '@voidfab/vulpine-voice-ui-state';
import {
  bindMicCaptureFault,
  canConfirmDeviceChoice,
  createMicFaultSetter,
  isMicCaptureLive,
  micFaultAfterChoice,
  micFaultAfterDeviceChange,
  micPermissionAfterCaptureStart,
  reconcileMicDevicesAfterRefresh,
} from '../deviceSelection';
import { cleanDisplayText } from '../displaySanitize';
import { MicrophoneStartCoordinator } from '../microphoneStartCoordinator';
import { MicrophonePcmStreamer, type RustVoiceGatewayClient, type StreamingAudioPlayer, type VigilPhase } from '../services/gatewayClient';
import { applyVigilMicrophoneStartSettlement, runVigilMicrophoneStart } from '../vigilCaptureStart';
import { MIC_READY, micFaultFrom, micFaultOnPermission, microphoneApiFault } from './actionGate';
import { createMicrophoneTimerController, type MicrophoneTimerController } from './gatewaySignals';
import { loadMicChoice, micChoiceDefaults, micStreamerOptions, saveMicChoice, type MicChoice, type MicDevice } from './micChoice';
import type { TranscriptLine } from './useVigilSession';
import type { VigilDiagnosticData } from './vigilSessionEvents';

type RefBox<T> = { current: T };
type StateSetter<T> = (value: T | ((prev: T) => T)) => void;
type MicAudioFrame = Parameters<Parameters<MicrophonePcmStreamer['onAudioFrame']>[0]>[0];

function viewerStorage(): Storage | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    return window.localStorage;
  } catch {
    // REASON: sandboxed or private context may deny localStorage access
    return undefined;
  }
}

function browserMediaDevices(): MediaDevices | undefined {
  if (typeof navigator === 'undefined') return undefined;
  try {
    return navigator.mediaDevices;
  } catch {
    // REASON: restricted runtime may throw when probing navigator.mediaDevices
    return undefined;
  }
}

function browserPermissions(): MicPermissionWatcherSource | undefined {
  if (typeof navigator === 'undefined') return undefined;
  try {
    return navigator.permissions;
  } catch {
    // REASON: restricted runtime may throw when probing navigator.permissions
    return undefined;
  }
}

function safeStopMic(mic: { stop: () => void } | undefined): void {
  if (!mic) return;
  try {
    mic.stop();
  } catch {
    // REASON: closed audio context or revoked track during stop must not abort gate/teardown
  }
}

function clampInputLevel(level: number): number {
  return Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
}

function sanitizeMicText(text: string, fallback = ''): string {
  const cleaned = cleanDisplayText(text);
  return cleaned || (text ? fallback : '');
}

function sanitizeOptionalError(error: string | null): string | null {
  return error === null ? null : sanitizeMicText(error, 'Microphone capture failed');
}

function parseEnumeratedAudioInput(entry: unknown): MicDevice | null {
  if (typeof entry !== 'object' || entry === null) return null;
  try {
    if (Reflect.get(entry, 'kind') !== 'audioinput') return null;
    const deviceId = Reflect.get(entry, 'deviceId');
    if (typeof deviceId !== 'string') return null;
    const rawLabel = Reflect.get(entry, 'label');
    const label = typeof rawLabel === 'string' ? cleanDisplayText(rawLabel) : '';
    return { deviceId, label, kind: 'audioinput' };
  } catch {
    // REASON: hostile device entry with throwing getters is skipped cleanly
    return null;
  }
}

function normalizeEnumeratedAudioInputs(listed: unknown): MicDevice[] | null {
  if (!Array.isArray(listed)) return null;
  const inputs: MicDevice[] = [];
  for (const entry of listed) {
    const parsed = parseEnumeratedAudioInput(entry);
    if (parsed) inputs.push(parsed);
  }
  return inputs;
}

function unlockAudioAndPlayCallCue(deps: VigilMicLifecycleDeps): void {
  try {
    deps.player.current?.unlock();
  } catch {
    // REASON: audio output unlock failure must not block microphone capture start
  }
  try {
    deps.sfx.unlock();
  } catch {
    // REASON: sfx unlock failure must not block microphone capture start
  }
  if (deps.phaseRef.current !== 'idle') return;
  try {
    void Promise.resolve(deps.sfx.play('vigil_call')).catch(() => {
      // REASON: autoplay rejection on call cue must not leak an unhandled rejection
    });
  } catch {
    // REASON: synchronous sfx.play failure must not block microphone capture start
  }
}

export function sttFaultBlockLine(fault: SttFault | null): string {
  if (!fault) return '';
  return sttFaultMicReason(fault) ?? sttFaultBanner(fault, 'Vigil');
}

export function useDisposableController<T extends { dispose: () => void }>(factory: () => T): { current: T | null } {
  const factoryRef = useRef(factory);
  factoryRef.current = factory;
  const controllerRef = useRef<T | null>(null);
  useEffect(() => {
    const controller = factoryRef.current();
    controllerRef.current = controller;
    return () => {
      try {
        controller.dispose();
      } catch {
        // REASON: throwing controller teardown must not abort React unmount or leave stale refs
      } finally {
        if (controllerRef.current === controller) controllerRef.current = null;
      }
    };
  }, []);
  return controllerRef;
}

export type VigilMicLifecycleDeps = {
  initialAutoMicEnabled: boolean;
  bridge: RefBox<RustVoiceGatewayClient | undefined>;
  player: RefBox<StreamingAudioPlayer | undefined>;
  phaseRef: RefBox<VigilPhase>;
  wireNoticesRef: RefBox<WireNotices>;
  connectedRef: RefBox<boolean>;
  now: () => string;
  setTranscript: StateSetter<TranscriptLine[]>;
  answer: (text: string) => void;
  sfx: { unlock: () => void; play: (name: 'vigil_call') => Promise<void> };
};

type MicRefBag = {
  autoMicEnabledRef: RefBox<boolean>;
  pttActiveRef: RefBox<boolean>;
  listeningActive: RefBox<boolean>;
  gatewayMic: RefBox<MicrophonePcmStreamer | undefined>;
  microphoneResumeNotBefore: RefBox<number>;
  autoResumeListeningAfterSwitch: RefBox<boolean>;
  microphoneHeldByRefusal: RefBox<boolean>;
  microphoneStarts: RefBox<MicrophoneStartCoordinator>;
  captureGeneration: RefBox<number>;
  deviceRefreshSeq?: RefBox<number>;
  micChoiceRef: RefBox<MicChoice>;
  micDevicesRef: RefBox<MicDevice[]>;
  micDevicesEnumeratedRef: RefBox<boolean>;
  micStartFaultRef: RefBox<string>;
  micFaultRef: RefBox<string>;
  micPermissionRef: RefBox<string>;
};

export type VigilMicControllerContext = MicRefBag & {
  deps: RefBox<VigilMicLifecycleDeps>;
  microphoneTimers: RefBox<MicrophoneTimerController | null>;
  micApiFault: string;
  setAutoMicEnabled: StateSetter<boolean>;
  setInputLevel: StateSetter<number>;
  setMicCaptureError: StateSetter<string | null>;
  setSttStatus: StateSetter<string>;
  setPttActive: StateSetter<boolean>;
  setListening: (live: boolean) => void;
  setMicChoice: StateSetter<MicChoice>;
  setMicDevices: StateSetter<MicDevice[]>;
  setMicFault: ReturnType<typeof createMicFaultSetter>;
  startCapture?: (manualMode: boolean) => Promise<boolean>;
  enumerateDevices?: () => Promise<readonly MicDevice[]>;
  storage?: Storage | undefined;
};

type MicInternalContext = VigilMicControllerContext;
type RefreshOptions = {
  enumerate?: () => Promise<readonly MicDevice[]>;
  isLive?: () => boolean;
};

function stopCaptureForGate(ctx: MicInternalContext): void {
  ctx.microphoneStarts.current.cancelSuccessor();
  ctx.microphoneTimers.current?.cancelAll();
  ctx.setListening(false);
  ctx.setPttActive(false);
  ctx.captureGeneration.current += 1;
  safeStopMic(ctx.gatewayMic.current);
}

function holdMicrophone(ctx: MicInternalContext, traceEvent: string, data: VigilDiagnosticData, status: string): void {
  ctx.deps.current.bridge.current?.trace(traceEvent, data);
  ctx.microphoneHeldByRefusal.current = true;
  stopCaptureForGate(ctx);
  ctx.setSttStatus(sanitizeMicText(status));
}

function resolveDeviceEnumerator(
  ctx: MicInternalContext,
  options?: RefreshOptions,
): (() => Promise<readonly MicDevice[]>) | null {
  const explicit = options?.enumerate ?? ctx.enumerateDevices;
  if (explicit) return explicit;
  const mediaDevices = browserMediaDevices();
  return mediaDevices?.enumerateDevices ? () => mediaDevices.enumerateDevices() : null;
}

function isRefreshStillCurrent(
  ctx: MicInternalContext,
  generation: number,
  seq: number,
  options?: RefreshOptions,
): boolean {
  if (options?.isLive && !options.isLive()) return false;
  if (ctx.deviceRefreshSeq && seq !== ctx.deviceRefreshSeq.current) return false;
  return generation === ctx.captureGeneration.current;
}

async function refreshMicDevicesApplied(
  ctx: MicInternalContext,
  generation = ctx.captureGeneration.current,
  options?: RefreshOptions,
): Promise<boolean> {
  const seq = ctx.deviceRefreshSeq ? ++ctx.deviceRefreshSeq.current : 0;
  const enumerate = resolveDeviceEnumerator(ctx, options);
  if (!enumerate) return false;
  try {
    const listed = await enumerate();
    if (!isRefreshStillCurrent(ctx, generation, seq, options)) return false;
    const inputs = normalizeEnumeratedAudioInputs(listed);
    if (!inputs) return false;
    ctx.setMicDevices(inputs);
    return true;
  } catch {
    // REASON: unavailable mediaDevices listing falls back to the system default input
    return false;
  }
}

async function refreshMicDevices(ctx: MicInternalContext, generation = ctx.captureGeneration.current): Promise<void> {
  await refreshMicDevicesApplied(ctx, generation);
}

function scheduleMicSuccessor(
  ctx: MicInternalContext,
  outcome: { successorReason?: string | null; successorEpoch?: number },
): void {
  if (!outcome.successorReason) return;
  const successorReason = outcome.successorReason;
  const successorEpoch = outcome.successorEpoch ?? ctx.microphoneStarts.current.epoch;
  if (!ctx.microphoneStarts.current.isSuccessorCurrent(successorEpoch)) return;
  queueMicrotask(() => {
    if (!ctx.microphoneStarts.current.isSuccessorCurrent(successorEpoch)) return;
    autoStartListening(ctx, successorReason);
  });
}

function forwardStreamerAudioFrame(ctx: MicInternalContext, data: MicAudioFrame): void {
  const bridge = ctx.deps.current.bridge.current;
  bridge?.trace('gateway_audio_frame_sent', {
    chunksSent: data.chunksSent,
    samples: data.samples,
    level: clampInputLevel(data.level),
    mode: data.mode,
  });
  const playbackReference = ctx.deps.current.player.current?.getPlaybackReference(
    data.float32.length,
    24_000,
    data.capturedAtPerformanceMs,
  ) ?? {
    active: false,
    echoRisk: false,
    turnId: null,
    playbackId: null,
    samples: new Float32Array(),
  };
  bridge?.sendMicrophoneAudioFrame(data, { ...playbackReference });
}

function bindStreamerCallbacks(ctx: MicInternalContext, streamer: MicrophonePcmStreamer): void {
  const isCurrent = () => ctx.gatewayMic.current === streamer;
  bindMicCaptureFault(streamer, {
    isCurrent,
    isActive: () => isMicCaptureLive(ctx.listeningActive.current, ctx.microphoneStarts.current.inFlight),
    selectedDeviceId: () => ctx.micChoiceRef.current.deviceId,
    permission: () => ctx.micPermissionRef.current,
    apiFault: ctx.micApiFault,
    stopCaptureForGate: () => stopCaptureForGate(ctx),
    onRetired: (fault, _effectiveFault, deviceId) => {
      ctx.setInputLevel(0);
      ctx.setMicFault(fault);
      ctx.deps.current.bridge.current?.trace('gateway_mic_track_ended', { reason: 'track_ended', deviceId });
      void refreshMicDevices(ctx);
    },
  });
  streamer.onLevel((level) => {
    if (!isCurrent()) return;
    ctx.setInputLevel(clampInputLevel(level));
  });
  streamer.onStatus((status) => {
    if (!isCurrent()) return;
    const clean = sanitizeMicText(status);
    ctx.setSttStatus(clean);
    ctx.deps.current.bridge.current?.trace('gateway_mic_status', { status: clean });
  });
  streamer.onAudioFrame((data) => {
    if (!isCurrent()) return;
    forwardStreamerAudioFrame(ctx, data);
  });
}

async function startCapture(ctx: MicInternalContext, manualMode: boolean): Promise<boolean> {
  if (ctx.startCapture) return ctx.startCapture(manualMode);
  if (!ctx.gatewayMic.current) {
    const options = micStreamerOptions(ctx.micChoiceRef.current, ctx.micDevicesRef.current);
    ctx.deps.current.bridge.current?.trace('gateway_mic_choice', { ...options, deviceLabel: ctx.micChoiceRef.current.deviceLabel });
    const streamer = new MicrophonePcmStreamer(options);
    ctx.gatewayMic.current = streamer;
    bindStreamerCallbacks(ctx, streamer);
  }
  ctx.deps.current.bridge.current?.trace('gateway_mic_start_attempt', { manualMode });
  return ctx.gatewayMic.current.start(manualMode);
}

function applyFailedListeningStart(
  ctx: MicInternalContext,
  captureError: string | null,
  name: string | undefined,
  manualMode: boolean,
): void {
  const cleanError = sanitizeOptionalError(captureError);
  ctx.setMicCaptureError(cleanError);
  ctx.setListening(false);
  ctx.setPttActive(false);
  ctx.setMicFault(micFaultFrom(name));
  if (cleanError) {
    ctx.deps.current.bridge.current?.trace('gateway_mic_start_failed', { manualMode, error: cleanError });
    ctx.setSttStatus(cleanError);
  }
}

function applySucceededListeningStart(
  ctx: MicInternalContext,
  captureActive: boolean,
  pttActive: boolean,
  startGeneration: number,
): void {
  ctx.setListening(captureActive);
  ctx.setPttActive(pttActive);
  if (!captureActive) return;
  ctx.micPermissionRef.current = micPermissionAfterCaptureStart(ctx.micPermissionRef.current);
  ctx.setMicCaptureError(null);
  ctx.setMicFault('');
  void refreshMicDevices(ctx, startGeneration);
  ctx.setSttStatus('Rust Voice Gateway mic streaming');
}

/** Physical capture settles only its own fault and controls, never Gateway semantic phase/error. */
function settleListeningStart(
  ctx: MicInternalContext,
  outcome: Awaited<ReturnType<typeof runVigilMicrophoneStart>>,
  manualMode: boolean,
  startGeneration: number,
): void {
  const settled = applyVigilMicrophoneStartSettlement(
    {
      phase: ctx.deps.current.phaseRef.current,
      error: null,
      captureError: null,
      captureActive: ctx.listeningActive.current,
      pttActive: ctx.pttActiveRef.current,
    },
    outcome,
    manualMode,
  );
  // Also fence the caller's await-to-settlement gap, not just the coordinator's start.
  const canSettle = startGeneration === ctx.captureGeneration.current && outcome.kind !== 'refused' && outcome.kind !== 'retired';
  if (canSettle) {
    if (outcome.kind === 'failed') {
      applyFailedListeningStart(ctx, settled.captureError, outcome.name, manualMode);
    } else {
      applySucceededListeningStart(ctx, settled.captureActive, settled.pttActive, startGeneration);
    }
  }
  scheduleMicSuccessor(ctx, outcome);
}

function shouldSkipStartListening(ctx: MicInternalContext, manualMode: boolean): boolean {
  if (ctx.microphoneHeldByRefusal.current) return true;
  if (sttFaultBlockLine(ctx.deps.current.wireNoticesRef.current.sttFault)) return true;
  return manualMode ? ctx.pttActiveRef.current : ctx.listeningActive.current;
}

async function startListening(ctx: MicInternalContext, manualMode = false): Promise<void> {
  if (shouldSkipStartListening(ctx, manualMode)) return;
  unlockAudioAndPlayCallCue(ctx.deps.current);
  ctx.deps.current.setTranscript((t) => [
    ...t,
    { speaker: 'System', text: manualMode ? 'PTT open. Speak, then release or send.' : 'Listening. Speak; a pause sends it.', at: ctx.deps.current.now() },
  ]);
  const startGeneration = ctx.captureGeneration.current;
  const outcome = await runVigilMicrophoneStart({
    coordinator: ctx.microphoneStarts.current,
    startGeneration,
    currentGeneration: () => ctx.captureGeneration.current,
    prepare: async () => {
      // Discovery is owned by the coordinated generation, before construction.
      if (!ctx.gatewayMic.current && !ctx.micDevicesRef.current.some((device) => device.label)) {
        await refreshMicDevices(ctx, startGeneration);
      }
    },
    start: () => startCapture(ctx, manualMode),
    cancelledAfterStart: () => {
      const scheduledEpoch = ctx.microphoneStarts.current.epoch;
      if (
        !ctx.microphoneTimers.current?.scheduleResumeUntil(ctx.microphoneResumeNotBefore.current, () => {
          if (!ctx.microphoneStarts.current.isSuccessorCurrent(scheduledEpoch)) return;
          autoStartListening(ctx, 'cancelled_start_drain');
        })
      ) {
        return false;
      }
      ctx.captureGeneration.current += 1;
      safeStopMic(ctx.gatewayMic.current);
      return true;
    },
  });
  settleListeningStart(ctx, outcome, manualMode, startGeneration);
}

function canAutoStartListening(ctx: MicInternalContext): boolean {
  if (ctx.microphoneHeldByRefusal.current) return false;
  if (sttFaultBlockLine(ctx.deps.current.wireNoticesRef.current.sttFault)) return false;
  if (ctx.micFaultRef.current) return false;
  return ctx.autoMicEnabledRef.current && !ctx.listeningActive.current;
}

function autoStartListening(ctx: MicInternalContext, reason: string): void {
  if (!canAutoStartListening(ctx)) return;
  if (!ctx.microphoneStarts.current.requestSuccessor(reason)) return;
  const scheduledEpoch = ctx.microphoneStarts.current.epoch;
  const delayed = ctx.microphoneTimers.current?.scheduleResumeUntil(ctx.microphoneResumeNotBefore.current, () => {
    if (!ctx.microphoneStarts.current.isSuccessorCurrent(scheduledEpoch)) return;
    autoStartListening(ctx, reason);
  });
  if (delayed) return;
  ctx.deps.current.bridge.current?.trace('auto_mic_start', { reason });
  void startListening(ctx, false);
}

function retryBlockReason(ctx: MicInternalContext): string {
  return ctx.micApiFault || sttFaultBlockLine(ctx.deps.current.wireNoticesRef.current.sttFault);
}

function shouldRetryViaAutoListening(ctx: MicInternalContext): boolean {
  return ctx.deps.current.connectedRef.current && ctx.autoMicEnabledRef.current && !ctx.microphoneHeldByRefusal.current;
}

function settleRetryProbe(
  ctx: MicInternalContext,
  outcome: Awaited<ReturnType<typeof runVigilMicrophoneStart>>,
  startGeneration: number,
): void {
  if (startGeneration !== ctx.captureGeneration.current) return;
  if (outcome.kind === 'failed') {
    const cleanError = sanitizeMicText(outcome.error, 'Microphone capture failed');
    ctx.setMicCaptureError(cleanError);
    ctx.setMicFault(micFaultFrom(outcome.name));
    ctx.setSttStatus(cleanError);
    ctx.deps.current.bridge.current?.trace('ui_mic_retry_failed', { name: outcome.name ?? null });
    return;
  }
  if (outcome.kind === 'started') {
    ctx.captureGeneration.current += 1;
    safeStopMic(ctx.gatewayMic.current);
    ctx.setMicCaptureError(null);
    ctx.setMicFault('');
    ctx.setSttStatus(MIC_READY);
    ctx.micPermissionRef.current = micPermissionAfterCaptureStart(ctx.micPermissionRef.current);
  }
}

async function retryMicrophone(ctx: MicInternalContext): Promise<void> {
  const blocked = retryBlockReason(ctx);
  if (blocked) {
    ctx.deps.current.answer(blocked);
    return;
  }
  if (isMicCaptureLive(ctx.listeningActive.current, ctx.microphoneStarts.current.inFlight)) return;
  ctx.deps.current.bridge.current?.trace('ui_mic_retry', { fault: ctx.micStartFaultRef.current });
  if (shouldRetryViaAutoListening(ctx)) {
    await startListening(ctx, false);
    return;
  }
  const startGeneration = ctx.captureGeneration.current;
  const outcome = await runVigilMicrophoneStart({
    coordinator: ctx.microphoneStarts.current,
    startGeneration,
    currentGeneration: () => ctx.captureGeneration.current,
    start: () => startCapture(ctx, false),
  });
  settleRetryProbe(ctx, outcome, startGeneration);
  scheduleMicSuccessor(ctx, outcome);
}

function isRejectedMicChoice(ctx: MicInternalContext, next: MicChoice): boolean {
  return (
    next.deviceId !== '' &&
    ctx.micDevicesEnumeratedRef.current &&
    !canConfirmDeviceChoice(ctx.micDevicesRef.current, 'audioinput', next.deviceId)
  );
}

function chooseMic(ctx: MicInternalContext, next: MicChoice): void {
  if (isRejectedMicChoice(ctx, next)) return;
  const sanitized: MicChoice = { ...next, deviceLabel: cleanDisplayText(next.deviceLabel) };
  ctx.setMicChoice(sanitized);
  saveMicChoice(ctx.storage !== undefined ? ctx.storage : viewerStorage(), sanitized);
  ctx.setMicFault(micFaultAfterChoice(ctx.micPermissionRef.current));
  ctx.deps.current.bridge.current?.trace('ui_mic_choice_changed', {
    deviceId: sanitized.deviceId,
    deviceLabel: sanitized.deviceLabel,
    inputChannel: sanitized.inputChannel,
    rawCapture: sanitized.rawCapture,
  });
  const wasListening = isMicCaptureLive(ctx.listeningActive.current, ctx.microphoneStarts.current.inFlight);
  const previousMic = ctx.gatewayMic.current;
  ctx.gatewayMic.current = undefined;
  stopCaptureForGate(ctx);
  safeStopMic(previousMic);
  ctx.setInputLevel(0);
  if (wasListening && !ctx.autoResumeListeningAfterSwitch.current) autoStartListening(ctx, 'ui_mic_choice_changed');
}

function toggleAutoMic(ctx: MicInternalContext): void {
  const enabled = !ctx.autoMicEnabledRef.current;
  ctx.setAutoMicEnabled(enabled);
  ctx.deps.current.bridge.current?.trace('ui_auto_mic_changed', { enabled });
  if (enabled) {
    autoStartListening(ctx, 'ui_auto_mic_enabled');
    return;
  }
  stopCaptureForGate(ctx);
  ctx.setSttStatus('Automatic microphone disabled');
}

export function createVigilMicController(ctx: VigilMicControllerContext) {
  return {
    stopCaptureForGate: () => stopCaptureForGate(ctx),
    holdMicrophone: (traceEvent: string, data: VigilDiagnosticData, status: string) =>
      holdMicrophone(ctx, traceEvent, data, status),
    refreshMicDevices: (generation?: number) => refreshMicDevices(ctx, generation),
    settleListeningStart: (
      outcome: Awaited<ReturnType<typeof runVigilMicrophoneStart>>,
      manualMode: boolean,
      startGeneration: number,
    ) => settleListeningStart(ctx, outcome, manualMode, startGeneration),
    startListening: (manualMode = false) => startListening(ctx, manualMode),
    autoStartListening: (reason: string) => autoStartListening(ctx, reason),
    retryMicrophone: () => retryMicrophone(ctx),
    chooseMic: (next: MicChoice) => chooseMic(ctx, next),
    toggleAutoMic: () => toggleAutoMic(ctx),
  };
}

export type MicDeviceWatcherSource = {
  enumerateDevices?: () => Promise<readonly MicDevice[]>;
  addEventListener?: (type: 'devicechange', listener: () => void) => void;
  removeEventListener?: (type: 'devicechange', listener: () => void) => void;
};

function safeDeviceChangeListener(
  devices: MicDeviceWatcherSource | undefined,
  action: 'add' | 'remove',
  listener: () => void,
): void {
  try {
    if (action === 'add') devices?.addEventListener?.('devicechange', listener);
    else devices?.removeEventListener?.('devicechange', listener);
  } catch {
    // REASON: restricted mediaDevices event target must not break watcher setup or unmount
  }
}

function applyReconciledMicDevices(ctx: MicInternalContext, faultBeforeRefresh: string): void {
  ctx.micDevicesEnumeratedRef.current = true;
  const reconciled = reconcileMicDevicesAfterRefresh({
    stale: false,
    active: isMicCaptureLive(ctx.listeningActive.current, ctx.microphoneStarts.current.inFlight),
    devices: ctx.micDevicesRef.current,
    selectedDeviceId: ctx.micChoiceRef.current.deviceId,
    permission: ctx.micPermissionRef.current,
    faultBeforeRefresh,
  });
  if (reconciled.retireCapture) stopCaptureForGate(ctx);
  if (reconciled.nextFault !== null) ctx.setMicFault(reconciled.nextFault);
}

export function createMicDeviceWatcher(
  ctxRef: RefBox<MicInternalContext>,
  devices: MicDeviceWatcherSource | undefined = browserMediaDevices(),
): { refresh: (faultBeforeRefresh?: string) => Promise<boolean>; dispose: () => void } {
  const enumerate = devices?.enumerateDevices ? () => devices.enumerateDevices!() : undefined;
  if (!enumerate && !ctxRef.current.enumerateDevices) {
    return { refresh: async () => false, dispose: () => {} };
  }
  let live = true;
  let watcherSeq = 0;
  let pendingFaultBeforeRefresh = '';
  let pendingRefreshGeneration = -1;

  const resetPending = () => {
    pendingFaultBeforeRefresh = '';
    pendingRefreshGeneration = -1;
  };

  const recordPendingFault = (generation: number, faultBeforeRefresh: string) => {
    if (pendingRefreshGeneration !== generation) {
      pendingFaultBeforeRefresh = '';
      pendingRefreshGeneration = generation;
    }
    if (faultBeforeRefresh) pendingFaultBeforeRefresh = faultBeforeRefresh;
  };

  const refresh = async (faultBeforeRefresh = ''): Promise<boolean> => {
    if (!live) return false;
    const ctx = ctxRef.current;
    const generation = ctx.captureGeneration.current;
    const seq = ++watcherSeq;
    recordPendingFault(generation, faultBeforeRefresh);
    const applied = await refreshMicDevicesApplied(ctx, generation, {
      enumerate,
      isLive: () => live && seq === watcherSeq,
    });
    if (!live || seq !== watcherSeq) return false;
    const currentCtx = ctxRef.current;
    if (!applied || generation !== currentCtx.captureGeneration.current) {
      resetPending();
      return false;
    }
    const effectiveFaultBeforeRefresh = pendingFaultBeforeRefresh;
    resetPending();
    applyReconciledMicDevices(currentCtx, effectiveFaultBeforeRefresh);
    return true;
  };

  const changed = () => {
    if (!live) return;
    const ctx = ctxRef.current;
    const previousFault = ctx.micFaultRef.current;
    ctx.setMicFault((fault) => micFaultAfterDeviceChange(fault, ctx.micPermissionRef.current));
    void refresh(previousFault);
  };

  void refresh();
  safeDeviceChangeListener(devices, 'add', changed);
  return {
    refresh,
    dispose: () => {
      if (!live) return;
      live = false;
      watcherSeq += 1;
      resetPending();
      safeDeviceChangeListener(devices, 'remove', changed);
    },
  };
}

function useMicDeviceWatcher(ctxRef: RefBox<MicInternalContext>): void {
  useEffect(() => {
    const watcher = createMicDeviceWatcher(ctxRef);
    return () => watcher.dispose();
  }, [ctxRef]);
}

export type MicPermissionStatusLike = {
  readonly state: string;
  addEventListener?: (type: 'change', listener: () => void) => void;
  removeEventListener?: (type: 'change', listener: () => void) => void;
};

export type MicPermissionWatcherSource = {
  query?: (descriptor: PermissionDescriptor) => Promise<MicPermissionStatusLike>;
};

function readPermissionState(status: MicPermissionStatusLike | null): string | null {
  try {
    const state = status?.state;
    return typeof state === 'string' && state.length > 0 ? state : null;
  } catch {
    // REASON: hostile or revoked PermissionStatus getter must not break mic watcher
    return null;
  }
}

export function createMicPermissionWatcher(
  ctxRef: RefBox<MicInternalContext>,
  permissions: MicPermissionWatcherSource | undefined = browserPermissions(),
): { dispose: () => void } {
  if (!permissions?.query) return { dispose: () => {} };
  let status: MicPermissionStatusLike | null = null;
  let attached = false;
  let live = true;
  const sync = () => {
    if (!live) return;
    const state = readPermissionState(status);
    if (!state) return;
    const ctx = ctxRef.current;
    ctx.micPermissionRef.current = state;
    ctx.setMicFault((fault) => micFaultOnPermission(state, fault));
    if (live && state === 'denied') stopCaptureForGate(ctx);
  };
  try {
    // SAFETY: microphone is a standard Permissions API descriptor not always in TS lib
    permissions.query({ name: 'microphone' as PermissionName }).then((found) => {
      if (!live || !found) return;
      status = found;
      sync();
      if (!live) {
        status = null;
        return;
      }
      found.addEventListener?.('change', sync);
      attached = true;
    }).catch(() => {
      // REASON: unsupported microphone permission query is handled on capture start
    });
  } catch {
    // REASON: synchronous Permissions API throw is handled on capture start
  }
  return {
    dispose: () => {
      if (!live) return;
      live = false;
      const toDetach = attached ? status : null;
      attached = false;
      status = null;
      try {
        toDetach?.removeEventListener?.('change', sync);
      } catch {
        // REASON: throwing removeEventListener on teardown must not abort unmount
      }
    },
  };
}

function useMicPermissionWatcher(ctxRef: RefBox<MicInternalContext>): void {
  useEffect(() => {
    const watcher = createMicPermissionWatcher(ctxRef);
    return () => watcher.dispose();
  }, [ctxRef]);
}

function createMicRefBag(initialAutoMicEnabled: boolean, micChoice: MicChoice, micStartFault: string, micFault: string): MicRefBag {
  return {
    autoMicEnabledRef: { current: initialAutoMicEnabled },
    pttActiveRef: { current: false },
    listeningActive: { current: false },
    gatewayMic: { current: undefined },
    microphoneResumeNotBefore: { current: 0 },
    autoResumeListeningAfterSwitch: { current: false },
    microphoneHeldByRefusal: { current: false },
    microphoneStarts: { current: new MicrophoneStartCoordinator() },
    captureGeneration: { current: 0 },
    deviceRefreshSeq: { current: 0 },
    micChoiceRef: { current: micChoice },
    micDevicesRef: { current: [] },
    micDevicesEnumeratedRef: { current: false },
    micStartFaultRef: { current: micStartFault },
    micFaultRef: { current: micFault },
    micPermissionRef: { current: '' },
  };
}

export function useVigilMicLifecycle(deps: VigilMicLifecycleDeps) {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const [autoMicEnabled, setAutoMicEnabledState] = useState(deps.initialAutoMicEnabled);
  const [inputLevel, setInputLevel] = useState(0);
  const [micCaptureError, setMicCaptureError] = useState<string | null>(null);
  const [sttStatus, setSttStatus] = useState('PTT idle');
  const [pttActive, setPttActiveState] = useState(false);
  const [micLive, setMicLive] = useState(false);
  const [micChoice, setMicChoiceState] = useState<MicChoice>(() => loadMicChoice(viewerStorage(), micChoiceDefaults(import.meta.env)));
  const [micDevices, setMicDevicesState] = useState<MicDevice[]>([]);
  const [micApiFault] = useState(() => microphoneApiFault(browserMediaDevices()));
  const [micStartFault, setMicStartFaultState] = useState('');
  const micFault = micApiFault || micStartFault;
  const microphoneTimers = useDisposableController<MicrophoneTimerController>(() =>
    createMicrophoneTimerController(),
  );
  const bagRef = useRef<MicRefBag | null>(null);
  const bag = (bagRef.current ??= createMicRefBag(deps.initialAutoMicEnabled, micChoice, micStartFault, micFault));
  bag.pttActiveRef.current = pttActive;
  bag.micStartFaultRef.current = micStartFault;
  bag.micFaultRef.current = micFault;
  const setAutoMicEnabled = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === 'function' ? next(bag.autoMicEnabledRef.current) : next;
    bag.autoMicEnabledRef.current = resolved;
    setAutoMicEnabledState(resolved);
  }, [bag]);
  const setPttActive = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === 'function' ? next(bag.pttActiveRef.current) : next;
    bag.pttActiveRef.current = resolved;
    setPttActiveState(resolved);
  }, [bag]);
  const setMicChoice = useCallback((next: MicChoice | ((prev: MicChoice) => MicChoice)) => {
    const resolved = typeof next === 'function' ? next(bag.micChoiceRef.current) : next;
    bag.micChoiceRef.current = resolved;
    setMicChoiceState(resolved);
  }, [bag]);
  const setMicDevices = useCallback((next: MicDevice[] | ((prev: MicDevice[]) => MicDevice[])) => {
    const resolved = typeof next === 'function' ? next(bag.micDevicesRef.current) : next;
    bag.micDevicesRef.current = resolved;
    setMicDevicesState(resolved);
  }, [bag]);
  const setMicStartFault = useCallback((next: string | ((prev: string) => string)) => {
    const resolved = typeof next === 'function' ? next(bag.micStartFaultRef.current) : next;
    bag.micStartFaultRef.current = resolved;
    setMicStartFaultState(resolved);
  }, [bag]);
  const setListening = useCallback((live: boolean) => {
    bag.listeningActive.current = live;
    setMicLive(live);
  }, [bag]);
  const setMicFault = createMicFaultSetter(micApiFault, bag.micFaultRef, setMicStartFault);

  useEffect(() => {
    bag.autoMicEnabledRef.current = autoMicEnabled;
  }, [autoMicEnabled, bag]);

  const ctxRef = useRef<MicInternalContext | null>(null);
  ctxRef.current = {
    ...bag,
    deps: depsRef,
    microphoneTimers,
    micApiFault,
    setAutoMicEnabled,
    setInputLevel,
    setMicCaptureError,
    setSttStatus,
    setPttActive,
    setListening,
    setMicChoice,
    setMicDevices,
    setMicFault,
  };
  // SAFETY: ctxRef.current is initialized immediately above before passing to watcher hooks
  const liveCtxRef = ctxRef as RefBox<MicInternalContext>;
  useMicDeviceWatcher(liveCtxRef);
  useMicPermissionWatcher(liveCtxRef);

  return {
    autoMicEnabled,
    setAutoMicEnabled,
    autoMicEnabledRef: bag.autoMicEnabledRef,
    inputLevel,
    micCaptureError,
    sttStatus,
    setSttStatus,
    pttActive,
    setPttActive,
    micLive,
    listeningActive: bag.listeningActive,
    setListening,
    gatewayMic: bag.gatewayMic,
    microphoneResumeNotBefore: bag.microphoneResumeNotBefore,
    microphoneTimers,
    autoResumeListeningAfterSwitch: bag.autoResumeListeningAfterSwitch,
    microphoneHeldByRefusal: bag.microphoneHeldByRefusal,
    microphoneStarts: bag.microphoneStarts,
    captureGeneration: bag.captureGeneration,
    micChoice,
    micDevices,
    micFault,
    micFaultRef: bag.micFaultRef,
    stopCaptureForGate: () => stopCaptureForGate(liveCtxRef.current),
    holdMicrophone: (traceEvent: string, data: VigilDiagnosticData, status: string) =>
      holdMicrophone(liveCtxRef.current, traceEvent, data, status),
    autoStartListening: (reason: string) => autoStartListening(liveCtxRef.current, reason),
    startListening: (manualMode = false) => startListening(liveCtxRef.current, manualMode),
    refreshMicDevices: (generation?: number) => refreshMicDevices(liveCtxRef.current, generation),
    chooseMic: (next: MicChoice) => chooseMic(liveCtxRef.current, next),
    toggleAutoMic: () => toggleAutoMic(liveCtxRef.current),
    retryMicrophone: () => retryMicrophone(liveCtxRef.current),
  };
}
