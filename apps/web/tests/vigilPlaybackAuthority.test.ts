import { describe, expect, test } from 'bun:test';

import { bindVigilPhysicalPlayback, resetVigilOutputOnDisconnect } from '../src/vigilPlaybackAuthority';
import { waitFor } from './dom/harness';
import { makePlayoutReport, mountLiveVigilSession, observeVigilPlayers } from './dom/sessionHarness';

describe('bindVigilPhysicalPlayback', () => {
  test('wires player callbacks to the production sink without a disconnected phase variable', () => {
    const player: {
      onPlaying?: () => void;
      onStopped?: () => void;
      onPlaybackFinished?: (lease: { turnId: string; playbackId: string }) => void;
    } = {};
    const sinkCalls: string[] = [];

    bindVigilPhysicalPlayback(player, {
      finishAudioPlayback: (turnId, playbackId) => {
        sinkCalls.push(`finishAudioPlayback:${turnId}:${playbackId}`);
      },
      notePlaying: () => {
        sinkCalls.push('notePlaying');
      },
      noteStopped: () => {
        sinkCalls.push('noteStopped');
      },
    });

    expect(typeof player.onPlaying).toBe('function');
    expect(typeof player.onStopped).toBe('function');
    expect(typeof player.onPlaybackFinished).toBe('function');
    player.onPlaying?.();
    player.onStopped?.();
    player.onPlaybackFinished?.({ turnId: 'turn-1', playbackId: '7' });
    expect(sinkCalls).toEqual([
      'notePlaying',
      'noteStopped',
      'finishAudioPlayback:turn-1:7',
    ]);
  });
});

test('Vigil production consumer forwards physical playback to the Gateway sink, not setPhase', async () => {
  const players = observeVigilPlayers();
  const live = await mountLiveVigilSession();
  try {
    live.gateway.latest()!.receive({ type: 'audio_reset', reason: 'probe_player' });
    await waitFor(() => players.latest() !== null, 1500, 'captured Vigil StreamingAudioPlayer');
    const player = players.latest()!;
    expect(live.session().phase).toBe('idle');

    player.onPlaying?.();
    await waitFor(
      () => live.session().diagnostics.some((d) => d.event === 'playback_playing'),
      1500,
      'playback_playing trace',
    );
    expect(live.session().phase).toBe('idle');

    const playout = makePlayoutReport({
      output_stalled: { edge: 'mid_reply' as const, lag_ms: 420, context_state: 'suspended' as const },
    });
    player.onOutputStalled?.(
      { turnId: 'turn-1', playbackId: '7' },
      { edge: 'mid_reply', lag_ms: 420, context_state: 'suspended' },
    );
    await waitFor(
      () => live.session().diagnostics.some((d) => d.event === 'playback_output_stalled_reported'),
      1500,
      'playback_output_stalled_reported diagnostic',
    );
    const stallEntry = live.session().diagnostics.find((d) => d.event === 'playback_output_stalled_reported');
    expect(stallEntry?.data).toMatchObject({
      turnId: 'turn-1',
      edge: 'mid_reply',
      lagMs: 420,
      contextState: 'suspended',
    });

    player.onPlaybackFinished?.({ turnId: 'turn-1', playbackId: '7' }, playout);
    await waitFor(
      () => live.gateway.sentOf('audio_playback_finished').length >= 1,
      1500,
      'audio_playback_finished frame',
    );
    expect(live.gateway.sentOf('audio_playback_finished')[0]).toMatchObject({
      type: 'audio_playback_finished',
      turn_id: 'turn-1',
      playback_id: '7',
      playout,
    });

    player.onStopped?.();
    await waitFor(
      () => live.session().diagnostics.some((d) => d.event === 'playback_stopped'),
      1500,
      'playback_stopped trace',
    );
    expect(live.session().phase).toBe('idle');
  } finally {
    await live.cleanup();
    players.restore();
  }
});

describe('Vigil output across gateway bounces', () => {
  test('the finish carries the playout report (and its output_stalled) to the sink', () => {
    const player: {
      onPlaybackFinished?: (lease: { turnId: string; playbackId: string }, playout?: { chunks: number; output_stalled?: { edge: string } }) => void;
    } = {};
    const seen: unknown[] = [];
    bindVigilPhysicalPlayback( player as never, {
      finishAudioPlayback: (turnId, playbackId, playout) => { seen.push([turnId, playbackId, playout]); },
    });
    const playout = { chunks: 3, output_stalled: { edge: 'mid_reply' } };
    player.onPlaybackFinished?.({ turnId: 'turn-2', playbackId: '4' }, playout);
    expect(seen).toEqual([['turn-2', '4', playout]]);
  });

  test('a player output stall reaches the sink', () => {
    const player: {
      onOutputStalled?: (lease: { turnId: string; playbackId: string }, stall: { edge: string; lag_ms: number; context_state: string }) => void;
    } = {};
    const seen: string[] = [];
    bindVigilPhysicalPlayback( player as never, {
      finishAudioPlayback: () => {},
      noteOutputStalled: (lease, stall) => { seen.push(`${lease.turnId}:${stall.edge}:${stall.lag_ms}:${stall.context_state}`); },
    });
    player.onOutputStalled?.({ turnId: 'turn-5', playbackId: '1' }, { edge: 'first_edge', lag_ms: 400, context_state: 'suspended' });
    expect(seen).toEqual(['turn-5:first_edge:400:suspended']);
  });

  test('a disconnect rebuilds the output, not just stops it', () => {
    const calls: string[] = [];
    resetVigilOutputOnDisconnect({ stop: () => calls.push('stop'), resetOutput: (reason) => calls.push(`reset:${reason}`) });
    expect(calls).toEqual(['reset:gateway_disconnected']);
  });

  test('a reset that throws still stops playback and reports the error', () => {
    const calls: string[] = [];
    resetVigilOutputOnDisconnect(
      { stop: () => calls.push('stop'), resetOutput: () => { throw new Error('boom'); } },
      (error) => calls.push(`error:${( error as Error).message}`),
    );
    expect(calls).toEqual(['error:boom', 'stop']);
  });

  test('the Vigil session resets its output on disconnect and closes it on teardown', async () => {
    const players = observeVigilPlayers();
    const live = await mountLiveVigilSession();
    try {
      live.gateway.latest()!.receive({ type: 'audio_reset', reason: 'probe_player' });
      await waitFor(() => players.latest() !== null, 1500, 'captured Vigil StreamingAudioPlayer');
      const player = players.latest()!;
      expect(typeof player.onPlaying).toBe('function');
      expect(typeof player.onPlaybackFinished).toBe('function');

      live.gateway.latest()!.drop(1006, 'bounce');
      await waitFor(() => players.resetCalls.length >= 1, 1500, 'resetOutput on disconnect');
      expect(players.resetCalls).toEqual([{ player, reason: 'gateway_disconnected' }]);

      await live.cleanup();
      expect(players.closeCalls).toContain(player);
      expect(player.onPlaying).toBeUndefined();
      expect(player.onStopped).toBeUndefined();
      expect(player.onPlaybackFinished).toBeUndefined();
      expect(player.onOutputStalled).toBeUndefined();
    } finally {
      players.restore();
    }
  });

  test('tla-ts regressions: single authority fencing, safe unbind, post-dispose isolation, and hostile resetOutput getter', () => {
    const player: {
      onPlaying?: () => void;
      onStopped?: () => void;
      onPlaybackFinished?: (lease: { turnId: string; playbackId: string }) => void;
      onOutputStalled?: (lease: { turnId: string; playbackId: string }, stall: { edge: string; lag_ms: number; context_state: string }) => void;
    } = {};
    const sink1Events: string[] = [];
    const sink2Events: string[] = [];

    const unbind1 = bindVigilPhysicalPlayback( player as never, {
      finishAudioPlayback: (turnId, playbackId) => sink1Events.push(`finish:${turnId}:${playbackId}`),
      notePlaying: () => sink1Events.push('playing'),
      noteStopped: () => sink1Events.push('stopped'),
      noteOutputStalled: (lease) => sink1Events.push(`stall:${lease.turnId}`),
    });
    const retained1Playing = player.onPlaying;
    const retained1Finished = player.onPlaybackFinished;

    const unbind2 = bindVigilPhysicalPlayback( player as never, {
      finishAudioPlayback: (turnId, playbackId) => sink2Events.push(`finish:${turnId}:${playbackId}`),
      notePlaying: () => sink2Events.push('playing'),
      noteStopped: () => sink2Events.push('stopped'),
      noteOutputStalled: (lease) => sink2Events.push(`stall:${lease.turnId}`),
    });
    retained1Playing?.();
    retained1Finished?.({ turnId: 'stale', playbackId: '1' });
    unbind1();
    unbind1();
    expect(sink1Events).toEqual([]);

    player.onPlaying?.();
    player.onPlaybackFinished?.({ turnId: 'live', playbackId: '2' });
    expect(sink2Events).toEqual(['playing', 'finish:live:2']);

    const retained2Stopped = player.onStopped;
    unbind2();
    expect(player.onPlaying).toBeUndefined();
    expect(player.onStopped).toBeUndefined();
    retained2Stopped?.();
    expect(sink2Events).toEqual(['playing', 'finish:live:2']);

    const hostileCalls: string[] = [];
    resetVigilOutputOnDisconnect(
      {
        stop: () => hostileCalls.push('stop'),
        get resetOutput() {
          throw new Error('getter boom');
        },
      },
      (err) => hostileCalls.push(`err:${err instanceof Error ? err.message : String(err)}`),
    );
    expect(hostileCalls).toEqual(['err:getter boom', 'stop']);

    let getterReads = 0;
    const flipCalls: string[] = [];
    resetVigilOutputOnDisconnect({
      stop: () => flipCalls.push('stop'),
      get resetOutput() {
        getterReads += 1;
        if (getterReads > 1) throw new Error('TOCTOU');
        return (reason?: string) => flipCalls.push(`reset:${reason}`);
      },
    });
    expect(getterReads).toBe(1);
    expect(flipCalls).toEqual(['reset:gateway_disconnected']);
  });
});
