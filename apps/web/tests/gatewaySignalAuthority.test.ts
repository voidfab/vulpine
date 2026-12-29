import { expect, test } from 'bun:test';
import { initialPanelPending, initialToolActivity } from '@voidfab/vulpine-voice-client/presentation';
import type { BridgeEvent, StreamingAudioPlayer, VigilPhase } from '../src/services/gatewayClient';
import { createVigilMicController } from '../src/session/vigilMicLifecycle';
import {
  applyVigilConnectionEvent,
  applyVigilPresentationEvent,
  applyVigilSessionAdmitted,
  dispatchVigilBridgeEvent,
} from '../src/session/vigilSessionEvents';
import type { VigilNotice } from '../src/session/gatewaySignals';
import type { CueNotice } from '../src/session/cueNotices';
import {
  bindVigilPhysicalPlayback,
  type VigilPhysicalPlaybackPlayer,
} from '../src/vigilPlaybackAuthority';
import { testDouble } from './dom/harness';
import {
  applyStateAction,
  createVigilBridgeEventContext,
  createVigilClientDouble,
  createVigilMicContext,
  makePresenceEvent,
  makeSessionEvent,
  makeStateEvent,
} from './dom/sessionHarness';

for (const phase of ['armed', 'interrupted', 'thinking', 'speaking', 'error'] as const) {
  test(`presence and snapshot redraw cannot replace authoritative ${phase}`, () => {
    let semantic: VigilPhase = phase;
    let notice: VigilNotice | null = null;
    let mood = '';
    let activity = initialToolActivity;
    let cue: CueNotice | null = null;
    let requested = 0;
    const chip = { id: 42, kind: 'alarm' as const, text_key: 'alarm_ringing', tone: 'armed' as const, seq: 1, turn_id: null, ttl_ms: 3000, at_ms: 1 };
    const events: BridgeEvent[] = [
      { type: 'presence', presence: makePresenceEvent({ phase: 'idle', reason: 'brain_tool_started' }) },
      makeStateEvent({
        presence: makePresenceEvent({ phase: 'listening', brain_tool: 'pi_file_searcher' }),
        mood_current: 'wry',
        chips: [chip],
      }),
    ];
    const ctx = createVigilBridgeEventContext({
      client: createVigilClientDouble({ requestState: () => { requested += 1; } }),
      phaseRef: { current: semantic },
      setPhase: applyStateAction(() => semantic, (v) => { semantic = v; }),
      setCueNotice: applyStateAction(() => cue, (v) => { cue = v; }),
      setGatewayMood: applyStateAction(() => mood, (v) => { mood = v; }),
      setNotice: applyStateAction(() => notice, (v) => { notice = v; }),
      setToolActivityState: applyStateAction(() => activity, (v) => { activity = v; }),
    });
    for (const event of events) {
      applyVigilPresentationEvent(event, ctx);
      expect(semantic).toBe(phase);
    }
    expect(notice?.id).toBe(42);
    expect(mood).toBe('wry');
    expect(activity.activity).toBe('searching');
    expect(requested).toBe(1);
    expect(cue).toBeNull();
  });
}

test('a successor admission retires old notices, mood and tool holds, but repeated metadata does not', () => {
  for (const id of ['prior', 'successor']) {
    let notice: VigilNotice | null = { id: 99, kind: 'radio', tone: 'info', text: 'old' };
    let cueNotice: CueNotice | null = { kind: 'laughter', label: 'laugh', tone: 'info', at: 1 };
    let panelPending = { phase: 'waiting' as const, shape: 'chart' as const, since: 1 };
    let mood = 'angry';
    let activity = { ...initialToolActivity, activity: 'working' as const, outcome: 'error' as const, errorUntil: 999999 };
    let requests = 0;
    let retired = 0;
    const ctx = createVigilBridgeEventContext({
      state: { admittedSessionId: 'prior', observedFrom: '' },
      client: createVigilClientDouble({ requestState: () => { requests += 1; } }),
      setNotice: applyStateAction(() => notice, (v) => { notice = v; }),
      setCueNotice: applyStateAction(() => cueNotice, (v) => { cueNotice = v; }),
      setPanelPending: applyStateAction(() => panelPending, (v) => { panelPending = v; }),
      setGatewayMood: applyStateAction(() => mood, (v) => { mood = v; }),
      setToolActivityState: applyStateAction(() => activity, (v) => { activity = v; }),
      retirePendingAvatarSend: () => { retired += 1; },
    });
    applyVigilSessionAdmitted(makeSessionEvent({ sessionId: id, model: null }), ctx);
    if (id === 'prior') {
      expect(notice?.id).toBe(99);
      expect(cueNotice?.kind).toBe('laughter');
      expect(panelPending).toEqual({ phase: 'waiting', shape: 'chart', since: 1 });
      expect(mood).toBe('angry');
      expect(requests).toBe(0);
      expect(retired).toBe(0);
    } else {
      expect(notice).toBeNull();
      expect(cueNotice).toBeNull();
      expect(panelPending).toEqual(initialPanelPending);
      expect(mood).toBe('');
      expect(activity).toEqual(initialToolActivity);
      expect(requests).toBe(1);
      expect(retired).toBe(1);
    }
  }
});

test('actual semantic dispatch and physical owner fences reject stale turns, capture generations, and detached playback', async () => {
  const phaseRef: { current: VigilPhase } = { current: 'idle' };
  const updates: VigilPhase[] = [];
  const activeTurnId: { current: string | null } = { current: null };
  const traces: string[] = [];
  const wavEnqueued: string[] = [];
  const pcmEnqueued: string[] = [];
  const client = createVigilClientDouble({
    trace: (event) => {
      traces.push(event);
    },
  });
  const player = testDouble<StreamingAudioPlayer>({
    stop: () => {},
    unlock: () => {},
    enqueueBase64Wav: async (_chunk, turnId) => {
      wavEnqueued.push(turnId ?? '');
    },
    enqueuePcm16: async (_chunk, _sr, turnId) => {
      pcmEnqueued.push(turnId ?? '');
    },
  });
  const ctx = createVigilBridgeEventContext({
    client,
    player: { current: player },
    phaseRef,
    activeTurnId,
    setPhase: applyStateAction(() => phaseRef.current, (value) => {
      phaseRef.current = value;
      updates.push(value);
    }),
  });
  for (const phase of ['armed', 'interrupted', 'thinking', 'speaking', 'error', 'listening', 'idle'] as const) {
    applyVigilConnectionEvent({ type: 'phase', phase }, ctx);
    expect(phaseRef.current).toBe(phase);
    expect(updates[updates.length - 1]).toBe(phase);
  }
  await dispatchVigilBridgeEvent({ type: 'presence', presence: makePresenceEvent({ phase: 'speaking' }) }, ctx);
  expect(phaseRef.current).toBe('idle');
  expect(updates).toEqual(['armed', 'interrupted', 'thinking', 'speaking', 'error', 'listening', 'idle']);

  await dispatchVigilBridgeEvent({ type: 'turn_started', turnId: 'turn-live', character: 'operator' }, ctx);
  expect(activeTurnId.current).toBe('turn-live');
  await dispatchVigilBridgeEvent(
    { type: 'audio_chunk', turnId: 'turn-stale', index: 0, text: 'stale', chunk: 'AAAA', playbackId: 'pb-1' },
    ctx,
  );
  await dispatchVigilBridgeEvent(
    { type: 'audio_pcm', turnId: 'turn-stale', index: 1, sample_rate: 24000, text: 'stale', chunk: 'AAAA', playbackId: 'pb-2' },
    ctx,
  );
  expect(wavEnqueued).toEqual([]);
  expect(pcmEnqueued).toEqual([]);
  expect(traces).toContain('audio_chunk_ignored_stale');
  expect(traces).toContain('audio_pcm_ignored_stale');

  await dispatchVigilBridgeEvent(
    { type: 'audio_chunk', turnId: 'turn-live', index: 0, text: 'live', chunk: 'AAAA', playbackId: 'pb-3' },
    ctx,
  );
  await dispatchVigilBridgeEvent(
    { type: 'audio_pcm', turnId: 'turn-live', index: 1, sample_rate: 24000, text: 'live', chunk: 'AAAA', playbackId: 'pb-4' },
    ctx,
  );
  expect(wavEnqueued).toEqual(['turn-live']);
  expect(pcmEnqueued).toEqual(['turn-live']);

  let resolveStart!: (started: boolean) => void;
  const listeningActive = { current: false };
  const captureGeneration = { current: 0 };
  const statuses: string[] = [];
  let startCount = 0;
  const micCtx = createVigilMicContext({
    listeningActive,
    captureGeneration,
    setSttStatus: applyStateAction(() => statuses.at(-1) ?? '', (value) => {
      statuses.push(value);
    }),
    startCapture: () => {
      startCount += 1;
      if (startCount === 1) {
        return new Promise<boolean>((resolve) => {
          resolveStart = resolve;
        });
      }
      return Promise.resolve(true);
    },
  });
  const micController = createVigilMicController(micCtx);
  const inFlight = micController.startListening(false);
  await Promise.resolve();
  micController.stopCaptureForGate();
  expect(captureGeneration.current).toBe(1);
  resolveStart(true);
  await inFlight;
  expect(listeningActive.current).toBe(false);
  expect(statuses).not.toContain('Rust Voice Gateway mic streaming');

  await micController.startListening(false);
  expect(listeningActive.current).toBe(true);
  expect(statuses.at(-1)).toBe('Rust Voice Gateway mic streaming');

  const finished: string[] = [];
  const stalled: string[] = [];
  let playingCalls = 0;
  let stoppedCalls = 0;
  const physicalPlayer: VigilPhysicalPlaybackPlayer = {
    onPlaybackFinished: undefined,
    onOutputStalled: undefined,
    onPlaying: undefined,
    onStopped: undefined,
  };
  const unbind = bindVigilPhysicalPlayback(physicalPlayer, {
    finishAudioPlayback: (turnId) => {
      finished.push(turnId);
    },
    noteOutputStalled: (lease) => {
      stalled.push(lease.turnId);
    },
    notePlaying: () => {
      playingCalls += 1;
    },
    noteStopped: () => {
      stoppedCalls += 1;
    },
  });
  physicalPlayer.onPlaying?.();
  physicalPlayer.onOutputStalled?.(
    { turnId: 'turn-live', playbackId: 'pb-3' },
    { edge: 'head', lag_ms: 400, context_state: 'running' },
  );
  physicalPlayer.onPlaybackFinished?.({ turnId: 'turn-live', playbackId: 'pb-3' });
  physicalPlayer.onStopped?.();
  expect(playingCalls).toBe(1);
  expect(stoppedCalls).toBe(1);
  expect(stalled).toEqual(['turn-live']);
  expect(finished).toEqual(['turn-live']);
  expect(phaseRef.current).toBe('idle');

  unbind();
  expect(physicalPlayer.onPlaybackFinished).toBeUndefined();
  expect(physicalPlayer.onOutputStalled).toBeUndefined();
  expect(physicalPlayer.onPlaying).toBeUndefined();
  expect(physicalPlayer.onStopped).toBeUndefined();
});
