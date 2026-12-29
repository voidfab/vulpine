import { describe, expect, test } from 'bun:test';

import { capabilitiesFromPcm, deriveVoiceChrome } from '../src/index';

describe('deriveVoiceChrome', () => {
  test('rejects unsupported phases rather than showing idle', () => {
    expect(() => deriveVoiceChrome({ session: 'future_phase' as never })).toThrow('Unsupported voice phase');
  });

  test('maps armed and interrupted onto presentation listening', () => {
    expect(deriveVoiceChrome({ session: 'armed' }).presentation).toBe('listening');
    expect(deriveVoiceChrome({ session: 'interrupted' }).presentation).toBe('listening');
    expect(deriveVoiceChrome({ session: 'listening' }).presentation).toBe('listening');
  });

  test('keeps session phase intact, including armed and interrupted', () => {
    expect(deriveVoiceChrome({ session: 'armed' }).session).toBe('armed');
    expect(deriveVoiceChrome({ session: 'interrupted' }).session).toBe('interrupted');
    expect(deriveVoiceChrome({ session: 'connecting' }).session).toBe('connecting');
  });

  test('maps idle to asleep only when asleep is requested', () => {
    expect(deriveVoiceChrome({ session: 'idle' }).presentation).toBe('idle');
    expect(deriveVoiceChrome({ session: 'idle', asleep: true }).presentation).toBe('asleep');
    expect(deriveVoiceChrome({ session: 'listening', asleep: true }).presentation).toBe('listening');
  });

  test('maps connecting to idle presentation and thinking/speaking one-to-one', () => {
    expect(deriveVoiceChrome({ session: 'connecting' }).presentation).toBe('idle');
    expect(deriveVoiceChrome({ session: 'thinking' }).presentation).toBe('thinking');
    expect(deriveVoiceChrome({ session: 'speaking' }).presentation).toBe('speaking');
  });

  test('routes error to idle presentation and endedReason error without painting connected', () => {
    const chrome = deriveVoiceChrome({
      session: 'error',
      error: { code: 'gateway_closed', message: 'socket closed' },
    });
    expect(chrome.presentation).toBe('idle');
    expect(chrome.session).toBe('error');
    expect(chrome.endedReason).toBe('error');
    expect(chrome.error).toEqual({ code: 'gateway_closed', message: 'socket closed' });
    expect(JSON.stringify(chrome)).not.toContain('connected');
  });

  test('uses input energy while listening and output energy while speaking', () => {
    const listening = deriveVoiceChrome({
      session: 'listening',
      inputLevel: 0.4,
      outputLevel: 0.9,
    });
    expect(listening.inputLevel).toBe(0.4);
    expect(listening.outputLevel).toBe(0.9);
    expect(listening.effectiveLevel).toBe(0.4);

    const speaking = deriveVoiceChrome({
      session: 'speaking',
      inputLevel: 0.4,
      outputLevel: 0.9,
    });
    expect(speaking.effectiveLevel).toBe(0.9);

    const thinking = deriveVoiceChrome({
      session: 'thinking',
      inputLevel: 0.4,
      outputLevel: 0.9,
    });
    expect(thinking.effectiveLevel).toBe(0);
  });

  test('clamps levels into [0, 1] and treats missing or non-finite as 0', () => {
    expect(deriveVoiceChrome({ session: 'listening', inputLevel: 1.8 }).inputLevel).toBe(1);
    expect(deriveVoiceChrome({ session: 'listening', inputLevel: -0.2 }).inputLevel).toBe(0);
    expect(deriveVoiceChrome({ session: 'speaking', outputLevel: Number.NaN }).outputLevel).toBe(0);
    expect(deriveVoiceChrome({ session: 'listening' }).inputLevel).toBe(0);
  });

  test('reducedMotion always zeros energy; never ignores prefersReducedMotion', () => {
    const always = deriveVoiceChrome({
      session: 'listening',
      inputLevel: 0.5,
      reducedMotion: 'always',
    });
    expect(always.reducedMotion).toBe('always');
    expect(always.reducedMotionActive).toBe(true);
    expect(always.inputLevel).toBe(0);
    expect(always.effectiveLevel).toBe(0);

    const never = deriveVoiceChrome({
      session: 'listening',
      inputLevel: 0.5,
      reducedMotion: 'never',
      prefersReducedMotion: true,
    });
    expect(never.reducedMotionActive).toBe(false);
    expect(never.effectiveLevel).toBe(0.5);

    const systemOn = deriveVoiceChrome({
      session: 'speaking',
      outputLevel: 0.7,
      reducedMotion: 'system',
      prefersReducedMotion: true,
    });
    expect(systemOn.reducedMotionActive).toBe(true);
    expect(systemOn.outputLevel).toBe(0);
    expect(systemOn.effectiveLevel).toBe(0);

    const systemOff = deriveVoiceChrome({
      session: 'speaking',
      outputLevel: 0.7,
      reducedMotion: 'system',
      prefersReducedMotion: false,
    });
    expect(systemOff.reducedMotionActive).toBe(false);
    expect(systemOff.effectiveLevel).toBe(0.7);
  });

  test('capabilitiesFromPcm maps PCM I/O without inventing a missing direction', () => {
    expect(capabilitiesFromPcm({})).toEqual({
      speech: false,
      dictation: false,
      voice: false,
    });
    expect(capabilitiesFromPcm({ outputPcm: true })).toEqual({
      speech: true,
      dictation: false,
      voice: false,
    });
    expect(capabilitiesFromPcm({ inputPcm: true, outputPcm: true })).toEqual({
      speech: true,
      dictation: true,
      voice: true,
    });
  });

  test('capabilities default closed and stay independent', () => {
    expect(deriveVoiceChrome({ session: 'idle' }).capabilities).toEqual({
      speech: false,
      dictation: false,
      voice: false,
    });
    expect(deriveVoiceChrome({
      session: 'idle',
      capabilities: { speech: true },
    }).capabilities).toEqual({
      speech: true,
      dictation: false,
      voice: false,
    });
  });

  test('clears endedReason while the session is live', () => {
    expect(deriveVoiceChrome({
      session: 'speaking',
      endedReason: 'finished',
    }).endedReason).toBeNull();
    expect(deriveVoiceChrome({
      session: 'idle',
      endedReason: 'finished',
    }).endedReason).toBe('finished');
    expect(deriveVoiceChrome({
      session: 'idle',
      endedReason: 'cancelled',
    }).endedReason).toBe('cancelled');
  });

  test('emits JSON-serializable chrome', () => {
    const chrome = deriveVoiceChrome({
      session: 'listening',
      inputLevel: 0.25,
      error: { message: 'denied' },
      capabilities: { voice: true },
    });
    expect(JSON.parse(JSON.stringify(chrome))).toEqual(chrome);
  });
});
