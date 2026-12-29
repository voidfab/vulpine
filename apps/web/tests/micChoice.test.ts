import { describe, expect, test } from 'bun:test';
import { testDouble } from './dom/harness';

import { MicrophonePcmStreamer } from '@voidfab/vulpine-voice-client';
import { loadMicChoice, micChoiceDefaults, micStreamerOptions, saveMicChoice, MIC_CHOICE_STORAGE_KEY, type MicDevice } from '../src/session/micChoice';

const MIXER: MicDevice = { deviceId: 'mixer-id-1', label: 'USB Mixer XS', kind: 'audioinput' };
const BUILTIN: MicDevice = { deviceId: 'builtin-id', label: 'MacBook Air Microphone', kind: 'audioinput' };

function memoryStorage(seed: Record<string, string> = {}) {
  const store = new Map(Object.entries(seed));
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    store,
  };
}

describe('Vigil mic choice', () => {
  test('env defaults: device, channel and raw capture', () => {
    expect(micChoiceDefaults({})).toEqual({ deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false });
    expect(micChoiceDefaults({ VITE_CODEC_MIC_DEVICE: 'USB Mixer XS', VITE_CODEC_MIC_CHANNEL: '3', VITE_CODEC_MIC_RAW: 'true' }))
      .toEqual({ deviceId: '', deviceLabel: 'USB Mixer XS', inputChannel: 3, rawCapture: true });
    expect(micChoiceDefaults({ VITE_CODEC_MIC_CHANNEL: '0' }).inputChannel).toBe(1);
    expect(micChoiceDefaults({ VITE_CODEC_MIC_CHANNEL: 'x' }).inputChannel).toBe(1);
  });

  test('a saved choice survives a reload and wins over the env defaults', () => {
    const storage = memoryStorage();
    const defaults = micChoiceDefaults({ VITE_CODEC_MIC_CHANNEL: '2' });
    expect(loadMicChoice(storage, defaults)).toEqual(defaults);
    saveMicChoice(storage, { deviceId: MIXER.deviceId, deviceLabel: MIXER.label, inputChannel: 1, rawCapture: true });
    expect(storage.store.has(MIC_CHOICE_STORAGE_KEY)).toBe(true);
    expect(loadMicChoice(storage, defaults)).toEqual({ deviceId: MIXER.deviceId, deviceLabel: MIXER.label, inputChannel: 1, rawCapture: true });
  });

  test('a broken or throwing store falls back to the defaults', () => {
    const defaults = micChoiceDefaults({});
    expect(loadMicChoice(memoryStorage({ [MIC_CHOICE_STORAGE_KEY]: '{not json' }), defaults)).toEqual(defaults);
    expect(loadMicChoice(memoryStorage({ [MIC_CHOICE_STORAGE_KEY]: '{"inputChannel":99}' }), defaults)).toEqual(defaults);
    const throwing = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    expect(loadMicChoice(throwing, defaults)).toEqual(defaults);
    expect(() => saveMicChoice(throwing, defaults)).not.toThrow();
  });

  test('the device resolves by id, then by label when the id rotated, else the default input', () => {
    const choice = { deviceId: 'stale-id', deviceLabel: 'USB Mixer XS', inputChannel: 1, rawCapture: true };
    expect(micStreamerOptions({ ...choice, deviceId: MIXER.deviceId }, [BUILTIN, MIXER]).deviceId).toBe(MIXER.deviceId);
    expect(micStreamerOptions(choice, [BUILTIN, MIXER]).deviceId).toBe(MIXER.deviceId);
    expect(micStreamerOptions(choice, [BUILTIN]).deviceId).toBe('');
    expect(micStreamerOptions({ ...choice, deviceLabel: '' }, []).deviceId).toBe('');
  });

  test('the chosen device and raw capture reach getUserMedia', async () => {
    const originalNavigator = globalThis.navigator;
    const originalAudioContext = globalThis.AudioContext;
    let constraints: MediaStreamConstraints | undefined;
    const track = { getSettings: () => ({ channelCount: 14, deviceId: MIXER.deviceId }), stop() {} };
    const stream = testDouble<MediaStream>({ getAudioTracks: () => [track], getTracks: () => [track] });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { mediaDevices: { getUserMedia: async (c: MediaStreamConstraints) => { constraints = c; return stream; } } },
    });
    Object.defineProperty(globalThis, 'AudioContext', { configurable: true, value: class { constructor() { throw new Error('stop here'); } } });
    try {
      const choice = { deviceId: 'stale-id', deviceLabel: MIXER.label, inputChannel: 1, rawCapture: true };
      const streamer = new MicrophonePcmStreamer(micStreamerOptions(choice, [BUILTIN, MIXER]));
      await expect(streamer.start()).rejects.toThrow('stop here');
      expect(constraints?.audio).toMatchObject({
        deviceId: { exact: MIXER.deviceId },
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      });
    } finally {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: originalNavigator });
      Object.defineProperty(globalThis, 'AudioContext', { configurable: true, value: originalAudioContext });
    }
  });

  test('the chosen input channel is the one the splitter routes', async () => {
    const originalNavigator = globalThis.navigator;
    const originalAudioContext = globalThis.AudioContext;
    const originalAudioWorkletNode = globalThis.AudioWorkletNode;
    const splitterConnections: Array<[number | undefined, number | undefined]> = [];
    let splitterOutputs = 0;
    const track = { getSettings: () => ({ channelCount: 14, deviceId: MIXER.deviceId }), stop() {} };
    const stream = testDouble<MediaStream>({ getAudioTracks: () => [track], getTracks: () => [track] });
    const node = () => ({ connect: () => {}, disconnect: () => {} });
    class FakeAudioContext {
      state = 'running';
      destination = {};
      audioWorklet = { addModule: async () => {} };
      createAnalyser() { return { ...node(), channelCount: 2, channelCountMode: 'max', channelInterpretation: 'speakers', fftSize: 0, smoothingTimeConstant: 0 }; }
      createMediaStreamSource() { return node(); }
      createChannelSplitter(outputs: number) {
        splitterOutputs = outputs;
        return { connect: (_d: unknown, output?: number, input?: number) => { splitterConnections.push([output, input]); }, disconnect: () => {} };
      }
      createGain() { return { gain: { value: 0 }, connect: () => {} }; }
      async close() { this.state = 'closed'; }
    }
    class FakeAudioWorkletNode { port = { onmessage: null }; connect() {} disconnect() {} }
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: async () => stream } } });
    Object.defineProperty(globalThis, 'AudioContext', { configurable: true, value: FakeAudioContext });
    Object.defineProperty(globalThis, 'AudioWorkletNode', { configurable: true, value: FakeAudioWorkletNode });
    try {
      const choice = { deviceId: MIXER.deviceId, deviceLabel: MIXER.label, inputChannel: 3, rawCapture: true };
      const streamer = new MicrophonePcmStreamer(micStreamerOptions(choice, [MIXER]));
      expect(await streamer.start()).toBe(true);
      expect(splitterOutputs).toBe(14);
      expect(splitterConnections).toEqual([[2, 0]]);
      streamer.stop();
    } finally {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: originalNavigator });
      Object.defineProperty(globalThis, 'AudioContext', { configurable: true, value: originalAudioContext });
      Object.defineProperty(globalThis, 'AudioWorkletNode', { configurable: true, value: originalAudioWorkletNode });
    }
  });
});
