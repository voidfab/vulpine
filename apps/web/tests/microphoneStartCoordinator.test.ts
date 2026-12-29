import { describe, expect, test } from 'bun:test';

import { MicrophoneStartCoordinator } from '../src/microphoneStartCoordinator';

describe('MicrophoneStartCoordinator', () => {
  test('preserves the latest successor request made during an in-flight start', () => {
    const starts = new MicrophoneStartCoordinator();

    expect(starts.begin()).toBe(true);
    expect(starts.requestSuccessor('audio_reset')).toBe(false);
    expect(starts.requestSuccessor('new_call')).toBe(false);
    expect(starts.begin()).toBe(false);
    expect(starts.finish()).toBe('new_call');
    expect(starts.begin()).toBe(true);
    expect(starts.finish()).toBeUndefined();
  });

  test('allows an immediate request when no start owns the lane', () => {
    const starts = new MicrophoneStartCoordinator();

    expect(starts.requestSuccessor('bridge_ready')).toBe(true);
  });

  test('cancelSuccessor advances epoch to fence already-popped microtasks and resume timers', () => {
    const starts = new MicrophoneStartCoordinator();

    expect(starts.begin()).toBe(true);
    expect(starts.requestSuccessor('audio_reset')).toBe(false);
    const reason = starts.finish();
    const epochAtFinish = starts.epoch;
    expect(reason).toBe('audio_reset');
    expect(starts.isSuccessorCurrent(epochAtFinish)).toBe(true);

    starts.cancelSuccessor();
    expect(starts.isSuccessorCurrent(epochAtFinish)).toBe(false);
    expect(starts.isSuccessorCurrent(starts.epoch)).toBe(true);
  });
});
