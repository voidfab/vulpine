/**
 * Which camera Vigil opens is shaped like the microphone's pick (src/session/micChoice.ts).
 * With no pick, getUserMedia takes the system's first camera, and on a Mac with a Continuity Camera that is often
 * the iPhone. So "automatic" prefers the Mac's
 * own camera, then any camera that is not an iPhone, and never opens an iPhone on its own: a phone is used only when
 * the person picks it. The pick is kept per viewer, like the mic's; the camera itself still never starts unasked.
 */
import type { DeviceTrackReadyState } from '@voidfab/vulpine-voice-ui';
import { isSelectableDevice } from '../deviceSelection';
import { cleanDisplayText } from '../displaySanitize';
import { isPlainObject, ownProp } from '../portrait/webpSidecar';

export type CameraChoice = {
  /** The browser's device id; rotates per origin/profile, so the label is the fallback. '' is automatic. */
  deviceId: string;
  deviceLabel: string;
};

export type CameraDevice = {
  deviceId: string;
  label: string;
  kind: string;
  groupId?: string;
  stale?: boolean;
  readyState?: DeviceTrackReadyState;
};

/** How a start's device was settled: the saved id, the saved label, automatic, the browser default, or only phones. */
export type CameraPick = 'saved' | 'label' | 'auto' | 'default' | 'phone-only';

type ChoiceStore = { getItem(key: string): string | null; setItem(key: string, value: string): void };

export const CAMERA_CHOICE_STORAGE_KEY = 'vigil.cameraChoice.v1';
export const AUTOMATIC_CAMERA: CameraChoice = Object.freeze({ deviceId: '', deviceLabel: '' });
const MAX_STORED_CAMERA_CHOICE_CHARS = 4096;

/** A Continuity Camera: the iPhone (or its Desk View) as macOS names it, e.g. "Alex's iPhone Camera". */
export function isContinuityCamera(label: string): boolean {
  return /\biphone\b|\bipad\b|continuity|desk view/i.test(label);
}

/** The Mac's own camera, as WebKit and Chromium name it ("FaceTime HD Camera", "MacBook Air Camera"). */
export function isBuiltInCamera(label: string): boolean {
  return /facetime|built-?in|\b(macbook|imac)\b/i.test(label) && !isContinuityCamera(label);
}

export function loadCameraChoice(storage: ChoiceStore | null | undefined): CameraChoice {
  try {
    const raw = storage?.getItem(CAMERA_CHOICE_STORAGE_KEY);
    if (!raw || raw.length > MAX_STORED_CAMERA_CHOICE_CHARS) return AUTOMATIC_CAMERA;
    const saved: unknown = JSON.parse(raw);
    if (!isPlainObject(saved)) return AUTOMATIC_CAMERA;
    const deviceId = ownProp(saved, 'deviceId');
    const deviceLabel = ownProp(saved, 'deviceLabel');
    if (typeof deviceId !== 'string' || typeof deviceLabel !== 'string') return AUTOMATIC_CAMERA;
    return { deviceId, deviceLabel };
  } catch {
    // REASON: unreadable site data or a bad saved value: automatic, the same as nothing saved
    return AUTOMATIC_CAMERA;
  }
}

export function saveCameraChoice(storage: ChoiceStore | null | undefined, choice: CameraChoice) {
  try {
    storage?.setItem(CAMERA_CHOICE_STORAGE_KEY, JSON.stringify(choice));
  } catch {
    // REASON: blocked site data: the choice lasts this page only.
  }
}

export function videoInputs(devices: readonly CameraDevice[]): CameraDevice[] {
  if (!Array.isArray(devices)) return [];
  return devices.filter((device) => device?.kind === 'videoinput' && device.deviceId && device.deviceId !== 'default');
}

/**
 * The camera to open. A pick that is listed wins (by id, then by label when the id rotated); otherwise automatic:
 * the Mac's own camera, else the first camera that is not a phone, else nothing ('phone-only': a phone is opened
 * only when picked). With no labels to read (no camera grant yet), the browser's default ('default'): the start
 * reads the opened track's label and moves off a phone (CameraCapture.start).
 */
export function resolveCamera(choice: CameraChoice, devices: readonly CameraDevice[]): { deviceId: string; pick: CameraPick; phones: number } {
  const inputs = videoInputs(devices).filter((device) => isSelectableDevice(device, 'videoinput'));
  const phones = inputs.filter((device) => isContinuityCamera(device.label)).length;
  if (choice.deviceId && inputs.some((device) => device.deviceId === choice.deviceId)) return { deviceId: choice.deviceId, pick: 'saved', phones };
  const label = choice.deviceLabel.trim().toLowerCase();
  if (label) {
    const byLabel = inputs.find((device) => device.label.trim().toLowerCase() === label);
    if (byLabel) return { deviceId: byLabel.deviceId, pick: 'label', phones };
  }
  const labeled = inputs.filter((device) => device.label.trim());
  if (labeled.length === 0) return { deviceId: '', pick: 'default', phones };
  const own = labeled.find((device) => isBuiltInCamera(device.label)) ?? labeled.find((device) => !isContinuityCamera(device.label));
  if (own) return { deviceId: own.deviceId, pick: 'auto', phones };
  return { deviceId: '', pick: 'phone-only', phones };
}

/** 720p video, never audio; pinned to the device when one was settled. */
export function cameraConstraints(deviceId: string): MediaStreamConstraints {
  return { video: deviceId ? { width: 1280, height: 720, deviceId: { exact: deviceId } } : { width: 1280, height: 720 }, audio: false };
}

/** The device menu's line for one camera: its label (a phone says so), or its place when the browser hides labels. */
export function cameraOptionLabel(device: CameraDevice, index: number): string {
  const label = cleanDisplayText(device.label);
  const n = Number.isFinite(index) && index >= 0 ? Math.floor(index) + 1 : 1;
  if (!label) return `camera ${n}`;
  return isContinuityCamera(label) ? `${label} (iPhone, Continuity)` : label;
}
