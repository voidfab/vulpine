import { describe, expect, test } from 'bun:test';
import React from 'react';
import type { MicrophoneCaptureFault, MicrophonePcmStreamer } from '../src/services/gatewayClient';
import { createSessionRefBag } from '../src/session/vigilSessionState';
import {
  createMicDeviceWatcher,
  createMicPermissionWatcher,
  createVigilMicController,
  useDisposableController,
  useVigilMicLifecycle,
  type MicPermissionStatusLike,
} from '../src/session/vigilMicLifecycle';
import { installDom, testDouble, waitFor } from './dom/harness';
import { applyStateAction, createTestMicFault, createVigilClientDouble, createVigilMicContext } from './dom/sessionHarness';

describe('vigilMicLifecycle hardening', () => {
  test('stale streamer callbacks after chooseMic are ignored, levels clamp to [0,1], and status/labels sanitize display text', async () => {
    let levelCb: ((level: number) => void) | undefined;
    let statusCb: ((status: string) => void) | undefined;
    let frameCb: ((data: {
      float32: Float32Array;
      chunksSent: number;
      samples: number;
      level: number;
      mode: 'auto' | 'manual';
      capturedAtPerformanceMs: number;
    }) => void) | undefined;
    let faultCb: ((fault: MicrophoneCaptureFault) => void) | undefined;
    let inputLevel = 0;
    let sttStatus = '';
    const sentFrames: unknown[] = [];

    const oldMic = testDouble<MicrophonePcmStreamer>({
      start: async () => true,
      stop: () => {},
      onLevel: (cb: (level: number) => void) => { levelCb = cb; return () => {}; },
      onStatus: (cb: (status: string) => void) => { statusCb = cb; return () => {}; },
      onAudioFrame: (cb: typeof frameCb) => { frameCb = cb; return () => {}; },
      onCaptureFault: (cb: (fault: MicrophoneCaptureFault) => void) => { faultCb = cb; return () => {}; },
    });

    const originalCtor = await import('../src/services/gatewayClient');
    const origProtoStart = originalCtor.MicrophonePcmStreamer.prototype.start;
    const origProtoStop = originalCtor.MicrophonePcmStreamer.prototype.stop;
    const origProtoOnLevel = originalCtor.MicrophonePcmStreamer.prototype.onLevel;
    const origProtoOnStatus = originalCtor.MicrophonePcmStreamer.prototype.onStatus;
    const origProtoOnFrame = originalCtor.MicrophonePcmStreamer.prototype.onAudioFrame;
    const origProtoOnFault = originalCtor.MicrophonePcmStreamer.prototype.onCaptureFault;

    originalCtor.MicrophonePcmStreamer.prototype.start = oldMic.start;
    originalCtor.MicrophonePcmStreamer.prototype.stop = oldMic.stop;
    originalCtor.MicrophonePcmStreamer.prototype.onLevel = oldMic.onLevel;
    originalCtor.MicrophonePcmStreamer.prototype.onStatus = oldMic.onStatus;
    originalCtor.MicrophonePcmStreamer.prototype.onAudioFrame = oldMic.onAudioFrame;
    originalCtor.MicrophonePcmStreamer.prototype.onCaptureFault = oldMic.onCaptureFault;

    try {
      const bridge = createVigilClientDouble({
        sendMicrophoneAudioFrame: (data) => { sentFrames.push(data); },
      });
      const ctx = createVigilMicContext({
        deps: { bridge: { current: bridge } },
        gatewayMic: { current: undefined },
        autoMicEnabledRef: { current: false },
        setInputLevel: applyStateAction(() => inputLevel, (v) => { inputLevel = v; }),
        setSttStatus: applyStateAction(() => sttStatus, (v) => { sttStatus = v; }),
        startCapture: undefined,
        enumerateDevices: async () => [
          { deviceId: 'mic-a', label: '\x1b[31mStudio\u202e Mic\n', kind: 'audioinput' },
        ],
      });
      const ctrl = createVigilMicController(ctx);
      await ctrl.startListening(false);
      expect(levelCb).toBeDefined();
      expect(statusCb).toBeDefined();
      expect(frameCb).toBeDefined();
      expect(faultCb).toBeDefined();
      expect(ctx.micDevicesRef.current[0]?.label).toBe('Studio Mic');

      levelCb!(Number.NaN);
      expect(inputLevel).toBe(0);
      levelCb!(Number.POSITIVE_INFINITY);
      expect(inputLevel).toBe(0);
      levelCb!(-0.4);
      expect(inputLevel).toBe(0);
      levelCb!(2.5);
      expect(inputLevel).toBe(1);

      statusCb!('\x1b[33mReady\u202e\r\nnow');
      expect(sttStatus).toBe('Ready now');

      ctrl.chooseMic({ deviceId: '', deviceLabel: '\x1b[32mDefault\u202e', inputChannel: 1, rawCapture: false });
      expect(ctx.micChoiceRef.current.deviceLabel).toBe('Default');
      expect(inputLevel).toBe(0);
      const statusAfterSwitch = sttStatus;
      levelCb!(0.85);
      statusCb!('stale status from dead mic');
      frameCb!({
        float32: new Float32Array([0.1, 0.2]),
        chunksSent: 1,
        samples: 2,
        level: 0.5,
        mode: 'auto',
        capturedAtPerformanceMs: 10,
      });
      expect(inputLevel).toBe(0);
      expect(sttStatus).toBe(statusAfterSwitch);
      expect(sentFrames).toHaveLength(0);
    } finally {
      originalCtor.MicrophonePcmStreamer.prototype.start = origProtoStart;
      originalCtor.MicrophonePcmStreamer.prototype.stop = origProtoStop;
      originalCtor.MicrophonePcmStreamer.prototype.onLevel = origProtoOnLevel;
      originalCtor.MicrophonePcmStreamer.prototype.onStatus = origProtoOnStatus;
      originalCtor.MicrophonePcmStreamer.prototype.onAudioFrame = origProtoOnFrame;
      originalCtor.MicrophonePcmStreamer.prototype.onCaptureFault = origProtoOnFault;
    }
  });

  test('startListening isolates throwing unlock/sfx.play and sanitizes failure errors', async () => {
    let captureError: string | null = null;
    let sttStatus = '';
    const ctx = createVigilMicContext({
      deps: {
        player: { current: testDouble({ unlock: () => { throw new Error('audio locked'); } }) },
        sfx: {
          unlock: () => { throw new Error('sfx locked'); },
          play: () => Promise.reject(new Error('autoplay rejected')),
        },
      },
      setMicCaptureError: applyStateAction(() => captureError, (v) => { captureError = v; }),
      setSttStatus: applyStateAction(() => sttStatus, (v) => { sttStatus = v; }),
      startCapture: async () => { throw new Error('\x1b[31mDenied\u202e\naccess'); },
    });
    const ctrl = createVigilMicController(ctx);
    await ctrl.startListening(false);
    expect(captureError).toBe('Denied access');
    expect(sttStatus).toBe('Denied access');
  });

  test('throwing gatewayMic.stop() does not abort stopCaptureForGate, chooseMic, or retryMicrophone', async () => {
    let inputLevel = 0.7;
    let sttStatus = '';
    const throwingMic = testDouble<MicrophonePcmStreamer>({
      stop: () => { throw new Error('AudioContext closed'); },
    });
    const ctx = createVigilMicContext({
      deps: { connectedRef: { current: false } },
      autoMicEnabledRef: { current: false },
      gatewayMic: { current: throwingMic },
      listeningActive: { current: true },
      setInputLevel: applyStateAction(() => inputLevel, (v) => { inputLevel = v; }),
      setSttStatus: applyStateAction(() => sttStatus, (v) => { sttStatus = v; }),
      startCapture: async () => true,
    });
    const ctrl = createVigilMicController(ctx);
    expect(() => ctrl.chooseMic({ deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false })).not.toThrow();
    expect(inputLevel).toBe(0);

    ctx.gatewayMic.current = throwingMic;
    await expect(ctrl.retryMicrophone()).resolves.toBeUndefined();
    expect(sttStatus).toContain('Microphone allowed');
  });

  test('refreshMicDevices skips malformed entries and non-array responses cleanly', async () => {
    let devices = [{ deviceId: 'keep', label: 'Keep', kind: 'audioinput' }];
    const micDevicesRef = { current: devices };
    const ctx = createVigilMicContext({
      micDevicesRef,
      setMicDevices: applyStateAction(() => devices, (v) => { devices = v; micDevicesRef.current = v; }),
      enumerateDevices: async () => testDouble<[]>(null),
    });
    const ctrl = createVigilMicController(ctx);
    await ctrl.refreshMicDevices();
    expect(ctx.micDevicesRef.current).toEqual([{ deviceId: 'keep', label: 'Keep', kind: 'audioinput' }]);

    ctx.enumerateDevices = async () => [
      testDouble<{ deviceId: string; label: string; kind: string }>(null),
      { deviceId: testDouble<string>(123), label: 'Bad', kind: 'audioinput' },
      { deviceId: 'ok-1', label: 'Clean\u0007Mic', kind: 'audioinput' },
      { deviceId: 'out-1', label: 'Speaker', kind: 'audiooutput' },
    ];
    await ctrl.refreshMicDevices();
    expect(ctx.micDevicesRef.current).toEqual([{ deviceId: 'ok-1', label: 'CleanMic', kind: 'audioinput' }]);
  });

  test('createMicDeviceWatcher isolates throwing event listeners and createMicPermissionWatcher skips post-dispose stopCaptureForGate', async () => {
    const ctx = createVigilMicContext({
      listeningActive: { current: true },
    });
    const watcher = createMicDeviceWatcher(
      { current: ctx },
      {
        enumerateDevices: async () => [],
        addEventListener: () => { throw new Error('blocked add'); },
        removeEventListener: () => { throw new Error('blocked remove'); },
      },
    );
    expect(() => watcher.dispose()).not.toThrow();

    let stops = 0;
    const permCtx = createVigilMicContext({
      listeningActive: { current: true },
      gatewayMic: { current: testDouble({ stop: () => { stops += 1; } }) },
    });
    let permWatcher!: { dispose: () => void };
    permCtx.setMicFault = createTestMicFault(permCtx.micFaultRef, () => {
      permWatcher.dispose();
    });
    const deniedStatus: MicPermissionStatusLike = { state: 'denied' };
    permWatcher = createMicPermissionWatcher(
      { current: permCtx },
      { query: () => Promise.resolve(deniedStatus) },
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(stops).toBe(0);
    expect(permCtx.listeningActive.current).toBe(true);
  });

  test('useDisposableController clears ref even when dispose() throws', async () => {
    const dom = await installDom();
    try {
      let refBox: { current: { dispose: () => void } | null } | null = null;
      function Harness() {
        refBox = useDisposableController(() => ({
          dispose: () => { throw new Error('dispose boom'); },
        }));
        return React.createElement('div', null, 'ok');
      }
      const mounted = await dom.render(React.createElement(Harness));
      await waitFor(() => refBox?.current !== null, 500, 'useDisposableController effect');
      expect(refBox!.current).not.toBeNull();
      expect(() => mounted.unmount()).not.toThrow();
      expect(refBox!.current).toBeNull();
    } finally {
      await dom.uninstall();
    }
  });

  test('useVigilMicLifecycle syncs autoMicEnabledRef and pttActiveRef synchronously before re-render', async () => {
    const dom = await installDom();
    try {
      let mic!: ReturnType<typeof useVigilMicLifecycle>;
      let transcriptCalls = 0;
      const client = createVigilClientDouble();
      const refs = createSessionRefBag();
      refs.connectedRef.current = true;
      function Harness() {
        mic = useVigilMicLifecycle({
          initialAutoMicEnabled: false,
          bridge: { current: client },
          player: refs.player,
          phaseRef: refs.phaseRef,
          wireNoticesRef: refs.wireNoticesRef,
          connectedRef: refs.connectedRef,
          now: () => '12:00:00',
          setTranscript: () => { transcriptCalls += 1; },
          answer: () => {},
          sfx: { unlock: () => {}, play: async () => {} },
        });
        return React.createElement('div', null, 'ok');
      }
      const mounted = await dom.render(React.createElement(Harness));
      await waitFor(() => mic !== undefined, 500, 'useVigilMicLifecycle render');
      expect(mic.autoMicEnabledRef.current).toBe(false);
      mic.setAutoMicEnabled(true);
      expect(mic.autoMicEnabledRef.current).toBe(true);
      mic.setAutoMicEnabled((prev) => !prev);
      expect(mic.autoMicEnabledRef.current).toBe(false);

      mic.setPttActive(true);
      await mic.startListening(true);
      expect(transcriptCalls).toBe(0);
      mounted.unmount();
    } finally {
      await dom.uninstall();
    }
  });
});
