import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MicrophoneCaptureFault } from '@voidfab/vulpine-voice-client';
import { initialPluginStates, readPlugins } from '@voidfab/vulpine-voice-client/presentation';
import { testDouble } from './dom/harness';
import { applyStateAction, createTestMicFault, createVigilClientDouble, createVigilMicContext } from './dom/sessionHarness';
import { MIC_BLOCKED, MIC_GONE, MIC_MISSING } from '../src/session/actionGate';
import { NO_VOICE_PROFILES } from '../src/session/sessionChoices';
import {
  bindMicCaptureFault,
  canConfirmDeviceChoice,
  deviceChoiceLifecycle,
  isSelectableDevice,
} from '../src/deviceSelection';
import { resolveCamera, type CameraDevice } from '../src/effects/cameraChoice';
import { CameraCapture, type CameraState, type CameraStream, type MediaDevicesLike } from '../src/effects/useCamera';
import { resolveMicDevice, type MicDevice } from '../src/session/micChoice';
import {
  createMicDeviceWatcher,
  createMicPermissionWatcher,
  createVigilMicController,
  type MicPermissionStatusLike,
} from '../src/session/vigilMicLifecycle';
import { LookOptions } from '../src/operations/sections/LookOptions';
import { MinimalSettingsPanel } from '../src/operations/MinimalSettingsPanel';
import { readVigilSettings } from '../src/settings';
import { vigilVoiceChrome } from '../src/voiceChrome';
import type { VigilOptions } from '../src/operations/vigilOptions';
import type { OperationsPanelProps } from '../src/operations/OperationsPanel';

const noop = () => {};

describe('DevicePicker / deviceLifecycle stale-ended guards in Vigil mic and camera selectors', () => {
  test('isSelectableDevice and canConfirmDeviceChoice reject stale, ended, and missing devices while allowing live and default', () => {
    const liveMic: MicDevice = { deviceId: 'mic-live', label: 'Studio Mic', kind: 'audioinput', readyState: 'live' };
    const endedMic: MicDevice = { deviceId: 'mic-ended', label: 'Unplugged USB', kind: 'audioinput', readyState: 'ended' };
    const staleMic: MicDevice = { deviceId: 'mic-stale', label: 'Stale Mic', kind: 'audioinput', stale: true };

    expect(isSelectableDevice(liveMic, 'audioinput')).toBe(true);
    expect(isSelectableDevice(endedMic, 'audioinput')).toBe(false);
    expect(isSelectableDevice(staleMic, 'audioinput')).toBe(false);

    const devices = [liveMic, endedMic, staleMic];
    expect(canConfirmDeviceChoice(devices, 'audioinput', '')).toBe(true);
    expect(canConfirmDeviceChoice(devices, 'audioinput', 'mic-live')).toBe(true);
    expect(canConfirmDeviceChoice(devices, 'audioinput', 'mic-ended')).toBe(false);
    expect(canConfirmDeviceChoice(devices, 'audioinput', 'mic-stale')).toBe(false);
    expect(canConfirmDeviceChoice(devices, 'audioinput', 'mic-unplugged')).toBe(false);

    expect(deviceChoiceLifecycle({ devices, kind: 'audioinput', selectedDeviceId: 'mic-ended' })).toMatchObject({
      phase: 'stale',
      retire: true,
      interactive: false,
    });
  });

  test('resolveMicDevice and resolveCamera never pick stale or ended inputs', () => {
    const endedMic: MicDevice = { deviceId: 'm1', label: 'USB Mic', kind: 'audioinput', readyState: 'ended' };
    const staleMic: MicDevice = { deviceId: 'm2', label: 'Stale Mic', kind: 'audioinput', stale: true };
    const liveMic: MicDevice = { deviceId: 'm3', label: 'Built-in Mic', kind: 'audioinput', readyState: 'live' };
    expect(resolveMicDevice({ deviceId: 'm1', deviceLabel: 'USB Mic', inputChannel: 1, rawCapture: false }, [endedMic, liveMic])).toBe('');
    expect(resolveMicDevice({ deviceId: 'm2', deviceLabel: 'Stale Mic', inputChannel: 1, rawCapture: false }, [staleMic, liveMic])).toBe('');
    expect(resolveMicDevice({ deviceId: 'm3', deviceLabel: 'Built-in Mic', inputChannel: 1, rawCapture: false }, [endedMic, liveMic])).toBe('m3');

    const endedCam: CameraDevice = { deviceId: 'c1', label: 'USB Cam', kind: 'videoinput', readyState: 'ended' };
    const staleCam: CameraDevice = { deviceId: 'c2', label: 'FaceTime HD Camera', kind: 'videoinput', stale: true };
    const liveCam: CameraDevice = { deviceId: 'c3', label: 'Logitech BRIO', kind: 'videoinput', readyState: 'live' };
    expect(resolveCamera({ deviceId: 'c1', deviceLabel: 'USB Cam' }, [endedCam, staleCam, liveCam])).toEqual({
      deviceId: 'c3',
      pick: 'auto',
      phones: 0,
    });
  });

  test('CameraCapture retires live stream on track ended event, pre-ended track, and devicechange removal', async () => {
    let endedHandler: (() => void) | null = null;
    const stopped: boolean[] = [];
    let currentReadyState: 'live' | 'ended' = 'live';
    let enumerated: CameraDevice[] = [{ deviceId: 'cam-1', label: 'FaceTime HD Camera', kind: 'videoinput', readyState: 'live' }];

    const makeDevices = (): MediaDevicesLike => ({
      enumerateDevices: () => Promise.resolve(enumerated),
      getUserMedia: () => {
        const track = {
          label: 'FaceTime HD Camera',
          get readyState() {
            return currentReadyState;
          },
          stop: () => {
            stopped.push(true);
            currentReadyState = 'ended';
          },
          addEventListener: (_type: 'ended', listener: () => void) => {
            endedHandler = listener;
          },
          removeEventListener: (_type: 'ended', listener: () => void) => {
            if (endedHandler === listener) endedHandler = null;
          },
          getSettings: () => ({ deviceId: 'cam-1', width: 1280, height: 720 }),
        };
        const stream: CameraStream = { getTracks: () => [track], getVideoTracks: () => [track] };
        return Promise.resolve(stream);
      },
    });

    const states: CameraState[] = [];
    const traces: Array<{ state?: string; reason?: string }> = [];
    const cam = new CameraCapture(makeDevices(), (s) => states.push(s), (_ev, data) => {
      traces.push({
        state: typeof data.state === 'string' ? data.state : undefined,
        reason: typeof data.reason === 'string' ? data.reason : undefined,
      });
    });
    const video = testDouble<{ srcObject: CameraStream | MediaProvider | null; muted: boolean; playsInline: boolean; play(): Promise<void> }>({
      srcObject: null,
      muted: false,
      playsInline: false,
      play: () => Promise.resolve(),
    });

    await cam.start(video);
    expect(states).toEqual(['starting', 'live']);
    expect(endedHandler).not.toBeNull();

    currentReadyState = 'ended';
    endedHandler!();
    expect(states.at(-1)).toBe('off');
    expect(video.srcObject).toBeNull();
    expect(traces.at(-1)).toMatchObject({ state: 'off', reason: 'track_ended' });
    expect(endedHandler).toBeNull();

    currentReadyState = 'live';
    await cam.start(video);
    expect(states.at(-1)).toBe('live');
    enumerated = [];
    await cam.listCameras();
    expect(states.at(-1)).toBe('off');
    expect(video.srcObject).toBeNull();
    expect(traces.at(-1)).toMatchObject({ state: 'off', reason: 'device_stale' });

    enumerated = [{ deviceId: 'cam-1', label: 'FaceTime HD Camera', kind: 'videoinput', readyState: 'live' }];
    currentReadyState = 'ended';
    await cam.start(video);
    expect(states.at(-1)).toBe('no-device');
    expect(video.srcObject).toBeNull();
    expect(stopped.length).toBeGreaterThanOrEqual(3);
  });

  test('MinimalSettingsPanel and LookOptions mark stale/ended devices disabled and expose stale lifecycle', () => {
    const staleMic: MicDevice = { deviceId: 'mic-1', label: 'Old USB Mic', kind: 'audioinput', readyState: 'ended' };
    const liveMic: MicDevice = { deviceId: 'mic-2', label: 'Built-in Mic', kind: 'audioinput', readyState: 'live' };

    const session = testDouble<OperationsPanelProps['session']>({
      connected: true,
      phase: 'idle',
      error: null,
      micFault: '',
      sttStatus: 'Ready',
      pttActive: false,
      autoMicEnabled: false,
      inputLevel: 0,
      micChoice: { deviceId: 'mic-1', deviceLabel: 'Old USB Mic', inputChannel: 1, rawCapture: false },
      micDevices: [staleMic, liveMic],
      chooseMic: noop,
      refreshMicDevices: async () => {},
      startPushToTalk: async () => {},
      stopTalking: noop,
      retryMicrophone: async () => {},
      toggleAutoMic: noop,
      interrupt: noop,
      testCall: noop,
      newCall: noop,
      reconnect: noop,
      supportCharacter: 'operator',
      characters: [],
      voiceProfiles: NO_VOICE_PROFILES,
      switchVoice: () => false,
      linkRow: 'linked',
      sessionId: 's1',
      llmModel: 'codex',
      pendingModel: '',
      availableModels: [],
      switchModel: noop,
      diagnostics: [],
      clearDiagnostics: noop,
      observing: null,
      wire: { sttBanner: null, micReason: null, door: null, read: null, position: null, waking: null, progress: null },
    });

    const settingsHtml = renderToStaticMarkup(
      <MinimalSettingsPanel
        initialTab="voice"
        session={session}
        chrome={vigilVoiceChrome({ session: 'idle' })}
        plugins={readPlugins(initialPluginStates, 0)}
        runtime={testDouble<OperationsPanelProps['runtime']>({
          agent: 'operator',
          gatewayUrl: 'ws://127.0.0.1:8780/voice',
          workspace: '',
          loadout: 'vigil',
          bargeInMinimumLevel: 0.1,
          debugTraces: false,
        })}
        frameChoice="minimal"
        activeFrame="minimal"
        onChooseFrame={noop}
        onCopyTranscript={noop}
        onCopyDiagnostics={noop}
        onClose={noop}
      />,
    );
    expect(settingsHtml).toContain('data-device-lifecycle="stale"');
    expect(settingsHtml).toContain('value="mic-1" disabled=""');
    expect(settingsHtml).toContain('Old USB Mic (unavailable)');

    const staleCam: CameraDevice = { deviceId: 'cam-1', label: 'Unplugged Cam', kind: 'videoinput', stale: true };
    const options: VigilOptions = {
      settings: readVigilSettings({ env: {}, search: '', origin: 'http://127.0.0.1:5173', storage: null }),
      update: noop,
      portraitStatus: '',
      supportRig: undefined,
      rigNames: [],
      roamNow: false,
      setRoamNow: noop,
      supportEffect: null,
      effectStats: null,
      operatorFeed: {},
      lastRig: null,
      reportRig: noop,
      caption: '',
      applyObserve: noop,
      clipRoute: false,
      setClipRoute: noop,
      camera: {
        state: 'off',
        word: 'off',
        start: noop,
        stop: noop,
        choice: { deviceId: 'cam-1', deviceLabel: 'Unplugged Cam' },
        cameras: [staleCam],
        choose: noop,
        refresh: noop,
      },
    };
    const lookHtml = renderToStaticMarkup(<LookOptions options={options} vigil={{ requestAvatar: noop }} />);
    expect(lookHtml).toContain('data-device-lifecycle="stale"');
    expect(lookHtml).toContain('value="cam-1" disabled=""');
    expect(lookHtml).toContain('Unplugged Cam (unavailable)');
  });

  test('active Vigil mic retires immediately via stopCaptureForGate on track_ended without devicechange', async () => {
    let faultCb: ((fault: MicrophoneCaptureFault) => void) | null = null;
    const fakeStreamer = {
      onCaptureFault(cb: (fault: MicrophoneCaptureFault) => void) {
        faultCb = cb;
      },
    };
    let isCurrent = true;
    let selectedDeviceId = 'usb-mic-1';
    let stopped = 0;
    const retired: Array<{ fault: string; effectiveFault: string; deviceId: string }> = [];

    bindMicCaptureFault(fakeStreamer, {
      isCurrent: () => isCurrent,
      selectedDeviceId: () => selectedDeviceId,
      apiFault: '',
      stopCaptureForGate: () => {
        stopped += 1;
      },
      onRetired: (fault, effectiveFault, deviceId) => {
        retired.push({ fault, effectiveFault, deviceId });
      },
    });

    expect(faultCb).not.toBeNull();

    faultCb!({ kind: 'exact_zero', zeroSeconds: 3 });
    expect(stopped).toBe(0);
    expect(retired).toEqual([]);

    faultCb!({ kind: 'track_ended' });
    expect(stopped).toBe(1);
    expect(retired).toEqual([{ fault: MIC_GONE, effectiveFault: MIC_GONE, deviceId: 'usb-mic-1' }]);

    selectedDeviceId = '';
    faultCb!({ kind: 'track_ended' });
    expect(stopped).toBe(2);
    expect(retired[1]).toEqual({ fault: MIC_MISSING, effectiveFault: MIC_MISSING, deviceId: '' });

    isCurrent = false;
    faultCb!({ kind: 'track_ended' });
    expect(stopped).toBe(2);
    expect(retired).toHaveLength(2);

    const originalNavigator = globalThis.navigator;
    const originalAudioContext = globalThis.AudioContext;
    const originalAudioWorkletNode = globalThis.AudioWorkletNode;
    let trackEndedListener: (() => void) | null = null;
    let trackStopped = 0;
    let trackReadyState: 'live' | 'ended' = 'live';
    const pinnedDevice: MicDevice = { deviceId: 'usb-mic-1', label: 'USB Mic', kind: 'audioinput' };
    const track = {
      get readyState() { return trackReadyState; },
      getSettings: () => ({ channelCount: 1, deviceId: pinnedDevice.deviceId }),
      stop: () => {
        trackStopped += 1;
        trackReadyState = 'ended';
      },
      addEventListener: (type: string, listener: () => void) => {
        if (type === 'ended') trackEndedListener = listener;
      },
      removeEventListener: (type: string, listener: () => void) => {
        if (type === 'ended' && trackEndedListener === listener) trackEndedListener = null;
      },
    };
    const stream = testDouble<MediaStream>({ getAudioTracks: () => [track], getTracks: () => [track] });
    const node = () => ({ connect: () => {}, disconnect: () => {} });
    class FakeAudioContext {
      state = 'running';
      destination = {};
      audioWorklet = { addModule: async () => {} };
      createAnalyser() {
        return { ...node(), channelCount: 1, channelCountMode: 'max', channelInterpretation: 'speakers', fftSize: 0, smoothingTimeConstant: 0 };
      }
      createMediaStreamSource() { return node(); }
      createChannelSplitter() { return node(); }
      createGain() { return { gain: { value: 0 }, connect: () => {} }; }
      async close() { this.state = 'closed'; }
    }
    class FakeAudioWorkletNode { port = { onmessage: null }; connect() {} disconnect() {} }
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: async () => stream,
          enumerateDevices: async () => [pinnedDevice],
        },
      },
    });
    Object.defineProperty(globalThis, 'AudioContext', { configurable: true, value: FakeAudioContext });
    Object.defineProperty(globalThis, 'AudioWorkletNode', { configurable: true, value: FakeAudioWorkletNode });
    try {
      let micFault = '';
      let inputLevel = 0.5;
      const traces: Array<{ event: string; data?: { reason?: string; deviceId?: string } }> = [];
      const listeningActive = { current: false };
      const captureGeneration = { current: 0 };
      const micFaultRef = { current: '' };
      const client = createVigilClientDouble({
        trace: (event, data) => {
          traces.push({
            event,
            data: data && typeof data === 'object'
              ? {
                  reason: typeof data.reason === 'string' ? data.reason : undefined,
                  deviceId: typeof data.deviceId === 'string' ? data.deviceId : undefined,
                }
              : undefined,
          });
        },
      });
      const lifecycleCtx = createVigilMicContext({
        deps: { bridge: { current: client } },
        gatewayMic: { current: undefined },
        listeningActive,
        captureGeneration,
        micChoiceRef: { current: { deviceId: pinnedDevice.deviceId, deviceLabel: pinnedDevice.label, inputChannel: 1, rawCapture: false } },
        micDevicesRef: { current: [pinnedDevice] },
        micFaultRef,
        setInputLevel: applyStateAction(() => inputLevel, (next) => { inputLevel = next; }),
        setMicFault: createTestMicFault(micFaultRef, (next) => {
          micFault = next;
        }),
        startCapture: undefined,
        enumerateDevices: async () => [pinnedDevice],
      });
      const controller = createVigilMicController(lifecycleCtx);
      await controller.startListening(false);
      expect(listeningActive.current).toBe(true);
      expect(lifecycleCtx.gatewayMic.current).toBeDefined();
      expect(trackEndedListener).not.toBeNull();

      const genBeforeUnplug = captureGeneration.current;
      trackReadyState = 'ended';
      trackEndedListener!();
      expect(listeningActive.current).toBe(false);
      expect(captureGeneration.current).toBe(genBeforeUnplug + 1);
      expect(trackStopped).toBeGreaterThanOrEqual(1);
      expect(inputLevel).toBe(0);
      expect(micFault).toBe(MIC_GONE);
      expect(traces).toContainEqual({
        event: 'gateway_mic_track_ended',
        data: { reason: 'track_ended', deviceId: 'usb-mic-1' },
      });
    } finally {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: originalNavigator });
      Object.defineProperty(globalThis, 'AudioContext', { configurable: true, value: originalAudioContext });
      Object.defineProperty(globalThis, 'AudioWorkletNode', { configurable: true, value: originalAudioWorkletNode });
    }
  });

  test('createMicDeviceWatcher fences out-of-order enumerateDevices, rejection, rapid devicechange MIC_GONE, chooseMic, and unmount races', async () => {
    const makeDeferred = <T,>() => {
      let resolve!: (value: T) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };

    let micDevices: MicDevice[] = [];
    let micChoice = { deviceId: 'mic-1', deviceLabel: 'USB Mic', inputChannel: 1, rawCapture: false };
    let micFault = '';
    let micStops = 0;
    const listeningActive = { current: true };
    const micFaultRef = { current: '' };
    const micPermissionRef = { current: 'granted' };
    const captureGeneration = { current: 0 };
    const deviceRefreshSeq = { current: 0 };
    const micDevicesRef = { current: micDevices };
    const micDevicesEnumeratedRef = { current: false };
    const micChoiceRef = { current: micChoice };
    const setMicFault = createTestMicFault(micFaultRef, (next) => {
      micFault = next;
    });
    const ctx = createVigilMicContext({
      deps: { initialAutoMicEnabled: false, bridge: { current: undefined }, player: { current: undefined } },
      autoMicEnabledRef: { current: false },
      listeningActive,
      gatewayMic: { current: testDouble({ stop: () => { micStops += 1; } }) },
      captureGeneration,
      deviceRefreshSeq,
      micChoiceRef,
      micDevicesRef,
      micDevicesEnumeratedRef,
      micFaultRef,
      micPermissionRef,
      setMicChoice: applyStateAction(() => micChoice, (v) => { micChoice = v; micChoiceRef.current = v; }),
      setMicDevices: applyStateAction(() => micDevices, (v) => { micDevices = v; micDevicesRef.current = v; }),
      setMicFault,
      storage: undefined,
    });

    const queue: Array<ReturnType<typeof makeDeferred<MicDevice[]>>> = [];
    let deviceChangeListener: (() => void) | null = null;
    const devicesSource = {
      enumerateDevices: () => {
        const d = makeDeferred<MicDevice[]>();
        queue.push(d);
        return d.promise;
      },
      addEventListener: (_type: 'devicechange', fn: () => void) => {
        deviceChangeListener = fn;
      },
      removeEventListener: (_type: 'devicechange', fn: () => void) => {
        if (deviceChangeListener === fn) deviceChangeListener = null;
      },
    };

    const watcher = createMicDeviceWatcher({ current: ctx }, devicesSource);
    expect(queue).toHaveLength(1);
    expect(deviceChangeListener).not.toBeNull();

    deviceChangeListener!();
    expect(queue).toHaveLength(2);
    const liveMic: MicDevice = { deviceId: 'mic-1', label: 'USB Mic', kind: 'audioinput' };
    queue[1]!.resolve([liveMic]);
    await Promise.resolve();
    await Promise.resolve();
    expect(micDevices).toEqual([liveMic]);
    expect(micDevicesEnumeratedRef.current).toBe(true);
    expect(listeningActive.current).toBe(true);
    expect(micStops).toBe(0);

    queue[0]!.resolve([]);
    await Promise.resolve();
    await Promise.resolve();
    expect(micDevices).toEqual([liveMic]);
    expect(listeningActive.current).toBe(true);
    expect(micStops).toBe(0);
    expect(micFault).toBe('');

    deviceChangeListener!();
    expect(queue).toHaveLength(3);
    queue[2]!.reject(new Error('transient enumeration failure'));
    await Promise.resolve();
    await Promise.resolve();
    expect(micDevices).toEqual([liveMic]);
    expect(listeningActive.current).toBe(true);
    expect(micStops).toBe(0);
    expect(micFault).toBe('');

    listeningActive.current = false;
    setMicFault(MIC_GONE);
    deviceChangeListener!();
    expect(micFault).toBe('');
    deviceChangeListener!();
    expect(queue).toHaveLength(5);
    queue[4]!.resolve([]);
    await Promise.resolve();
    await Promise.resolve();
    expect(micFault).toBe(MIC_GONE);
    queue[3]!.resolve([liveMic]);
    await Promise.resolve();
    await Promise.resolve();
    expect(micDevices).toEqual([]);
    expect(micFault).toBe(MIC_GONE);

    const mic2: MicDevice = { deviceId: 'mic-2', label: 'Built-in', kind: 'audioinput' };
    micDevicesRef.current = [mic2];
    micDevices = [mic2];
    deviceChangeListener!();
    expect(queue).toHaveLength(6);
    const controller = createVigilMicController(ctx);
    ctx.autoMicEnabledRef.current = true;
    ctx.autoResumeListeningAfterSwitch.current = true;
    listeningActive.current = true;
    let startCalls = 0;
    ctx.startCapture = async () => {
      startCalls += 1;
      return true;
    };
    controller.chooseMic({ deviceId: 'mic-2', deviceLabel: 'Built-in', inputChannel: 1, rawCapture: false });
    expect(micFault).toBe('');
    expect(startCalls).toBe(0);
    ctx.autoResumeListeningAfterSwitch.current = false;
    ctx.autoMicEnabledRef.current = false;
    queue[5]!.resolve([]);
    await Promise.resolve();
    await Promise.resolve();
    expect(micDevices).toEqual([mic2]);
    expect(micFault).toBe('');

    const lateListener = deviceChangeListener!;
    listeningActive.current = true;
    const stopsBeforeDispose = micStops;
    deviceChangeListener!();
    expect(queue).toHaveLength(7);
    watcher.dispose();
    expect(deviceChangeListener).toBeNull();
    queue[6]!.resolve([]);
    await Promise.resolve();
    await Promise.resolve();
    expect(micDevices).toEqual([mic2]);
    expect(listeningActive.current).toBe(true);
    expect(micStops).toBe(stopsBeforeDispose);
    lateListener();
    expect(queue).toHaveLength(7);
  });

  test('createMicPermissionWatcher fences post-dispose query/change, re-entrant dispose, and denied vs in-flight device refresh', async () => {
    let resolveQuery!: (status: MicPermissionStatusLike) => void;
    let permState = 'granted';
    let changeListener: (() => void) | null = null;
    let addCount = 0;
    let removeCount = 0;
    let micStops = 0;
    let micFault = '';
    const listeningActive = { current: true };
    const captureGeneration = { current: 0 };
    const micFaultRef = { current: '' };
    const micPermissionRef = { current: '' };
    let onFaultHook: (() => void) | null = null;
    const setMicFault = createTestMicFault(micFaultRef, (next) => {
      micFault = next;
      onFaultHook?.();
    });

    const ctx = createVigilMicContext({
      deps: { initialAutoMicEnabled: false, bridge: { current: undefined }, player: { current: undefined } },
      autoMicEnabledRef: { current: false },
      listeningActive,
      gatewayMic: { current: testDouble({ stop: () => { micStops += 1; } }) },
      captureGeneration,
      micChoiceRef: { current: { deviceId: 'mic-1', deviceLabel: 'USB', inputChannel: 1, rawCapture: false } },
      micFaultRef,
      micPermissionRef,
      setMicFault,
    });

    const makeStatus = (): MicPermissionStatusLike => ({
      get state() {
        return permState;
      },
      addEventListener: (_type, fn) => {
        addCount += 1;
        changeListener = fn;
      },
      removeEventListener: (_type, fn) => {
        removeCount += 1;
        if (changeListener === fn) changeListener = null;
      },
    });

    const w1 = createMicPermissionWatcher(
      { current: ctx },
      { query: () => new Promise<MicPermissionStatusLike>((res) => { resolveQuery = res; }) },
    );
    w1.dispose();
    permState = 'denied';
    resolveQuery(makeStatus());
    await Promise.resolve();
    await Promise.resolve();
    expect(addCount).toBe(0);
    expect(micPermissionRef.current).toBe('');
    expect(micFault).toBe('');
    expect(listeningActive.current).toBe(true);
    expect(micStops).toBe(0);

    permState = 'granted';
    let w2!: { dispose: () => void };
    onFaultHook = () => w2.dispose();
    w2 = createMicPermissionWatcher(
      { current: ctx },
      { query: () => Promise.resolve(makeStatus()) },
    );
    await Promise.resolve();
    await Promise.resolve();
    onFaultHook = null;
    expect(addCount).toBe(0);

    permState = 'granted';
    const w3 = createMicPermissionWatcher(
      { current: ctx },
      { query: () => Promise.resolve(makeStatus()) },
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(addCount).toBe(1);
    expect(changeListener).not.toBeNull();
    const capturedListener = changeListener!;

    const genBeforeDeny = captureGeneration.current;
    permState = 'denied';
    capturedListener();
    expect(micPermissionRef.current).toBe('denied');
    expect(micFault).toBe(MIC_BLOCKED);
    expect(listeningActive.current).toBe(false);
    expect(micStops).toBe(1);
    expect(captureGeneration.current).toBe(genBeforeDeny + 1);

    permState = 'granted';
    capturedListener();
    expect(micPermissionRef.current).toBe('granted');
    expect(micFault).toBe('');

    w3.dispose();
    expect(removeCount).toBe(1);
    expect(changeListener).toBeNull();
    listeningActive.current = true;
    permState = 'denied';
    capturedListener();
    expect(micPermissionRef.current).toBe('granted');
    expect(micFault).toBe('');
    expect(listeningActive.current).toBe(true);
    expect(micStops).toBe(1);
  });
});
