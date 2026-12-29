import { describe, expect, test } from 'bun:test';

import { micChoiceDefaults } from '../src/session/micChoice';
import { GATEWAY_ENV_KEYS, gatewayEnv, VIGIL_ENV_KEYS, vigilEnv } from '../src/vigilEnv';

describe('Vigil build-time env, both spellings', () => {
  test('every key binds under the vigil spelling and under the old vigil spelling', () => {
    for (const key of VIGIL_ENV_KEYS) {
      expect(vigilEnv({ [`VITE_VULPINE_VIGIL_${key}`]: 'new' }, key)).toBe('new');
      expect(vigilEnv({ [`VITE_CODEC_${key}`]: 'old' }, key)).toBe('old');
      expect(vigilEnv({}, key)).toBeUndefined();
    }
  });

  test('the vigil spelling wins; an empty value falls through to the old one', () => {
    expect(vigilEnv({ VITE_VULPINE_VIGIL_OPERATOR_FACE: 'relay', VITE_CODEC_OPERATOR_FACE: 'scout' }, 'OPERATOR_FACE')).toBe('relay');
    expect(vigilEnv({ VITE_VULPINE_VIGIL_OPERATOR_FACE: '', VITE_CODEC_OPERATOR_FACE: 'scout' }, 'OPERATOR_FACE')).toBe('scout');
  });

  test('the six live names, no more', () => {
    expect([...VIGIL_ENV_KEYS].sort()).toEqual(['AUTO_MIC', 'BARGE_IN_MIN_LEVEL', 'MIC_CHANNEL', 'MIC_DEVICE', 'MIC_RAW', 'OPERATOR_FACE']);
  });

  test('the mic defaults bind under either spelling', () => {
    const fresh = micChoiceDefaults({ VITE_VULPINE_VIGIL_MIC_DEVICE: 'USB Mixer XS', VITE_VULPINE_VIGIL_MIC_CHANNEL: '3', VITE_VULPINE_VIGIL_MIC_RAW: 'true' });
    const old = micChoiceDefaults({ VITE_CODEC_MIC_DEVICE: 'USB Mixer XS', VITE_CODEC_MIC_CHANNEL: '3', VITE_CODEC_MIC_RAW: 'true' });
    expect(fresh).toEqual({ deviceId: '', deviceLabel: 'USB Mixer XS', inputChannel: 3, rawCapture: true });
    expect(old).toEqual(fresh);
    expect(micChoiceDefaults({ VITE_VULPINE_VIGIL_MIC_CHANNEL: '2', VITE_CODEC_MIC_CHANNEL: '5' }).inputChannel).toBe(2);
  });
});

describe('the gateway build-time env', () => {
  test('every key binds, and an unset one is undefined', () => {
    for (const key of GATEWAY_ENV_KEYS) {
      expect(gatewayEnv({ [`VITE_VULPINE_GATEWAY_${key}`]: 'new' }, key)).toBe('new');
      expect(gatewayEnv({}, key)).toBeUndefined();
    }
  });
});
