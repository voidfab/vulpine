import { describe, expect, test } from 'bun:test';
import { testDouble } from './dom/harness';
import {
  AUTOMATIC_CAMERA,
  cameraConstraints,
  type CameraChoice,
  type CameraDevice,
} from '../src/effects/cameraChoice';
import {
  CameraCapture,
  type CameraState,
  type CameraStream,
  type MediaDevicesLike,
} from '../src/effects/useCamera';

type JsonValue = string | number | boolean | null | undefined | readonly JsonValue[] | { [key: string]: JsonValue };
type JsonRecord = Record<string, JsonValue>;

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type FakeTrack = {
  label: string;
  readyState: 'live' | 'ended';
  deviceId: string | undefined;
  stoppedCount: number;
  endedListeners: Set<() => void>;
  fireEnded: (flipReadyState?: boolean) => void;
  track: {
    label: string;
    readonly readyState: 'live' | 'ended';
    stop(): void;
    addEventListener(type: 'ended', listener: () => void): void;
    removeEventListener(type: 'ended', listener: () => void): void;
    getSettings(): { deviceId?: string; width?: number; height?: number };
  };
  stream: CameraStream;
};

function makeFakeTrack(label: string, deviceId: string | undefined, initialReady: 'live' | 'ended' = 'live'): FakeTrack {
  const entry: FakeTrack = {
    label,
    readyState: initialReady,
    deviceId,
    stoppedCount: 0,
    endedListeners: new Set(),
    fireEnded(flipReadyState = true) {
      if (flipReadyState) entry.readyState = 'ended';
      for (const listener of Array.from(entry.endedListeners)) listener();
    },
    track: {
      label,
      get readyState() {
        return entry.readyState;
      },
      stop() {
        entry.stoppedCount += 1;
        entry.readyState = 'ended';
      },
      addEventListener(_type: 'ended', listener: () => void) {
        entry.endedListeners.add(listener);
      },
      removeEventListener(_type: 'ended', listener: () => void) {
        entry.endedListeners.delete(listener);
      },
      getSettings() {
        return entry.deviceId === undefined ? { width: 1280, height: 720 } : { deviceId: entry.deviceId, width: 1280, height: 720 };
      },
    },
    stream: {
      getTracks: () => [entry.track],
      getVideoTracks: () => [entry.track],
    },
  };
  return entry;
}

const FACETIME: CameraDevice = { deviceId: 'facetime-id', label: 'FaceTime HD Camera', kind: 'videoinput', readyState: 'live' };
const IPHONE: CameraDevice = { deviceId: 'iphone-id', label: "Someone's iPhone Camera", kind: 'videoinput', readyState: 'live' };
const HIDDEN: CameraDevice = { deviceId: '', label: '', kind: 'videoinput' };

function makeVideo(playImpl: () => Promise<void> = () => Promise.resolve()) {
  return testDouble<{
    srcObject: CameraStream | MediaProvider | null;
    muted: boolean;
    playsInline: boolean;
    play(): Promise<void>;
  }>({
    srcObject: null,
    muted: false,
    playsInline: false,
    play: playImpl,
  });
}

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) await Promise.resolve();
}

function requestedDeviceId(constraints: MediaStreamConstraints): string {
  const videoConstraint = typeof constraints.video === 'object' && constraints.video !== null ? constraints.video : {};
  const deviceConstraint = 'deviceId' in videoConstraint ? videoConstraint.deviceId : undefined;
  return typeof deviceConstraint === 'object' && deviceConstraint !== null && 'exact' in deviceConstraint && typeof deviceConstraint.exact === 'string'
    ? deviceConstraint.exact
    : '';
}

type TraceState = {
  cam: CameraCapture;
  video: ReturnType<typeof makeVideo>;
  allTracks: FakeTrack[];
  pendingEnums: Array<Deferred<CameraDevice[]>>;
  pendingGums: Array<{ gate: Deferred<CameraStream>; requestedId: string }>;
  pendingPlays: Array<Deferred<void>>;
  pendingStarts: Array<Promise<void>>;
  getState: () => CameraState;
  setChoice: (next: CameraChoice) => void;
};

function createTraceState(): TraceState {
  const allTracks: FakeTrack[] = [];
  const pendingEnums: Array<Deferred<CameraDevice[]>> = [];
  const pendingGums: Array<{ gate: Deferred<CameraStream>; requestedId: string }> = [];
  const pendingPlays: Array<Deferred<void>> = [];
  const pendingStarts: Array<Promise<void>> = [];
  let choice: CameraChoice = AUTOMATIC_CAMERA;
  let currentState: CameraState = 'off';

  const devices: MediaDevicesLike = {
    enumerateDevices: () => {
      const d = deferred<CameraDevice[]>();
      pendingEnums.push(d);
      return d.promise;
    },
    getUserMedia: (constraints) => {
      const d = deferred<CameraStream>();
      pendingGums.push({ gate: d, requestedId: requestedDeviceId(constraints) });
      return d.promise;
    },
  };

  const cam = new CameraCapture(devices, (s) => { currentState = s; }, () => {}, { choice: () => choice });
  const video = makeVideo(() => {
    const d = deferred<void>();
    pendingPlays.push(d);
    return d.promise;
  });

  return {
    cam,
    video,
    allTracks,
    pendingEnums,
    pendingGums,
    pendingPlays,
    pendingStarts,
    getState: () => currentState,
    setChoice: (next) => { choice = next; },
  };
}

function settlePendingEnum(t: TraceState, rng: () => number): void {
  if (t.pendingEnums.length === 0) return;
  const [d] = t.pendingEnums.splice(Math.floor(rng() * t.pendingEnums.length), 1);
  const roll = rng();
  if (roll < 0.25) d!.resolve([HIDDEN]);
  else if (roll < 0.5) d!.resolve([IPHONE, FACETIME]);
  else if (roll < 0.75) d!.resolve([IPHONE]);
  else if (roll < 0.9) d!.resolve([]);
  else d!.reject(new Error('enum failed'));
}

function settlePendingGum(t: TraceState, rng: () => number): void {
  if (t.pendingGums.length === 0) return;
  const [entry] = t.pendingGums.splice(Math.floor(rng() * t.pendingGums.length), 1);
  const roll = rng();
  if (roll < 0.15) {
    entry!.gate.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));
    return;
  }
  if (roll < 0.3) {
    entry!.gate.reject(Object.assign(new Error('missing'), { name: 'NotFoundError' }));
    return;
  }
  const isPhone = entry!.requestedId === IPHONE.deviceId || (entry!.requestedId === '' && roll < 0.65);
  const id = isPhone ? (roll < 0.45 ? undefined : IPHONE.deviceId) : FACETIME.deviceId;
  const track = makeFakeTrack(isPhone ? IPHONE.label : FACETIME.label, id, roll > 0.9 ? 'ended' : 'live');
  t.allTracks.push(track);
  entry!.gate.resolve(track.stream);
}

function settlePendingPlay(t: TraceState, rng: () => number): void {
  if (t.pendingPlays.length === 0) return;
  const [d] = t.pendingPlays.splice(Math.floor(rng() * t.pendingPlays.length), 1);
  if (rng() < 0.8) d!.resolve();
  else d!.reject(new Error('autoplay blocked'));
}

function fireRandomTrackEnded(t: TraceState, rng: () => number): void {
  const liveTracks = t.allTracks.filter((tr) => tr.stoppedCount === 0 && tr.endedListeners.size > 0);
  if (liveTracks.length > 0) liveTracks[Math.floor(rng() * liveTracks.length)]!.fireEnded(rng() < 0.5);
}

function pickRandomChoice(rng: () => number): CameraChoice {
  return rng() < 0.25 ? { deviceId: IPHONE.deviceId, deviceLabel: IPHONE.label } : AUTOMATIC_CAMERA;
}

async function runTraceStep(t: TraceState, rng: () => number): Promise<void> {
  const action = Math.floor(rng() * 8);
  if (action === 0) {
    t.setChoice(pickRandomChoice(rng));
    t.pendingStarts.push(t.cam.start(t.video));
  } else if (action === 1) {
    t.setChoice(pickRandomChoice(rng));
    t.pendingStarts.push(t.cam.restart(t.video));
  } else if (action === 2) {
    settlePendingEnum(t, rng);
  } else if (action === 3) {
    settlePendingGum(t, rng);
  } else if (action === 4) {
    settlePendingPlay(t, rng);
  } else if (action === 5) {
    fireRandomTrackEnded(t, rng);
  } else if (action === 6) {
    void t.cam.listCameras();
  } else {
    t.cam.stop();
  }

  await flushMicrotasks(4);
  const state = t.getState();
  if (state !== 'starting' && state !== 'live') expect(t.video.srcObject).toBeNull();
  if (state === 'live') expect(t.video.srcObject).not.toBeNull();
}

function createRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

describe('TLA parity: CameraCapture Continuity fallback, video.play(), track_ended, devicechange, stop, and dispose', () => {
  test('Continuity iPhone with empty getSettings().deviceId and phone-only re-enumeration never goes live', async () => {
    let granted = false;
    const phoneTrack = makeFakeTrack(IPHONE.label, undefined);
    const devices: MediaDevicesLike = {
      enumerateDevices: () => Promise.resolve(granted ? [IPHONE] : [HIDDEN]),
      getUserMedia: () => {
        granted = true;
        return Promise.resolve(phoneTrack.stream);
      },
    };
    const states: CameraState[] = [];
    const cam = new CameraCapture(devices, (s) => states.push(s), () => {}, { choice: () => AUTOMATIC_CAMERA });
    const video = makeVideo();

    await cam.start(video);
    expect(states).toEqual(['starting', 'phone-only']);
    expect(phoneTrack.stoppedCount).toBe(1);
    expect(video.srcObject).toBeNull();
  });

  test('stop and restart during Continuity re-enumeration stop intermediate phone stream with zero leaks', async () => {
    const firstEnum = deferred<CameraDevice[]>();
    const secondEnum = deferred<CameraDevice[]>();
    const thirdEnum = deferred<CameraDevice[]>();
    const enums = [firstEnum, secondEnum, thirdEnum];
    let enumCalls = 0;

    const phoneTrack = makeFakeTrack(IPHONE.label, IPHONE.deviceId);
    const macTrack = makeFakeTrack(FACETIME.label, FACETIME.deviceId);
    const gumCalls: MediaStreamConstraints[] = [];

    const devices: MediaDevicesLike = {
      enumerateDevices: () => enums[enumCalls++]!.promise,
      getUserMedia: (constraints) => {
        gumCalls.push(constraints);
        return Promise.resolve(gumCalls.length === 1 ? phoneTrack.stream : macTrack.stream);
      },
    };

    const states: CameraState[] = [];
    const cam = new CameraCapture(devices, (s) => states.push(s), () => {}, { choice: () => AUTOMATIC_CAMERA });
    const video = makeVideo();

    const firstStart = cam.start(video);
    firstEnum.resolve([HIDDEN]);
    await Promise.resolve();
    await Promise.resolve();
    expect(gumCalls).toHaveLength(1);

    const restartPromise = cam.restart(video);
    secondEnum.resolve([IPHONE, FACETIME]);
    thirdEnum.resolve([IPHONE, FACETIME]);
    await Promise.all([firstStart, restartPromise]);

    expect(phoneTrack.stoppedCount).toBe(1);
    expect(macTrack.stoppedCount).toBe(0);
    expect(states.at(-1)).toBe('live');
    expect(video.srcObject).toBe(macTrack.stream);
    expect(gumCalls[1]).toEqual(cameraConstraints(FACETIME.deviceId));
  });

  test('track_ended firing during pending video.play() immediately retires stream and fences late play resolution', async () => {
    const playGate = deferred<void>();
    const track = makeFakeTrack(FACETIME.label, FACETIME.deviceId);
    const devices: MediaDevicesLike = {
      enumerateDevices: () => Promise.resolve([FACETIME]),
      getUserMedia: () => Promise.resolve(track.stream),
    };
    const states: CameraState[] = [];
    const traces: JsonRecord[] = [];
    const cam = new CameraCapture(devices, (s) => states.push(s), (_ev, data) => traces.push(data));
    const video = makeVideo(() => playGate.promise);

    const pending = cam.start(video);
    await flushMicrotasks();
    expect(states).toEqual(['starting']);
    expect(video.srcObject).toBe(track.stream);

    track.fireEnded(false);
    expect(states).toEqual(['starting', 'off']);
    expect(traces.at(-1)).toMatchObject({ state: 'off', reason: 'track_ended' });
    expect(track.stoppedCount).toBe(1);
    expect(video.srcObject).toBeNull();
    expect(track.endedListeners.size).toBe(0);

    playGate.resolve();
    await pending;
    expect(states).toEqual(['starting', 'off']);
    expect(video.srcObject).toBeNull();
  });

  test('devicechange removing active camera during pending video.play() retires it; stale pre-start listCameras does not', async () => {
    const staleList = deferred<CameraDevice[]>();
    const startList = deferred<CameraDevice[]>();
    const unplugList = deferred<CameraDevice[]>();
    const enumQueue = [staleList, startList, unplugList];
    let enumIdx = 0;

    const playGate = deferred<void>();
    const track = makeFakeTrack(FACETIME.label, FACETIME.deviceId);
    const devices: MediaDevicesLike = {
      enumerateDevices: () => enumQueue[enumIdx++]!.promise,
      getUserMedia: () => Promise.resolve(track.stream),
    };
    const states: CameraState[] = [];
    const traces: JsonRecord[] = [];
    const listed: CameraDevice[][] = [];
    const cam = new CameraCapture(devices, (s) => states.push(s), (_ev, data) => traces.push(data), {
      onDevices: (cams) => listed.push(cams),
    });
    const video = makeVideo(() => playGate.promise);

    const preStartList = cam.listCameras();
    const pendingStart = cam.start(video);
    startList.resolve([FACETIME]);
    await flushMicrotasks();
    expect(video.srcObject).toBe(track.stream);

    staleList.resolve([]);
    await preStartList;
    expect(listed).toEqual([[FACETIME]]);
    expect(states).toEqual(['starting']);
    expect(track.stoppedCount).toBe(0);

    const duringPlayList = cam.listCameras();
    unplugList.resolve([]);
    await duringPlayList;
    expect(states).toEqual(['starting', 'off']);
    expect(traces.at(-1)).toMatchObject({ state: 'off', reason: 'device_stale' });
    expect(track.stoppedCount).toBe(1);
    expect(video.srcObject).toBeNull();

    playGate.resolve();
    await pendingStart;
    expect(states).toEqual(['starting', 'off']);
  });

  test('dispose fences late streams, suppresses late onDevices, and rejects subsequent start()', async () => {
    const listGate = deferred<CameraDevice[]>();
    const gumGate = deferred<CameraStream>();
    const track = makeFakeTrack(FACETIME.label, FACETIME.deviceId);
    const listed: CameraDevice[][] = [];
    let gumCount = 0;

    const devices: MediaDevicesLike = {
      enumerateDevices: () => listGate.promise,
      getUserMedia: () => {
        gumCount += 1;
        return gumGate.promise;
      },
    };
    const states: CameraState[] = [];
    const cam = new CameraCapture(devices, (s) => states.push(s), () => {}, {
      onDevices: (cams) => listed.push(cams),
    });
    const video = makeVideo();

    const startPromise = cam.start(video);
    listGate.resolve([FACETIME]);
    await Promise.resolve();
    await Promise.resolve();
    expect(gumCount).toBe(1);

    const lateList = cam.listCameras();
    cam.dispose();
    gumGate.resolve(track.stream);
    await Promise.all([startPromise, lateList]);

    expect(track.stoppedCount).toBe(1);
    expect(states).toEqual(['starting', 'off']);
    expect(video.srcObject).toBeNull();

    await cam.start(video);
    expect(gumCount).toBe(1);
    expect(states).toEqual(['starting', 'off']);
    expect(listed).toEqual([[FACETIME]]);
  });

  test('randomized interleaved trace parity preserves zero-leak and state/sink invariants across 300 steps', async () => {
    const rng = createRng(0xcafe2026);
    const trace = createTraceState();

    for (let step = 0; step < 300; step += 1) {
      await runTraceStep(trace, rng);
    }

    trace.cam.dispose();
    while (trace.pendingEnums.length > 0) trace.pendingEnums.shift()!.resolve([FACETIME]);
    while (trace.pendingGums.length > 0) {
      const entry = trace.pendingGums.shift()!;
      const track = makeFakeTrack(FACETIME.label, FACETIME.deviceId);
      trace.allTracks.push(track);
      entry.gate.resolve(track.stream);
    }
    while (trace.pendingPlays.length > 0) trace.pendingPlays.shift()!.resolve();
    await Promise.all(trace.pendingStarts);

    expect(trace.getState()).toBe('off');
    expect(trace.video.srcObject).toBeNull();
    for (const track of trace.allTracks) {
      expect(track.stoppedCount).toBeGreaterThanOrEqual(1);
      expect(track.endedListeners.size).toBe(0);
    }
  });
});
