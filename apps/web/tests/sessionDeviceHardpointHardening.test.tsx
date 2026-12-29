import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BrainContextEvent, DirectVerbRow, LiveSessionRow, MicrophoneCaptureFault } from '@voidfab/vulpine-voice-client';
import {
  bindMicCaptureFault,
  canConfirmDeviceChoice,
  deviceChoiceLifecycle,
  deviceOptionMeta,
  isSelectableDevice,
  reconcileMicDevicesAfterRefresh,
  resolveSelectableChoice,
  type VigilDeviceKind,
  type VigilDeviceLike,
} from '../src/deviceSelection';
import {
  DirectVerbsSection,
  SessionOptions,
  brainContextLine,
  sampleLabel,
} from '../src/operations/sections/SessionOptions';
import {
  applyHardpointOutcome,
  attachedModelFor,
  canRollbackSlot,
  confirmHardpointTransition,
  confirmPhraseMatches,
  createHardpointTransitionState,
  isModelSelectable,
  modelBadge,
  openHardpointSlot,
  phaseSummaryLine,
  previewHardpointTransition,
  rollbackTargetFor,
  selectHardpointCandidate,
  summarizeHardpointSlotsHealth,
  type HardpointModelOption,
  type HardpointSlotInventory,
  type HardpointSlotKind,
} from '../src/operations/sections/hardpointTransitionModel';
import { MIC_BLOCKED, MIC_GONE, MIC_MISSING } from '../src/session/actionGate';
import { installDom, testDouble, testVigilOptions, testVigilSession, waitFor, type Dom } from './dom/harness';

function makeOption(overrides: Partial<HardpointModelOption> & { readonly modelId: string }): HardpointModelOption {
  return {
    provider: 'built-in',
    runtime: 'in_process',
    pinStatus: 'pinned',
    pinnedDigest: 'pin-v1',
    compatible: true,
    footprintSummary: '200 MB',
    isAttached: false,
    ...overrides,
  };
}

describe('SessionOptions hardening', () => {
  let dom: Dom;
  beforeAll(async () => {
    dom = await installDom('http://127.0.0.1:5173/');
  });
  afterAll(async () => {
    await dom.uninstall();
  });

  test('sampleLabel rejects prototype keys and non-string values cleanly', () => {
    expect(sampleLabel('toString')).toBe('toString (unknown kind: the fallback card)');
    expect(sampleLabel('constructor')).toBe('constructor (unknown kind: the fallback card)');
    expect(sampleLabel('__proto__')).toBe('__proto__ (unknown kind: the fallback card)');
    expect(sampleLabel(testDouble<string>(null))).toBe(' (unknown kind: the fallback card)');
  });

  test('brainContextLine and DirectVerbsSection sanitize non-finite or malformed counts and rows', () => {
    const malformedContext: BrainContextEvent = {
      type: 'brain_context',
      contextUsed: Number.NaN,
      contextLimit: 0,
      input: Number.POSITIVE_INFINITY,
      output: -42,
      cached: Number.NEGATIVE_INFINITY,
    };
    expect(brainContextLine(malformedContext)).toBe('0 (window not reported) · last turn: in 0, out 0, cached 0');
    expect(brainContextLine({ ...malformedContext, contextUsed: 500, contextLimit: Number.POSITIVE_INFINITY })).toBe(
      '500 (window not reported) · last turn: in 0, out 0, cached 0',
    );
    expect(brainContextLine({ ...malformedContext, contextUsed: 1_500, contextLimit: -10 })).toBe(
      '1.5k (window not reported) · last turn: in 0, out 0, cached 0',
    );

    const verbs = testDouble<DirectVerbRow[]>([
      null,
      { id: 'sitrep', what: 'Status', phrases: ['sitrep'], enabled: 'on', when: 'always', uses30d: Number.POSITIVE_INFINITY },
      { id: 'sitrep', what: 'Dup', phrases: 'not-an-array', enabled: 'when', when: 'open', uses30d: -5 },
      { id: 'nan-uses', what: 'Count check', phrases: ['ok', 42], enabled: 'on', when: 'always', uses30d: Number.NaN },
    ]);
    const html = renderToStaticMarkup(<DirectVerbsSection verbs={verbs} />);
    expect(html).not.toContain('Infinity');
    expect(html).not.toContain('-5 in 30 days');
    expect(html).not.toContain('NaN');
    expect(html).toContain('data-direct-verb="sitrep"');
    expect(html).toContain('data-direct-verb="nan-uses"');
  });

  test('SessionOptions falls back on invalid panels settings and isolates throwing callbacks', async () => {
    const baseOptions = testVigilOptions();
    const options = testVigilOptions({
      settings: {
        ...baseOptions.settings,
        panels: testDouble<typeof baseOptions.settings.panels>({ placement: 'toString', look: 'constructor' }),
        observe: { on: true, sessionId: 'other-1' },
      },
      update: () => {
        throw new Error('update failed');
      },
      applyObserve: () => {
        throw new Error('applyObserve failed');
      },
    });
    let onShownCalls = 0;
    let notifyCalls = 0;
    const malformedRows = testDouble<LiveSessionRow[]>([
      null,
      { sessionId: 'other-1', role: 'full', kind: 'vigil', textOnly: false, observing: null, phase: 'idle', observable: true },
      { sessionId: 'other-1', role: 'ui', kind: 'vigil', textOnly: true, observing: null, phase: 'idle', observable: false },
    ]);
    const session = testVigilSession({
      connected: true,
      render: testDouble({ renderId: 'r1', kind: 'bar.v1', status: 'complete', data: {} }),
      liveSessions: { type: 'live_sessions', observable: 1, ownSession: 'self-1', sessions: malformedRows },
      listSessions: () => {
        throw new Error('list failed');
      },
      showRender: () => {
        throw new Error('render failed');
      },
      dismissRender: () => {
        throw new Error('dismiss failed');
      },
      replyNotice: { on: false, state: 'off' },
      setReplyNotice: () => {
        notifyCalls += 1;
        return Promise.reject(new Error('notify failed'));
      },
    });

    const mounted = await dom.render(
      <SessionOptions options={options} session={session} onShown={() => { onShownCalls += 1; }} />,
    );
    expect(mounted.host.textContent).toContain('Panels draw under their turn in the conversation log, and the newest also shows');

    const findButton = (label: string) => [...mounted.host.querySelectorAll('button')].find((b) => b.textContent === label)!;
    findButton('list sessions').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(() => mounted.host.textContent!.includes('Could not ask the gateway for its live sessions.'), 1000, 'error list note');

    expect(() => findButton('apply').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))).not.toThrow();
    expect(() => findButton('dismiss panel').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))).not.toThrow();
    expect(() => findButton('show sample').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))).not.toThrow();
    expect(onShownCalls).toBe(0);

    const notifyBox = mounted.host.querySelector<HTMLInputElement>('#vigil-reply-notice')!;
    expect(() => notifyBox.click()).not.toThrow();
    expect(notifyCalls).toBe(1);
    mounted.unmount();
  });
});

describe('deviceSelection hardening', () => {
  test('enforces closed device kind allowlist, rejects malformed entries, and sanitizes option labels', () => {
    const liveMic: VigilDeviceLike = { deviceId: 'mic-1', label: 'USB Mic', kind: 'audioinput', readyState: 'live' };
    const wrongKind: VigilDeviceLike = { deviceId: 'cam-1', label: 'Cam', kind: 'videoinput', readyState: 'live' };
    const badKind = testDouble<VigilDeviceKind>('__proto__');

    expect(isSelectableDevice(liveMic, badKind)).toBe(false);
    expect(isSelectableDevice(wrongKind, 'audioinput')).toBe(false);
    expect(isSelectableDevice(testDouble<VigilDeviceLike>({ deviceId: 123, label: null }), 'audioinput')).toBe(false);
    expect(canConfirmDeviceChoice([liveMic], badKind, 'mic-1')).toBe(false);
    expect(canConfirmDeviceChoice([liveMic], 'audioinput', testDouble<string>(null))).toBe(false);
    expect(canConfirmDeviceChoice(testDouble<VigilDeviceLike[]>(null), 'audioinput', 'mic-1')).toBe(false);
    expect(resolveSelectableChoice(testDouble<VigilDeviceLike[]>([null, { deviceId: 'x' }, liveMic]), 'audioinput', 'mic-1')).toEqual({
      deviceId: 'mic-1',
      deviceLabel: 'USB Mic',
    });
    expect(resolveSelectableChoice([wrongKind], 'audioinput', 'cam-1')).toBeNull();

    const meta = deviceOptionMeta(liveMic, 'audioinput', '\x1b[31mStudio\u202e Mic\x07');
    expect(meta).toEqual({ selectable: true, label: 'Studio Mic' });

    const lifecycle = deviceChoiceLifecycle({
      devices: testDouble<VigilDeviceLike[]>([null, liveMic]),
      kind: badKind,
      selectedDeviceId: 'mic-1',
      permission: testDouble('bogus'),
    });
    expect(lifecycle.phase).toBe('stale');
  });

  test('reconcileMicDevicesAfterRefresh handles permissioned retirement and inactive MIC_GONE preservation', () => {
    const retired = reconcileMicDevicesAfterRefresh({
      stale: false,
      active: true,
      devices: [],
      selectedDeviceId: 'mic-gone',
      permission: 'denied',
      faultBeforeRefresh: '',
    });
    expect(retired).toEqual({ retireCapture: true, nextFault: MIC_BLOCKED });

    const preserved = reconcileMicDevicesAfterRefresh({
      stale: false,
      active: false,
      devices: [],
      selectedDeviceId: 'mic-gone',
      permission: 'granted',
      faultBeforeRefresh: MIC_GONE,
    });
    expect(preserved).toEqual({ retireCapture: false, nextFault: MIC_GONE });

    const staleNoop = reconcileMicDevicesAfterRefresh({
      stale: true,
      active: true,
      devices: [],
      selectedDeviceId: 'mic-gone',
      permission: 'granted',
      faultBeforeRefresh: '',
    });
    expect(staleNoop).toEqual({ retireCapture: false, nextFault: null });
  });

  test('bindMicCaptureFault isolates throwing hooks and still retires fault state when stopCaptureForGate throws', () => {
    let listener: ((fault: MicrophoneCaptureFault) => void) | null = null;
    const streamer = {
      onCaptureFault(cb: (fault: MicrophoneCaptureFault) => void) {
        listener = cb;
      },
    };
    const retired: Array<{ fault: string; effective: string; id: string }> = [];

    bindMicCaptureFault(streamer, {
      isCurrent: () => {
        throw new Error('isCurrent boom');
      },
      selectedDeviceId: () => 'mic-1',
      apiFault: '',
      stopCaptureForGate: () => {
        throw new Error('should not be called');
      },
      onRetired: (fault, effective, id) => retired.push({ fault, effective, id }),
    });
    expect(() => listener!(testDouble<MicrophoneCaptureFault>(null))).not.toThrow();
    expect(() => listener!({ kind: 'track_ended' })).not.toThrow();
    expect(retired).toEqual([]);

    bindMicCaptureFault(streamer, {
      isCurrent: () => true,
      isActive: () => true,
      selectedDeviceId: () => {
        throw new Error('id boom');
      },
      permission: () => {
        throw new Error('perm boom');
      },
      apiFault: '',
      stopCaptureForGate: () => {
        throw new Error('stop boom');
      },
      onRetired: (fault, effective, id) => {
        retired.push({ fault, effective, id });
        throw new Error('onRetired boom');
      },
    });
    expect(() => listener!({ kind: 'track_ended' })).not.toThrow();
    expect(retired).toEqual([{ fault: MIC_MISSING, effective: MIC_MISSING, id: '' }]);
  });
});

describe('hardpointTransitionModel hardening', () => {
  test('guards prototype keys and unknown slots/pinStatus/phases across state transitions and queries', () => {
    const protoSlot = testDouble<HardpointSlotKind>('toString');
    const badInventory = testDouble<HardpointSlotInventory[]>([
      null,
      { slot: 'toString', options: [makeOption({ modelId: 'bad' })] },
      {
        slot: 'stt',
        options: [
          makeOption({ modelId: 'stt-v1', isAttached: true, latencyP90Ms: Number.NaN, memoryPeakMb: -10 }),
          makeOption({ modelId: 'stt-bad-pin', pinStatus: testDouble('constructor') }),
          makeOption({ modelId: 'stt-v2', latencyP90Ms: Number.POSITIVE_INFINITY, memoryPeakMb: 256 }),
        ],
      },
    ]);
    const state = createHardpointTransitionState(badInventory, protoSlot);
    expect(state.activeSlot).toBeNull();
    expect(state.phase).toBe('idle');
    expect(attachedModelFor(state, protoSlot)).toBeNull();
    expect(rollbackTargetFor(state, protoSlot)).toBeNull();
    expect(canRollbackSlot(state, protoSlot)).toBe(false);

    const openBad = openHardpointSlot(state, protoSlot);
    expect(openBad.ok).toBe(false);
    if (!openBad.ok) expect(openBad.error.code).toBe('slot_not_open');

    const badPinOption = state.inventory.stt[1]!;
    expect(isModelSelectable(badPinOption)).toBe(false);
    expect(modelBadge(badPinOption, null)).toEqual({ text: 'blocked: digest', tone: 'bad' });

    const opened = openHardpointSlot(state, 'stt').state;
    const badPinSelect = selectHardpointCandidate(opened, 'stt-bad-pin');
    expect(badPinSelect.ok).toBe(false);
    if (!badPinSelect.ok) expect(badPinSelect.error.code).toBe('digest_mismatch');

    const nonStringSelect = selectHardpointCandidate(opened, testDouble<string>(123));
    expect(nonStringSelect.ok).toBe(false);
    if (!nonStringSelect.ok) expect(nonStringSelect.error.code).toBe('invalid_model_id');

    const selected = selectHardpointCandidate(opened, 'stt-v2').state;
    const previewed = previewHardpointTransition(selected).state;
    expect(confirmPhraseMatches(previewed.preview, testDouble<string>(null))).toBe(false);

    const corruptPhaseState = { ...previewed, phase: testDouble<typeof previewed.phase>('toString') };
    expect(phaseSummaryLine(corruptPhaseState)).toBe('Speech-to-Text is idle on stt-v1.');

    const transitioning = confirmHardpointTransition(previewed, 'switch stt to stt-v2').state;
    const failedEmpty = applyHardpointOutcome(transitioning, { kind: 'failed', reason: '' });
    expect(failedEmpty.ok).toBe(true);
    expect(failedEmpty.state.lastError?.detail).toBe('transition failed');

    const committed = applyHardpointOutcome(transitioning, {
      kind: 'committed',
      appliedModelId: 'stt-v2',
      probeMs: Number.POSITIVE_INFINITY,
    }).state;
    expect(committed.lastProbeMs).toBeNull();

    const health = summarizeHardpointSlotsHealth(
      { ...committed, transitionCount: Number.NaN },
      testDouble({ toString: { degradedThreshold: 1 } }),
    );
    expect(health.stt.slot).toBe('stt');
  });
});
