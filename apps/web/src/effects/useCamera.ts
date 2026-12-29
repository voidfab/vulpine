import { useCallback, useEffect, useRef, useState } from 'react';
import type { DeviceTrackReadyState } from '@voidfab/vulpine-voice-ui';
import { canConfirmDeviceChoice, deviceChoiceLifecycle } from '../deviceSelection';
import { cleanDisplayText } from '../displaySanitize';
import { browserStorage } from '../settings';
import {
  AUTOMATIC_CAMERA, cameraConstraints, isContinuityCamera, loadCameraChoice, resolveCamera, saveCameraChoice, videoInputs,
  type CameraChoice, type CameraDevice, type CameraPick,
} from './cameraChoice';

type JsonValue = string | number | boolean | null | undefined | readonly JsonValue[] | { [key: string]: JsonValue };
type JsonRecord = Record<string, JsonValue>;

export const CAMERA_CONSTRAINTS: MediaStreamConstraints = Object.freeze({ video: Object.freeze({ width: 1280, height: 720 }), audio: false });

export type CameraState = 'off' | 'starting' | 'live' | 'denied' | 'no-device' | 'phone-only' | 'unsupported' | 'error';

type CameraTrack = {
  stop(): void;
  label?: string;
  readyState?: string;
  addEventListener?(type: 'ended', listener: () => void): void;
  removeEventListener?(type: 'ended', listener: () => void): void;
  getSettings?(): { deviceId?: string; width?: number; height?: number };
};
export type CameraStream = { getTracks(): readonly CameraTrack[]; getVideoTracks(): readonly CameraTrack[] };
export type MediaDevicesLike = {
  getUserMedia(constraints: MediaStreamConstraints): Promise<CameraStream>;
  enumerateDevices?(): Promise<readonly CameraDevice[]>;
};
export type CameraCaptureOptions = { choice?: () => CameraChoice; onDevices?: (cameras: CameraDevice[]) => void };
export type CameraTrace = (event: 'camera', data: JsonRecord) => void;
type VideoSink = { srcObject: CameraStream | MediaProvider | null; muted: boolean; playsInline: boolean; play(): Promise<void> };
type CameraTarget = { deviceId: string; pick: CameraPick; phones: number };
type SettledStream = { stream: CameraStream; target: CameraTarget; movedOffPhone: boolean };
type TrackSettingsInfo = { deviceId: string; width?: number; height?: number };

const DENIED_ERROR_NAMES = new Set(['NotAllowedError', 'SecurityError']);
const NO_DEVICE_ERROR_NAMES = new Set(['NotFoundError', 'OverconstrainedError']);

function readErrorName(error: unknown): string {
  if (typeof error !== 'object' || error === null) return '';
  try {
    // SAFETY: error is a non-null object; name is checked with typeof before use
    const raw = (error as { name?: unknown }).name;
    return typeof raw === 'string' ? cleanDisplayText(raw) : '';
  } catch {
    // REASON: hostile error getters must not crash error classification
    return '';
  }
}

export function cameraErrorState(error: unknown): CameraState {
  const name = readErrorName(error);
  if (DENIED_ERROR_NAMES.has(name)) return 'denied';
  if (NO_DEVICE_ERROR_NAMES.has(name)) return 'no-device';
  return 'error';
}

function errorName(error: unknown): string {
  return readErrorName(error) || 'unknown';
}

function stopAll(stream: CameraStream): void {
  let tracks: readonly CameraTrack[];
  try {
    tracks = stream.getTracks();
  } catch {
    // REASON: torn-down or hostile MediaStream.getTracks() must not abort teardown
    return;
  }
  for (const track of tracks) {
    try {
      track?.stop?.();
    } catch {
      // REASON: one track failing to stop must not leak remaining tracks
    }
  }
}

function firstVideoTrack(stream: CameraStream): CameraTrack | undefined {
  try {
    return stream.getVideoTracks()[0];
  } catch {
    // REASON: broken stream getVideoTracks() is treated as no video track
    return undefined;
  }
}

function isPositiveDimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function readTrackSettings(track: CameraTrack | undefined): TrackSettingsInfo {
  try {
    const settings = track?.getSettings?.();
    if (!settings || typeof settings !== 'object') return { deviceId: '' };
    const deviceId = typeof settings.deviceId === 'string' ? settings.deviceId : '';
    if (isPositiveDimension(settings.width) && isPositiveDimension(settings.height)) {
      return { deviceId, width: settings.width, height: settings.height };
    }
    return { deviceId };
  } catch {
    // REASON: getSettings() can throw on ended tracks; fall back to empty settings
    return { deviceId: '' };
  }
}

function openedTrack(stream: CameraStream): { label: string; deviceId: string } {
  const track = firstVideoTrack(stream);
  const label = typeof track?.label === 'string' ? track.label : '';
  return { label, deviceId: readTrackSettings(track).deviceId };
}

function trackReadyStateOf(track: CameraTrack | undefined): DeviceTrackReadyState | null {
  if (track?.readyState === 'ended') return 'ended';
  if (track?.readyState === 'live') return 'live';
  return null;
}

type RawCameraDevice = {
  kind?: unknown;
  deviceId?: unknown;
  label?: unknown;
  groupId?: unknown;
  stale?: unknown;
  readyState?: unknown;
};

function optionalDeviceFields(entry: RawCameraDevice): Pick<CameraDevice, 'groupId' | 'stale' | 'readyState'> {
  const extra: Pick<CameraDevice, 'groupId' | 'stale' | 'readyState'> = {};
  if (typeof entry.groupId === 'string') extra.groupId = entry.groupId;
  if (typeof entry.stale === 'boolean') extra.stale = entry.stale;
  if (entry.readyState === 'live' || entry.readyState === 'ended') extra.readyState = entry.readyState;
  return extra;
}

function normalizeCameraDevice(raw: unknown): CameraDevice | null {
  if (!raw || typeof raw !== 'object') return null;
  // SAFETY: raw is a non-null object; each accessed property is runtime-checked
  const entry = raw as RawCameraDevice;
  if (entry.kind !== 'videoinput') return null;
  return {
    deviceId: typeof entry.deviceId === 'string' ? entry.deviceId : '',
    label: typeof entry.label === 'string' ? entry.label : '',
    kind: 'videoinput',
    ...optionalDeviceFields(entry),
  };
}

function normalizeVideoInputs(raw: unknown): CameraDevice[] {
  if (!Array.isArray(raw)) return [];
  const cameras: CameraDevice[] = [];
  for (const item of raw) {
    const normalized = normalizeCameraDevice(item);
    if (normalized) cameras.push(normalized);
  }
  return cameras;
}

function normalizeCameraChoice(raw: unknown): CameraChoice {
  if (!raw || typeof raw !== 'object') return AUTOMATIC_CAMERA;
  // SAFETY: raw is a non-null object; fields are validated as strings before return
  const candidate = raw as { deviceId?: unknown; deviceLabel?: unknown };
  if (typeof candidate.deviceId !== 'string' || typeof candidate.deviceLabel !== 'string') return AUTOMATIC_CAMERA;
  return { deviceId: candidate.deviceId, deviceLabel: candidate.deviceLabel };
}

function attachVideoSink(video: VideoSink, stream: CameraStream): boolean {
  try {
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    return true;
  } catch {
    // REASON: sink attachment failure is signaled via false so start() cleans up and reports error
    return false;
  }
}

function clearVideoSink(video: VideoSink): void {
  try {
    video.srcObject = null;
  } catch {
    // REASON: sink clear errors must not abort teardown
  }
}

async function safePlayVideo(video: VideoSink): Promise<void> {
  try {
    await video.play();
  } catch {
    // REASON: refused autoplay or throwing play() leaves the stream on the sink for the portrait <video>
  }
}

function liveTraceDetails(target: CameraTarget, movedOffPhone: boolean, settings: TrackSettingsInfo): JsonRecord {
  const picked: JsonRecord = {
    pick: target.pick satisfies CameraPick,
    phones: target.phones,
    ...(movedOffPhone ? { moved_off_phone: true } : {}),
  };
  return settings.width !== undefined && settings.height !== undefined
    ? { ...picked, width: settings.width, height: settings.height }
    : picked;
}

export class CameraCapture {
  private stream: CameraStream | null = null;
  private video: VideoSink | null = null;
  private activeDeviceId = '';
  private detachEnded: (() => void) | null = null;
  private generation = 0;
  private listGeneration = 0;
  private disposed = false;
  private state: CameraState = 'off';

  constructor(
    private readonly devices: MediaDevicesLike | undefined,
    private readonly onState: (state: CameraState) => void,
    private readonly trace: CameraTrace,
    private readonly options: CameraCaptureOptions = {},
  ) {}

  private isActive(): boolean {
    return this.state === 'starting' || this.state === 'live';
  }

  private isStale(generation: number): boolean {
    return this.disposed || generation !== this.generation;
  }

  private notifyDevices(cameras: CameraDevice[]): void {
    try {
      this.options.onDevices?.(cameras);
    } catch {
      // REASON: isolate observer failures so stale-device retirement still runs
    }
  }

  async listCameras(): Promise<CameraDevice[]> {
    if (!this.devices?.enumerateDevices || this.disposed) return [];
    const listGen = ++this.listGeneration;
    const captureGen = this.generation;
    let cameras: CameraDevice[];
    try {
      cameras = normalizeVideoInputs(await this.devices.enumerateDevices());
    } catch {
      // REASON: no listing (insecure origin or test page) falls back to automatic default
      return [];
    }
    if (this.disposed || listGen !== this.listGeneration) return cameras;
    this.notifyDevices(cameras);
    if (captureGen === this.generation) this.retireIfStale(cameras);
    return cameras;
  }

  private clearTrackListener(): void {
    const detach = this.detachEnded;
    this.detachEnded = null;
    try {
      detach?.();
    } catch {
      // REASON: removeEventListener errors must not abort teardown
    }
  }

  private bindTrackEnded(track: CameraTrack | undefined, generation: number): void {
    this.clearTrackListener();
    if (!track?.addEventListener) return;
    const onEnded = () => {
      if (this.isStale(generation) || !this.isActive()) return;
      this.retireEnded('track_ended');
    };
    try {
      track.addEventListener('ended', onEnded);
      this.detachEnded = () => track.removeEventListener?.('ended', onEnded);
    } catch {
      // REASON: track listener registration failure leaves detachEnded empty instead of aborting live start
      this.detachEnded = null;
    }
  }

  private teardown(extra?: JsonRecord): void {
    this.generation++;
    this.clearTrackListener();
    const was = this.state;
    const stream = this.stream;
    const video = this.video;
    this.stream = null;
    this.video = null;
    this.activeDeviceId = '';
    if (stream) stopAll(stream);
    if (video) clearVideoSink(video);
    if (was !== 'off') this.set('off', extra);
  }

  private retireEnded(reason: 'track_ended' | 'device_stale'): void {
    this.teardown({ reason });
  }

  private retireIfStale(cameras: readonly CameraDevice[]): void {
    if (!this.isActive() || !this.stream) return;
    const trackReadyState = trackReadyStateOf(firstVideoTrack(this.stream));
    if (trackReadyState === 'ended') {
      this.retireEnded('track_ended');
      return;
    }
    if (!this.activeDeviceId) return;
    const lifecycle = deviceChoiceLifecycle({
      devices: cameras,
      kind: 'videoinput',
      selectedDeviceId: this.activeDeviceId,
      trackReadyState,
      active: true,
    });
    if (lifecycle.retire) this.retireEnded('device_stale');
  }

  private choice(): CameraChoice {
    try {
      return normalizeCameraChoice(this.options.choice?.());
    } catch {
      // REASON: throwing choice callback falls back to automatic camera selection
      return AUTOMATIC_CAMERA;
    }
  }

  private set(state: CameraState, extra: JsonRecord = {}): void {
    this.state = state;
    try {
      this.onState(state);
    } catch {
      // REASON: isolate state observer failures so tracing and lifecycle teardown complete
    }
    try {
      this.trace('camera', { state, ...extra });
    } catch {
      // REASON: isolate trace sink failures from camera lifecycle
    }
  }

  private async replaceContinuityStream(
    stream: CameraStream,
    resolved: CameraTarget,
    openedDeviceId: string,
    generation: number,
  ): Promise<SettledStream | null> {
    if (resolved.pick === 'phone-only' || !resolved.deviceId) {
      stopAll(stream);
      this.set('phone-only', { pick: 'phone-only', phones: resolved.phones });
      return null;
    }
    if (resolved.deviceId === openedDeviceId) return { stream, target: resolved, movedOffPhone: false };
    stopAll(stream);
    const replacement = await this.open(resolved.deviceId, generation);
    return replacement ? { stream: replacement, target: resolved, movedOffPhone: true } : null;
  }

  private async settleContinuityFallback(
    stream: CameraStream,
    target: CameraTarget,
    generation: number,
  ): Promise<SettledStream | null> {
    if (target.pick !== 'default') return { stream, target, movedOffPhone: false };
    const opened = openedTrack(stream);
    if (!isContinuityCamera(opened.label)) {
      void this.listCameras();
      return { stream, target, movedOffPhone: false };
    }
    const resolved = resolveCamera(this.choice(), await this.listCameras());
    if (this.isStale(generation)) {
      stopAll(stream);
      return null;
    }
    return this.replaceContinuityStream(stream, resolved, opened.deviceId, generation);
  }

  private resolveTargetFrom(listed: readonly CameraDevice[]): CameraTarget | null {
    const target = resolveCamera(this.choice(), listed);
    if (target.pick === 'phone-only') {
      this.set('phone-only', { pick: target.pick, phones: target.phones });
      return null;
    }
    return target;
  }

  private async settleOpenedStream(
    initialStream: CameraStream,
    target: CameraTarget,
    generation: number,
  ): Promise<(SettledStream & { activeTrack: CameraTrack }) | null> {
    const settled = await this.settleContinuityFallback(initialStream, target, generation);
    if (!settled) return null;
    const activeTrack = firstVideoTrack(settled.stream);
    if (!activeTrack || trackReadyStateOf(activeTrack) === 'ended') {
      stopAll(settled.stream);
      this.set('no-device', { reason: activeTrack ? 'track_ended' : 'no_video_track' });
      return null;
    }
    return { ...settled, activeTrack };
  }

  private async openAndActivate(target: CameraTarget, video: VideoSink, generation: number): Promise<void> {
    const initialStream = await this.open(target.deviceId, generation);
    if (!initialStream) return;
    const acquired = await this.settleOpenedStream(initialStream, target, generation);
    if (!acquired) return;
    await this.attachAndPlay(acquired, video, generation);
  }

  private async attachAndPlay(
    settled: SettledStream & { activeTrack: CameraTrack },
    video: VideoSink,
    generation: number,
  ): Promise<void> {
    const { stream, target, movedOffPhone, activeTrack } = settled;
    const initialSettings = readTrackSettings(activeTrack);
    this.stream = stream;
    this.video = video;
    this.activeDeviceId = initialSettings.deviceId || target.deviceId;
    if (!attachVideoSink(video, stream)) {
      this.stream = null;
      this.video = null;
      this.activeDeviceId = '';
      stopAll(stream);
      clearVideoSink(video);
      this.set('error', { error: 'sink_attach_failed' });
      return;
    }
    this.bindTrackEnded(activeTrack, generation);
    await safePlayVideo(video);
    if (this.isStale(generation)) return;
    if (trackReadyStateOf(activeTrack) === 'ended') {
      this.retireEnded('track_ended');
      return;
    }
    this.set('live', liveTraceDetails(target, movedOffPhone, readTrackSettings(activeTrack)));
  }

  async start(video: VideoSink): Promise<void> {
    if (this.disposed || this.isActive()) return;
    if (!this.devices) {
      this.set('unsupported');
      return;
    }
    const generation = ++this.generation;
    this.set('starting');
    if (this.isStale(generation)) return;
    const listed = this.devices.enumerateDevices ? await this.listCameras() : [];
    if (this.isStale(generation)) return;
    const target = this.resolveTargetFrom(listed);
    if (!target) return;
    await this.openAndActivate(target, video, generation);
  }

  private async open(deviceId: string, generation: number): Promise<CameraStream | null> {
    let stream: CameraStream;
    try {
      stream = await this.devices!.getUserMedia(deviceId ? cameraConstraints(deviceId) : CAMERA_CONSTRAINTS);
    } catch (error) {
      if (!this.isStale(generation)) this.set(cameraErrorState(error), { error: errorName(error) });
      return null;
    }
    if (this.isStale(generation)) {
      stopAll(stream);
      return null;
    }
    return stream;
  }

  async restart(video: VideoSink): Promise<void> {
    if (!this.isActive()) return;
    this.stop();
    await this.start(video);
  }

  stop(): void {
    this.teardown();
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
  }
}

function browserMediaDevices(): MediaDevicesLike | undefined {
  if (typeof navigator === 'undefined' || typeof navigator.mediaDevices?.getUserMedia !== 'function') return undefined;
  return navigator.mediaDevices;
}

function streamSink(onStream: (stream: MediaStream | null) => void): VideoSink {
  let held: CameraStream | MediaProvider | null = null;
  return {
    muted: true,
    playsInline: true,
    get srcObject() {
      return held;
    },
    set srcObject(value: CameraStream | MediaProvider | null) {
      held = value;
      // SAFETY: CameraCapture assigns either the browser MediaStream from getUserMedia or null
      onStream((value as MediaStream | null) ?? null);
    },
    play: () => Promise.resolve(),
  };
}

export function useCamera(trace: CameraTrace) {
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [sink] = useState(() => streamSink(setStream));
  const [state, setState] = useState<CameraState>('off');
  const [choice, setChoice] = useState<CameraChoice>(() => loadCameraChoice(browserStorage()));
  const choiceRef = useRef(choice);
  const [cameras, setCameras] = useState<CameraDevice[]>([]);
  const camerasRef = useRef<CameraDevice[]>([]);
  const enumeratedRef = useRef(false);
  const traceRef = useRef(trace);
  traceRef.current = trace;
  const capture = useRef<CameraCapture | null>(null);
  useEffect(() => {
    const cam = new CameraCapture(browserMediaDevices(), setState, (event, data) => traceRef.current(event, data),
      {
        choice: () => choiceRef.current,
        onDevices: (listed) => {
          const next = videoInputs(listed);
          enumeratedRef.current = true;
          camerasRef.current = next;
          setCameras(next);
        },
      });
    capture.current = cam;
    const devices = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
    const changed = () => void cam.listCameras();
    void cam.listCameras();
    devices?.addEventListener?.('devicechange', changed);
    return () => {
      devices?.removeEventListener?.('devicechange', changed);
      cam.dispose();
      capture.current = null;
    };
  }, []);
  const start = useCallback(() => void capture.current?.start(sink), [sink]);
  const stop = useCallback(() => capture.current?.stop(), []);
  const refresh = useCallback(() => void capture.current?.listCameras(), []);
  const choose = useCallback((next: CameraChoice) => {
    if (next.deviceId !== '' && enumeratedRef.current && !canConfirmDeviceChoice(camerasRef.current, 'videoinput', next.deviceId)) {
      return;
    }
    choiceRef.current = next;
    setChoice(next);
    saveCameraChoice(browserStorage(), next);
    void capture.current?.restart(sink);
  }, [sink]);
  return { stream: state === 'live' ? stream : null, state, start, stop, choice, cameras, choose, refresh };
}
