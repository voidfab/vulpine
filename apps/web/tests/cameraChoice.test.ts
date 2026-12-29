import { describe, expect, test } from 'bun:test';

import {
  AUTOMATIC_CAMERA, CAMERA_CHOICE_STORAGE_KEY, cameraConstraints, cameraOptionLabel, isBuiltInCamera, isContinuityCamera,
  loadCameraChoice, resolveCamera, saveCameraChoice, type CameraDevice,
} from '../src/effects/cameraChoice';
import { CAMERA_CONSTRAINTS, CameraCapture, type CameraState, type CameraStream, type MediaDevicesLike } from '../src/effects/useCamera';

type JsonValue = string | number | boolean | null | undefined | readonly JsonValue[] | { [key: string]: JsonValue };
type JsonRecord = Record<string, JsonValue>;


const FACETIME: CameraDevice = { deviceId: 'facetime-id', label: 'FaceTime HD Camera', kind: 'videoinput' };
const IPHONE: CameraDevice = { deviceId: 'iphone-id', label: "Someone's iPhone Camera", kind: 'videoinput' };
const DESK_VIEW: CameraDevice = { deviceId: 'desk-id', label: "Someone's iPhone Desk View Camera", kind: 'videoinput' };
const USB: CameraDevice = { deviceId: 'usb-id', label: 'Logitech BRIO', kind: 'videoinput' };
const MIC: CameraDevice = { deviceId: 'mic-id', label: 'MacBook Air Microphone', kind: 'audioinput' };
const HIDDEN: CameraDevice = { deviceId: '', label: '', kind: 'videoinput' };

function memoryStorage(seed: Record<string, string> = {}) {
  const store = new Map(Object.entries(seed));
  return { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); }, store };
}

describe('which cameras are phones', () => {
  test('a Continuity iPhone and its Desk View are phones; the Mac and a USB camera are not', () => {
    expect(isContinuityCamera(IPHONE.label)).toBe(true);
    expect(isContinuityCamera(DESK_VIEW.label)).toBe(true);
    expect(isContinuityCamera('iPhone Camera')).toBe(true);
    expect(isContinuityCamera(FACETIME.label)).toBe(false);
    expect(isContinuityCamera(USB.label)).toBe(false);
    expect(isBuiltInCamera(FACETIME.label)).toBe(true);
    expect(isBuiltInCamera('MacBook Air Camera')).toBe(true);
    expect(isBuiltInCamera(USB.label)).toBe(false);
    expect(isBuiltInCamera(IPHONE.label)).toBe(false);
  });
});

describe('resolveCamera: a Continuity iPhone is never the default', () => {
  test('automatic: the Mac\'s own camera even when the phone is listed first', () => {
    expect(resolveCamera(AUTOMATIC_CAMERA, [IPHONE, DESK_VIEW, USB, FACETIME, MIC])).toEqual({ deviceId: FACETIME.deviceId, pick: 'auto', phones: 2 });
  });

  test('automatic with no built-in camera: the first camera that is not a phone', () => {
    expect(resolveCamera(AUTOMATIC_CAMERA, [IPHONE, USB])).toEqual({ deviceId: USB.deviceId, pick: 'auto', phones: 1 });
  });

  test('automatic with only phones opens nothing', () => {
    expect(resolveCamera(AUTOMATIC_CAMERA, [IPHONE, DESK_VIEW])).toEqual({ deviceId: '', pick: 'phone-only', phones: 2 });
  });

  test('a picked phone is used: by id, then by label when the id rotated', () => {
    expect(resolveCamera({ deviceId: IPHONE.deviceId, deviceLabel: IPHONE.label }, [FACETIME, IPHONE]).deviceId).toBe(IPHONE.deviceId);
    const rotated = { ...IPHONE, deviceId: 'iphone-id-2' };
    expect(resolveCamera({ deviceId: IPHONE.deviceId, deviceLabel: IPHONE.label }, [FACETIME, rotated])).toEqual({ deviceId: 'iphone-id-2', pick: 'label', phones: 1 });
  });

  test('a pick that is gone falls back to automatic, never to the phone', () => {
    expect(resolveCamera({ deviceId: 'gone', deviceLabel: 'Old Webcam' }, [IPHONE, FACETIME]).deviceId).toBe(FACETIME.deviceId);
  });

  test('no labels yet (no grant): the browser default, for the start to check', () => {
    expect(resolveCamera(AUTOMATIC_CAMERA, [HIDDEN])).toEqual({ deviceId: '', pick: 'default', phones: 0 });
    expect(resolveCamera(AUTOMATIC_CAMERA, [])).toEqual({ deviceId: '', pick: 'default', phones: 0 });
  });

  test('constraints pin the device; automatic\'s fallback is the plain 720p ask', () => {
    expect(cameraConstraints('')).toEqual(CAMERA_CONSTRAINTS);
    expect(cameraConstraints(FACETIME.deviceId)).toEqual({ video: { width: 1280, height: 720, deviceId: { exact: FACETIME.deviceId } }, audio: false });
  });

  test('the menu names a phone as one, and a hidden label by its place', () => {
    expect(cameraOptionLabel(IPHONE, 0)).toBe("Someone's iPhone Camera (iPhone, Continuity)");
    expect(cameraOptionLabel(FACETIME, 1)).toBe('FaceTime HD Camera');
    expect(cameraOptionLabel(HIDDEN, 2)).toBe('camera 3');
  });
});

describe('the camera choice is remembered per viewer', () => {
  test('saved and loaded; nothing saved is automatic', () => {
    const storage = memoryStorage();
    expect(loadCameraChoice(storage)).toEqual(AUTOMATIC_CAMERA);
    saveCameraChoice(storage, { deviceId: USB.deviceId, deviceLabel: USB.label });
    expect(JSON.parse(storage.store.get(CAMERA_CHOICE_STORAGE_KEY)!)).toEqual({ deviceId: USB.deviceId, deviceLabel: USB.label });
    expect(loadCameraChoice(storage)).toEqual({ deviceId: USB.deviceId, deviceLabel: USB.label });
  });

  test('bad or blocked storage is automatic and never throws', () => {
    expect(loadCameraChoice(memoryStorage({ [CAMERA_CHOICE_STORAGE_KEY]: '{not json' }))).toEqual(AUTOMATIC_CAMERA);
    expect(loadCameraChoice(memoryStorage({ [CAMERA_CHOICE_STORAGE_KEY]: '{"deviceId":3}' }))).toEqual(AUTOMATIC_CAMERA);
    const throwing = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    expect(loadCameraChoice(throwing)).toEqual(AUTOMATIC_CAMERA);
    expect(loadCameraChoice(null)).toEqual(AUTOMATIC_CAMERA);
    expect(() => saveCameraChoice(throwing, AUTOMATIC_CAMERA)).not.toThrow();
  });
});

type Opened = { constraints: MediaStreamConstraints; stopped: boolean[] };

function browser(listing: () => CameraDevice[], opens: CameraDevice[] = listing()) {
  const opened: Opened[] = [];
  const devices: MediaDevicesLike = {
    enumerateDevices: () => Promise.resolve(listing()),
    getUserMedia: (constraints) => {
      const video = constraints.video as { deviceId?: { exact: string } };
      const device = opens.find((d) => d.deviceId === video.deviceId?.exact) ?? opens[0]!;
      const stopped: boolean[] = [];
      const track = { label: device.label, stop: () => stopped.push(true), getSettings: () => ({ deviceId: device.deviceId, width: 1280, height: 720 }) };
      opened.push({ constraints, stopped });
      const stream: CameraStream = { getTracks: () => [track], getVideoTracks: () => [track] };
      return Promise.resolve(stream);
    },
  };
  return { devices, opened };
}

function fakeVideo() {
  return { srcObject: null as CameraStream | null, muted: false, playsInline: false, play: () => Promise.resolve() };
}

function capture(devices: MediaDevicesLike, choice = AUTOMATIC_CAMERA) {
  const states: CameraState[] = [];
  const traces: JsonRecord[] = [];
  const listed: CameraDevice[][] = [];
  const cam = new CameraCapture(devices, (state) => states.push(state), (_event, data) => traces.push(data), { choice: () => choice, onDevices: (cams) => listed.push(cams) });
  return { cam, states, traces, listed };
}

describe('CameraCapture with a Continuity iPhone beside the Mac', () => {
  test('the first RED: automatic opens the Mac\'s camera, pinned by id, though the phone is listed first', async () => {
    const { devices, opened } = browser(() => [IPHONE, FACETIME]);
    const { cam, states, traces } = capture(devices);
    await cam.start(fakeVideo());
    expect(opened.map((o) => o.constraints)).toEqual([cameraConstraints(FACETIME.deviceId)]);
    expect(states).toEqual(['starting', 'live']);
    expect(traces.at(-1)).toEqual({ state: 'live', pick: 'auto', phones: 1, width: 1280, height: 720 });
  });

  test('only a phone: nothing opens, the state says so', async () => {
    const { devices, opened } = browser(() => [IPHONE]);
    const { cam, states, traces } = capture(devices);
    await cam.start(fakeVideo());
    expect(opened).toEqual([]);
    expect(states).toEqual(['starting', 'phone-only']);
    expect(traces.at(-1)).toEqual({ state: 'phone-only', pick: 'phone-only', phones: 1 });
  });

  test('a picked phone opens', async () => {
    const { devices, opened } = browser(() => [IPHONE, FACETIME]);
    const { cam, states } = capture(devices, { deviceId: IPHONE.deviceId, deviceLabel: IPHONE.label });
    await cam.start(fakeVideo());
    expect(opened.map((o) => o.constraints)).toEqual([cameraConstraints(IPHONE.deviceId)]);
    expect(states.at(-1)).toBe('live');
  });

  test('before the grant the browser default may be the phone: it is closed unseen and the Mac\'s camera opens', async () => {
    let granted = false;
    const { devices, opened } = browser(() => (granted ? [IPHONE, FACETIME] : [HIDDEN]), [IPHONE, FACETIME]);
    const original = devices.getUserMedia.bind(devices);
    devices.getUserMedia = (constraints) => { granted = true; return original(constraints); };
    const { cam, states, traces, listed } = capture(devices);
    const video = fakeVideo();
    await cam.start(video);
    expect(opened.map((o) => o.constraints)).toEqual([CAMERA_CONSTRAINTS, cameraConstraints(FACETIME.deviceId)]);
    expect(opened[0]!.stopped).toEqual([true]);
    expect(opened[1]!.stopped).toEqual([]);
    expect(states).toEqual(['starting', 'live']);
    expect(traces.at(-1)).toMatchObject({ state: 'live', pick: 'auto', moved_off_phone: true });
    expect(listed.at(-1)).toEqual([IPHONE, FACETIME]);
    expect(video.srcObject?.getVideoTracks()[0]?.label).toBe(FACETIME.label);
  });

  test('before the grant with only a phone: closed unseen, phone-only', async () => {
    let granted = false;
    const { devices, opened } = browser(() => (granted ? [IPHONE] : [HIDDEN]), [IPHONE]);
    const original = devices.getUserMedia.bind(devices);
    devices.getUserMedia = (constraints) => { granted = true; return original(constraints); };
    const { cam, states } = capture(devices);
    const video = fakeVideo();
    await cam.start(video);
    expect(opened).toHaveLength(1);
    expect(opened[0]!.stopped).toEqual([true]);
    expect(video.srcObject).toBeNull();
    expect(states).toEqual(['starting', 'phone-only']);
  });

  test('restart while live reopens on the new pick; restart while off does nothing', async () => {
    let choice = AUTOMATIC_CAMERA;
    const { devices, opened } = browser(() => [IPHONE, FACETIME, USB]);
    const states: CameraState[] = [];
    const cam = new CameraCapture(devices, (state) => states.push(state), () => {}, { choice: () => choice });
    const video = fakeVideo();
    await cam.restart(video);
    expect(opened).toEqual([]);
    await cam.start(video);
    choice = { deviceId: USB.deviceId, deviceLabel: USB.label };
    await cam.restart(video);
    expect(opened.map((o) => o.constraints)).toEqual([cameraConstraints(FACETIME.deviceId), cameraConstraints(USB.deviceId)]);
    expect(opened[0]!.stopped).toEqual([true]);
    expect(states).toEqual(['starting', 'live', 'off', 'starting', 'live']);
  });

  test('a stop while the cameras are being listed opens nothing', async () => {
    const { devices, opened } = browser(() => [IPHONE, FACETIME]);
    const { cam, states } = capture(devices);
    const started = cam.start(fakeVideo());
    cam.stop();
    await started;
    expect(opened).toEqual([]);
    expect(states).toEqual(['starting', 'off']);
  });

  test('a browser without enumerateDevices asks for the plain 720p default, as before', async () => {
    const asked: MediaStreamConstraints[] = [];
    const track = { label: '', stop() {} };
    const { cam, states } = capture({ getUserMedia: (c) => { asked.push(c); const stream: CameraStream = { getTracks: () => [track], getVideoTracks: () => [track] }; return Promise.resolve(stream); } });
    await cam.start(fakeVideo());
    expect(asked).toEqual([CAMERA_CONSTRAINTS]);
    expect(states.at(-1)).toBe('live');
  });
});
