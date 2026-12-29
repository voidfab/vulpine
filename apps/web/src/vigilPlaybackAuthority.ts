import type { PlaybackOutputStall, PlaybackPlayoutReport } from '@voidfab/vulpine-voice-client';

export type VigilPlaybackLease = {
  turnId: string;
  playbackId: string;
};

export type VigilPhysicalPlaybackPlayer = {
  onPlaying?: () => void;
  onStopped?: () => void;
  onPlaybackFinished?: (lease: VigilPlaybackLease, playout?: PlaybackPlayoutReport) => void;
  /** The output clock stalled; the stall also rides the finish's playout report. */
  onOutputStalled?: (lease: VigilPlaybackLease, stall: PlaybackOutputStall) => void;
};

export type VigilPhysicalPlaybackSink = {
  finishAudioPlayback(turnId: string, playbackId: string, playout?: PlaybackPlayoutReport): void;
  notePlaying?(): void;
  noteStopped?(): void;
  noteOutputStalled?(lease: VigilPlaybackLease, stall: PlaybackOutputStall): void;
};

const activeBindingGen = new WeakMap<VigilPhysicalPlaybackPlayer, number>();

export function bindVigilPhysicalPlayback(
  player: VigilPhysicalPlaybackPlayer,
  sink: VigilPhysicalPlaybackSink,
): () => void {
  const gen = (activeBindingGen.get(player) ?? 0) + 1;
  activeBindingGen.set(player, gen);
  let disposed = false;
  const active = () => !disposed && activeBindingGen.get(player) === gen;

  const onPlaying = () => {
    if (!active()) return;
    sink.notePlaying?.();
  };
  const onStopped = () => {
    if (!active()) return;
    sink.noteStopped?.();
  };
  // The playout report (and an output_stalled on it) rides the
  // finish to the gateway, as it does from Glyph.
  const onPlaybackFinished = (lease: VigilPlaybackLease, playout?: PlaybackPlayoutReport) => {
    if (!active()) return;
    sink.finishAudioPlayback(lease.turnId, lease.playbackId, playout);
  };
  const onOutputStalled = (lease: VigilPlaybackLease, stall: PlaybackOutputStall) => {
    if (!active()) return;
    sink.noteOutputStalled?.(lease, stall);
  };

  player.onPlaying = onPlaying;
  player.onStopped = onStopped;
  player.onPlaybackFinished = onPlaybackFinished;
  player.onOutputStalled = onOutputStalled;

  return () => {
    if (disposed) return;
    disposed = true;
    if (activeBindingGen.get(player) === gen) {
      activeBindingGen.delete(player);
    }
    if (player.onPlaying === onPlaying) player.onPlaying = undefined;
    if (player.onStopped === onStopped) player.onStopped = undefined;
    if (player.onPlaybackFinished === onPlaybackFinished) player.onPlaybackFinished = undefined;
    if (player.onOutputStalled === onOutputStalled) player.onOutputStalled = undefined;
  };
}

export type VigilResettableOutput = {
  stop(): void;
  resetOutput?(reason?: string): void;
};

/** A gateway disconnect drops the output AudioContext so the
 * next reply builds a fresh one. One context kept across gateway bounces
 * went silent while every lifecycle report still said "played". */
export function resetVigilOutputOnDisconnect(
  player: VigilResettableOutput | undefined,
  onError?: (error: unknown) => void,
): void {
  if (!player) return;
  let resetOutput: VigilResettableOutput['resetOutput'];
  try {
    resetOutput = player.resetOutput;
  } catch (error) {
    try {
      onError?.(error);
    } finally {
      player.stop();
    }
    return;
  }
  if (typeof resetOutput !== 'function') {
    player.stop();
    return;
  }
  try {
    Reflect.apply(resetOutput, player, ['gateway_disconnected']);
  } catch (error) {
    try {
      onError?.(error);
    } finally {
      player.stop();
    }
  }
}
