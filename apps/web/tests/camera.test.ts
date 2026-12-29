import { describe, expect, test } from 'bun:test';
import { testDouble } from './dom/harness';

import { CAMERA_CONSTRAINTS, CameraCapture, cameraErrorState, type CameraState, type MediaDevicesLike } from '../src/effects/useCamera';

type JsonValue = string | number | boolean | null | undefined | readonly JsonValue[] | { [key: string]: JsonValue };
type JsonRecord = Record<string, JsonValue>;


type Traced = { event: string; data: JsonRecord };

function fakeStream() {
  const stopped: boolean[] = [];
  const track = { stop: () => stopped.push(true) };
  return { stream: testDouble<MediaStream>({ getTracks: () => [track], getVideoTracks: () => [track] }), stopped };
}

function fakeVideo() {
  return testDouble<HTMLVideoElement & { srcObject: MediaStream | null }>({ srcObject: null, muted: false, playsInline: false, play: () => Promise.resolve() });
}

function rig(devices: MediaDevicesLike | undefined) {
  const states: CameraState[] = [];
  const traces: Traced[] = [];
  const cam = new CameraCapture(devices, (state) => states.push(state), (event, data) => traces.push({ event, data }));
  return { cam, states, traces };
}

describe('CAMERA_CONSTRAINTS', () => {
  test('720p video, never audio', () => {
    expect(CAMERA_CONSTRAINTS).toEqual({ video: { width: 1280, height: 720 }, audio: false });
  });
});

describe('cameraErrorState', () => {
  test('a refusal is denied', () => {
    expect(cameraErrorState({ name: 'NotAllowedError' })).toBe('denied');
    expect(cameraErrorState({ name: 'SecurityError' })).toBe('denied');
  });
  test('no camera is no-device', () => {
    expect(cameraErrorState({ name: 'NotFoundError' })).toBe('no-device');
    expect(cameraErrorState({ name: 'OverconstrainedError' })).toBe('no-device');
  });
  test('anything else is an error', () => {
    expect(cameraErrorState({ name: 'NotReadableError' })).toBe('error');
    expect(cameraErrorState('boom')).toBe('error');
  });
});

describe('CameraCapture', () => {
  test('nothing happens until start', () => {
    let asked = 0;
    const { states, traces } = rig({ getUserMedia: () => { asked++; return Promise.reject(new Error('no')); } });
    expect(asked).toBe(0);
    expect(states).toEqual([]);
    expect(traces).toEqual([]);
  });

  test('start: the stream goes into the video, live, traced', async () => {
    const { stream } = fakeStream();
    const asked: MediaStreamConstraints[] = [];
    const { cam, states, traces } = rig({ getUserMedia: (c) => { asked.push(c); return Promise.resolve(stream); } });
    const video = fakeVideo();
    await cam.start(video);
    expect(asked).toEqual([CAMERA_CONSTRAINTS]);
    expect(video.srcObject).toBe(stream);
    expect(video.muted).toBe(true);
    expect(states).toEqual(['starting', 'live']);
    expect(traces.map((t) => t.data.state)).toEqual(['starting', 'live']);
    expect(traces.every((t) => t.event === 'camera')).toBe(true);
  });

  test('stop: tracks stopped, the video emptied, off', async () => {
    const { stream, stopped } = fakeStream();
    const { cam, states } = rig({ getUserMedia: () => Promise.resolve(stream) });
    const video = fakeVideo();
    await cam.start(video);
    cam.stop();
    expect(stopped).toEqual([true]);
    expect(video.srcObject).toBeNull();
    expect(states.at(-1)).toBe('off');
  });

  test('a refusal reads as denied, with the error name and no stream', async () => {
    const { cam, states, traces } = rig({ getUserMedia: () => Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' })) });
    await cam.start(fakeVideo());
    expect(states).toEqual(['starting', 'denied']);
    expect(traces.at(-1)!.data).toEqual({ state: 'denied', error: 'NotAllowedError' });
  });

  test('no camera reads as no-device', async () => {
    const { cam, states } = rig({ getUserMedia: () => Promise.reject(Object.assign(new Error('none'), { name: 'NotFoundError' })) });
    await cam.start(fakeVideo());
    expect(states.at(-1)).toBe('no-device');
  });

  test('a browser without mediaDevices is unsupported', async () => {
    const { cam, states } = rig(undefined);
    await cam.start(fakeVideo());
    expect(states).toEqual(['unsupported']);
  });

  test('a stop while the permission prompt is open drops the late stream', async () => {
    const { stream, stopped } = fakeStream();
    let resolve: (s: MediaStream) => void = () => {};
    const { cam, states } = rig({ getUserMedia: () => new Promise((r) => { resolve = r; }) });
    const video = fakeVideo();
    const started = cam.start(video);
    cam.stop();
    resolve(stream);
    await started;
    expect(stopped).toEqual([true]);
    expect(video.srcObject).toBeNull();
    expect(states).toEqual(['starting', 'off']);
  });

  test('a second start while live is a no-op', async () => {
    const { stream } = fakeStream();
    let asked = 0;
    const { cam } = rig({ getUserMedia: () => { asked++; return Promise.resolve(stream); } });
    const video = fakeVideo();
    await cam.start(video);
    await cam.start(video);
    expect(asked).toBe(1);
  });

  test('dispose stops a live camera', async () => {
    const { stream, stopped } = fakeStream();
    const { cam } = rig({ getUserMedia: () => Promise.resolve(stream) });
    await cam.start(fakeVideo());
    cam.dispose();
    expect(stopped).toEqual([true]);
  });

  test('boundary hardening: error getters, empty video tracks, throwing deps/tracks/sinks, and invalid track dimensions', async () => {
    const throwingName = Object.defineProperty({}, 'name', { get() { throw new Error('boom'); } });
    expect(cameraErrorState(throwingName)).toBe('error');
    expect(cameraErrorState({ name: 'NotAllowedError\x1b[31m' })).toBe('denied');
    expect(cameraErrorState({ name: 42 })).toBe('error');

    const audioOnlyStopped: boolean[] = [];
    const emptyVideoStream = testDouble<MediaStream>({
      getTracks: () => [{ stop: () => audioOnlyStopped.push(true) }],
      getVideoTracks: () => [],
    });
    const emptyRig = rig({ getUserMedia: () => Promise.resolve(emptyVideoStream) });
    await emptyRig.cam.start(fakeVideo());
    expect(emptyRig.states).toEqual(['starting', 'no-device']);
    expect(emptyRig.traces.at(-1)!.data).toEqual({ state: 'no-device', reason: 'no_video_track' });
    expect(audioOnlyStopped).toEqual([true]);

    const secondStopped: boolean[] = [];
    const badStopStream = testDouble<MediaStream>({
      getTracks: () => [{ stop: () => { throw new Error('stop failed'); } }, { stop: () => secondStopped.push(true) }],
      getVideoTracks: () => [{ stop: () => {}, getSettings: () => ({ deviceId: 'cam-1', width: Number.NaN, height: -10 }) }],
    });
    let listed: unknown[] = [null, { kind: 'videoinput', deviceId: 'cam-1', label: 'FaceTime HD Camera', readyState: 'bogus' }];
    const resilientStates: CameraState[] = [];
    const resilientTraces: Traced[] = [];
    const resilient = new CameraCapture(
      {
        enumerateDevices: () => Promise.resolve(testDouble(listed)),
        getUserMedia: () => Promise.resolve(badStopStream),
      },
      (state) => resilientStates.push(state),
      (event, data) => resilientTraces.push({ event, data }),
      {
        choice: () => { throw new Error('bad choice'); },
        onDevices: () => { throw new Error('bad observer'); },
      },
    );
    const syncThrowPlayVideo = testDouble<HTMLVideoElement & { srcObject: MediaStream | null }>({
      srcObject: null,
      muted: false,
      playsInline: false,
      play: () => { throw new Error('sync play error'); },
    });
    await resilient.start(syncThrowPlayVideo);
    expect(resilientStates).toEqual(['starting', 'live']);
    expect(resilientTraces.at(-1)!.data).toEqual({ state: 'live', pick: 'auto', phones: 0 });
    listed = [];
    await resilient.listCameras();
    expect(resilientStates.at(-1)).toBe('off');
    expect(secondStopped).toEqual([true]);

    const { stream: sinkFailStream, stopped: sinkFailStopped } = fakeStream();
    const sinkFailRig = rig({ getUserMedia: () => Promise.resolve(sinkFailStream) });
    const badSink = testDouble<HTMLVideoElement & { srcObject: MediaStream | null }>({
      muted: false,
      playsInline: false,
      set srcObject(_value: MediaStream | null) { throw new Error('sink broken'); },
      get srcObject() { return null; },
      play: () => Promise.resolve(),
    });
    await sinkFailRig.cam.start(badSink);
    expect(sinkFailRig.states).toEqual(['starting', 'error']);
    expect(sinkFailRig.traces.at(-1)!.data).toEqual({ state: 'error', error: 'sink_attach_failed' });
    expect(sinkFailStopped).toEqual([true]);

    let gumCalled = 0;
    const stopInStarting = new CameraCapture(
      { getUserMedia: () => { gumCalled += 1; return Promise.resolve(sinkFailStream); } },
      (state) => { if (state === 'starting') stopInStarting.stop(); },
      () => {},
    );
    await stopInStarting.start(fakeVideo());
    expect(gumCalled).toBe(0);
  });
});
