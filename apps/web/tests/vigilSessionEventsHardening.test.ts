/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import type { MicrophonePcmStreamer, StreamingAudioPlayer } from '../src/services/gatewayClient';
import type { AvatarSendController } from '../src/session/gatewaySignals';
import type { ReplyNoticeCoordinator } from '../src/session/replyNoticeRound2';
import type { TranscriptLine } from '../src/session/useVigilSession';
import {
  applyVigilSessionAdmitted,
  dispatchVigilBridgeEvent,
  haltActiveAudioForCooldown,
} from '../src/session/vigilSessionEvents';
import { testDouble } from './dom/harness';
import { applyStateAction, createVigilBridgeEventContext, createVigilClientDouble } from './dom/sessionHarness';

describe('vigilSessionEvents stale client and stale turn fencing', () => {
  test('fences mid-await client swaps and stale async reply-notice rejections', async () => {
    const oldTraces: string[] = [];
    const oldClient = createVigilClientDouble({ trace: (ev: string) => { oldTraces.push(ev); } });
    const newClient = createVigilClientDouble();
    const bridge = { current: oldClient };
    const player = testDouble<StreamingAudioPlayer>({
      stop: () => {},
      unlock: () => {},
      enqueueBase64Wav: async () => {
        bridge.current = newClient;
      },
    });
    let midAwaitLinks = 0;
    const swapCtx = createVigilBridgeEventContext({
      client: oldClient,
      bridge,
      player: { current: player },
      activeTurnId: { current: 'turn-1' },
      setLink: () => { midAwaitLinks += 1; },
      ensureReplyNoticeCoordinator: () => testDouble<ReplyNoticeCoordinator>({
        onGatewayConnected: () => {},
        onWebPushKey: async () => { throw new Error('late push reject'); },
        onSessionStarted: () => {},
        onPlaybackResumeStarted: async () => { throw new Error('late resume reject'); },
      }),
    });
    await dispatchVigilBridgeEvent(
      { type: 'audio_chunk', turnId: 'turn-1', index: 0, chunk: 'AAAA', text: 'hi', playbackId: 'p1', sample_rate: 24000 },
      swapCtx,
    );
    expect(midAwaitLinks).toBe(0);
    oldTraces.length = 0;

    await dispatchVigilBridgeEvent({ type: 'web_push_key', key: 'k1' }, swapCtx);
    await dispatchVigilBridgeEvent({ type: 'playback_resume', state: 'started', turnId: 'turn-2' }, swapCtx);
    await Promise.resolve();
    await Promise.resolve();
    expect(oldTraces).toEqual([]);
  });

  test('ignores stale turn deltas/completions, invalid transcript indices, and poisoned turn/session ids', async () => {
    let transcript: TranscriptLine[] = [];
    let assistantResponse = '';
    let sessionId = '';
    const ctx = createVigilBridgeEventContext({
      setTranscript: applyStateAction(() => transcript, (v) => { transcript = v; }),
      setAssistantResponse: applyStateAction(() => assistantResponse, (v) => { assistantResponse = v; }),
      setSessionId: applyStateAction(() => sessionId, (v) => { sessionId = v; }),
    });

    await dispatchVigilBridgeEvent({ type: 'turn_started', turnId: 'bad\u202eturn', character: 'operator' }, ctx);
    expect(ctx.activeTurnId.current).toBeNull();
    expect(transcript).toEqual([]);

    await dispatchVigilBridgeEvent({ type: 'turn_started', turnId: 'turn-2', character: 'operator' }, ctx);
    await dispatchVigilBridgeEvent({ type: 'assistant_delta', turnId: 'turn-1', delta: 'stale' }, ctx);
    await dispatchVigilBridgeEvent({ type: 'turn_completed', turnId: 'turn-1' }, ctx);
    expect(ctx.assistantLineIndex.current).toBe(0);
    expect(assistantResponse).toBe('...');

    ctx.assistantLineIndex.current = -1;
    await dispatchVigilBridgeEvent({ type: 'assistant_delta', turnId: 'turn-2', delta: 'hello\r\n\tworld\u202e\u0000' }, ctx);
    expect(assistantResponse).toBe('hello\r\n\tworld');
    expect(Object.keys(transcript)).toEqual(['0']);

    applyVigilSessionAdmitted({ type: 'session', sessionId: '   ', model: 'm1' }, ctx);
    applyVigilSessionAdmitted({ type: 'session', sessionId: 'sess\n1', model: 'm1' }, ctx);
    expect(sessionId).toBe('');
  });
});

describe('vigilSessionEvents audio, timing, display sanitization, and error isolation', () => {
  test('rejects invalid PCM sample rates and isolates player enqueue rejections', async () => {
    const traces: string[] = [];
    let pcmCalls = 0;
    const client = createVigilClientDouble({ trace: (ev: string) => { traces.push(ev); } });
    const player = testDouble<StreamingAudioPlayer>({
      stop: () => {},
      unlock: () => {},
      enqueuePcm16: async () => {
        pcmCalls += 1;
        throw new Error('decode\u202efailed');
      },
      enqueueBase64Wav: async () => {
        throw new Error('wav\u0000boom');
      },
    });
    const ctx = createVigilBridgeEventContext({
      client,
      player: { current: player },
      activeTurnId: { current: 'turn-1' },
    });

    for (const badRate of [0, -16000, Number.NaN, Number.POSITIVE_INFINITY, 1_000_000]) {
      await dispatchVigilBridgeEvent(
        { type: 'audio_pcm', turnId: 'turn-1', index: 0, chunk: 'AAAA', text: 'hi', playbackId: 'p1', sample_rate: badRate },
        ctx,
      );
    }
    expect(pcmCalls).toBe(0);
    expect(traces.filter((t) => t === 'audio_pcm_ignored_invalid_sample_rate').length).toBe(5);

    await dispatchVigilBridgeEvent(
      { type: 'audio_pcm', turnId: 'turn-1', index: 1, chunk: 'AAAA', text: 'hi', playbackId: 'p1', sample_rate: 24000 },
      ctx,
    );
    await dispatchVigilBridgeEvent(
      { type: 'audio_chunk', turnId: 'turn-1', index: 2, chunk: 'AAAA', text: 'hi', playbackId: 'p1', sample_rate: 24000 },
      ctx,
    );
    expect(traces.filter((t) => t === 'audio_enqueue_failed').length).toBe(2);
  });

  test('haltActiveAudioForCooldown isolates throwing stops and normalizes non-finite clocks/generations', () => {
    const origPerfNow = performance.now;
    performance.now = () => Number.NaN;
    let playerStops = 0;
    const activeTurnId: { current: string | null } = { current: 't1' };
    const target = {
      activeTurnId,
      setListening: () => {},
      captureGeneration: { current: Number.NaN },
      gatewayMic: { current: testDouble<MicrophonePcmStreamer>({ stop: () => { throw new Error('mic stop'); } }) },
      player: { current: testDouble<StreamingAudioPlayer>({ stop: () => { playerStops += 1; throw new Error('player stop'); } }) },
      microphoneResumeNotBefore: { current: 0 },
    };
    try {
      haltActiveAudioForCooldown(target);
      expect(target.activeTurnId.current).toBeNull();
      expect(target.captureGeneration.current).toBe(1);
      expect(playerStops).toBe(1);
      expect(Number.isFinite(target.microphoneResumeNotBefore.current)).toBe(true);
      expect(target.microphoneResumeNotBefore.current).toBeGreaterThan(0);
    } finally {
      performance.now = origPerfNow;
    }
  });

  test('sanitizes untrusted display strings and isolates throwing sfx, reply notice, and avatar controllers', async () => {
    let transcript: TranscriptLine[] = [];
    let mood = '';
    let errorText: string | null = null;
    let observing: string | null = null;
    const traces: Array<{ ev: string; data: unknown }> = [];
    const client = createVigilClientDouble({ trace: (ev: string, data?: unknown) => { traces.push({ ev, data }); } });
    const failingAvatar = testDouble<AvatarSendController>({
      handleRouted: () => { throw new Error('route fail'); },
      handleForwarded: () => { throw new Error('forward fail'); },
      handleRefused: () => { throw new Error('refuse fail'); },
    });
    const rejectingCoordinator = testDouble<ReplyNoticeCoordinator>({
      onGatewayConnected: () => {},
      onWebPushKey: async () => { throw new Error('push\u202erejected'); },
      onSessionStarted: () => {},
      onPlaybackResumeStarted: async () => { throw new Error('resume\u0007rejected'); },
    });

    const ctx = createVigilBridgeEventContext({
      client,
      sfx: { play: () => Promise.reject(new Error('sfx blocked')) },
      avatarSendController: { current: failingAvatar },
      ensureReplyNoticeCoordinator: () => rejectingCoordinator,
      setTranscript: applyStateAction(() => transcript, (v) => { transcript = v; }),
      setGatewayMood: applyStateAction(() => mood, (v) => { mood = v; }),
      setError: applyStateAction(() => errorText, (v) => { errorText = v; }),
      setObserving: applyStateAction(() => observing, (v) => { observing = v; }),
    });

    await dispatchVigilBridgeEvent({ type: 'character_switched', character: 'Op\u202e\nName', characters: [] }, ctx);
    expect(transcript[0]?.text).toBe('Memory tuned to OpName. Fresh channel opened.');

    await dispatchVigilBridgeEvent({ type: 'model_changed', model: 'claude\u200b\r\n-4' }, ctx);
    expect(transcript.at(-1)?.text).toBe('Pi model switched to claude-4.');

    await dispatchVigilBridgeEvent({ type: 'mood', mood: { mood: 'warm\u202e\u0000', updatedAtMs: 1 } }, ctx);
    expect(mood).toBe('warm');

    await dispatchVigilBridgeEvent({ type: 'observe_started', sessionId: 'obs\u202e-1' }, ctx);
    expect(observing).toBe('obs-1');
    expect(transcript.at(-1)?.text).toBe('Observing session obs-1 (read only).');

    await dispatchVigilBridgeEvent({ type: 'avatar_action', action: { type: 'clear' } }, ctx);
    await dispatchVigilBridgeEvent({ type: 'avatar_forwarded', action: 'clear', requestId: 'r1' }, ctx);
    await dispatchVigilBridgeEvent({ type: 'error', code: 'avatar_action_unsupported', message: 'nope' }, ctx);
    await dispatchVigilBridgeEvent({ type: 'error', message: 'gateway\u202e\nrefused' }, ctx);
    expect(errorText).toContain('gateway refused');
    expect(errorText).not.toContain('\u202e');

    await dispatchVigilBridgeEvent({ type: 'web_push_key', key: 'k1' }, ctx);
    await dispatchVigilBridgeEvent({ type: 'playback_resume', state: 'started', turnId: 'turn-resume' }, ctx);
    await Promise.resolve();
    await Promise.resolve();
    expect(traces.some((t) => t.ev === 'reply_notice_not_subscribed')).toBe(true);
    expect(traces.some((t) => t.ev === 'reply_notice_not_cleared')).toBe(true);
  });
});
