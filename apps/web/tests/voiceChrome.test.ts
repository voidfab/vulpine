import { describe, expect, test } from 'bun:test';

import {
  agentRuntimeFromVigil,
  clientTransportFromVigil,
  vigilPortraitActivity,
  vigilVoiceChrome,
  phaseLedMode,
} from '../src/voiceChrome';

describe('vigilVoiceChrome', () => {
  test('projects every accepted interaction phase without losing its semantic identity', () => {
    const expectations = [
      ['idle', 'idle'],
      ['listening', 'listening'],
      ['armed', 'listening'],
      ['thinking', 'thinking'],
      ['speaking', 'speaking'],
      ['interrupted', 'listening'],
    ] as const;
    for (const [session, presentation] of expectations) {
      const chrome = vigilVoiceChrome({ session });
      expect(chrome.session).toBe(session);
      expect(chrome.presentation).toBe(presentation);
    }
  });

  test('is the only path from session plus levels into portrait activity and LED', () => {
    const connecting = vigilVoiceChrome({
      session: 'connecting',
      inputLevel: 0.8,
      outputLevel: 0.4,
    });
    expect(connecting.session).toBe('connecting');
    expect(connecting.presentation).toBe('idle');
    expect(vigilPortraitActivity(connecting.presentation)).toEqual({ support: false, operator: false });
    expect(phaseLedMode(connecting.session)).toBe('watch');

    const interrupted = vigilVoiceChrome({
      session: 'interrupted',
      inputLevel: 0.5,
    });
    expect(interrupted.presentation).toBe('listening');
    expect(vigilPortraitActivity(interrupted.presentation)).toEqual({ support: false, operator: true });
    expect(interrupted.effectiveLevel).toBe(0.5);
    expect(phaseLedMode(interrupted.session)).toBe('on');

    const thinking = vigilVoiceChrome({ session: 'thinking' });
    expect(vigilPortraitActivity(thinking.presentation)).toEqual({ support: false, operator: false });
    expect(phaseLedMode(thinking.session)).toBe('watch');

    const speaking = vigilVoiceChrome({
      session: 'speaking',
      outputLevel: 0.9,
    });
    expect(vigilPortraitActivity(speaking.presentation)).toEqual({ support: true, operator: false });
    expect(speaking.effectiveLevel).toBe(0.9);
    expect(phaseLedMode(speaking.session)).toBe('blinking');

    const armed = vigilVoiceChrome({ session: 'armed' });
    expect(vigilPortraitActivity(armed.presentation)).toEqual({ support: false, operator: true });
  });

  test('zeros I/O levels when reduced motion is active', () => {
    const chrome = vigilVoiceChrome({
      session: 'listening',
      inputLevel: 0.7,
      outputLevel: 0.6,
      prefersReducedMotion: true,
    });
    expect(chrome.reducedMotionActive).toBe(true);
    expect(chrome.inputLevel).toBe(0);
    expect(chrome.outputLevel).toBe(0);
    expect(chrome.effectiveLevel).toBe(0);
  });

  test('routes error metadata onto chrome without presenting connected', () => {
    const chrome = vigilVoiceChrome({
      session: 'error',
      error: { message: 'gateway lost' },
    });
    expect(chrome.session).toBe('error');
    expect(chrome.presentation).toBe('idle');
    expect(chrome.endedReason).toBe('error');
    expect(chrome.error?.message).toBe('gateway lost');
    expect(vigilPortraitActivity(chrome.presentation)).toEqual({ support: false, operator: false });
  });

  test('declares PCM speech, dictation, and voice capabilities', () => {
    expect(vigilVoiceChrome({ session: 'idle' }).capabilities).toEqual({
      speech: true,
      dictation: true,
      voice: true,
    });
  });
});

describe('client and agent status', () => {
  test('keeps client and agent as two aggregates', () => {
    expect(clientTransportFromVigil(false, 'connecting')).toBe('connecting');
    expect(clientTransportFromVigil(true, 'listening')).toBe('ready');
    expect(clientTransportFromVigil(false, 'error')).toBe('error');
    expect(clientTransportFromVigil(false, 'idle')).toBe('disconnected');
    expect(agentRuntimeFromVigil(false, 'connecting')).toBe('connecting');
    expect(agentRuntimeFromVigil(true, 'speaking')).toBe('ready');
    expect(agentRuntimeFromVigil(false, 'idle')).toBe('disconnected');
  });
});
