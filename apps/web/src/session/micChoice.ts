/**
 * Which microphone Vigil opens. A many-channel mixer's
 * default capture can be near silent, so the choice is kept
 * per viewer so it survives a reload, with VITE_VULPINE_VIGIL_MIC_* as the
 * defaults (the old spelling is read for one release through vigilEnv).
 */
export type MicChoice = {
  /** The browser's device id; rotates per origin/profile, so the label is the fallback. */
  deviceId: string;
  deviceLabel: string;
  /** Physical input channel, 1-based (Glyph's `input_channel`). */
  inputChannel: number;
  /** Echo cancellation, noise suppression and gain control off. */
  rawCapture: boolean;
};

import type { DeviceTrackReadyState } from '@voidfab/vulpine-voice-ui';
import { isSelectableDevice } from '../deviceSelection';
import { isPlainObject, ownProp } from '../portrait/webpSidecar';
import { vigilEnv, type VigilEnvSource } from '../vigilEnv';

export type MicDevice = {
  deviceId: string;
  label: string;
  kind: string;
  groupId?: string;
  stale?: boolean;
  readyState?: DeviceTrackReadyState;
};

type ChoiceStore = { getItem(key: string): string | null; setItem(key: string, value: string): void };

export const MIC_CHOICE_STORAGE_KEY = 'codec.micChoice.v1';
export const MAX_INPUT_CHANNEL = 32;
const MAX_STORED_MIC_CHOICE_CHARS = 4096;

function validChannel(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_INPUT_CHANNEL;
}

export function micChoiceDefaults(env: VigilEnvSource): MicChoice {
  const channel = Number(vigilEnv(env, 'MIC_CHANNEL'));
  return {
    deviceId: '',
    deviceLabel: vigilEnv(env, 'MIC_DEVICE')?.trim() ?? '',
    inputChannel: validChannel(channel) ? channel : 1,
    rawCapture: vigilEnv(env, 'MIC_RAW') === 'true',
  };
}

export function loadMicChoice(storage: ChoiceStore | undefined, defaults: MicChoice): MicChoice {
  try {
    const raw = storage?.getItem(MIC_CHOICE_STORAGE_KEY);
    if (!raw || raw.length > MAX_STORED_MIC_CHOICE_CHARS) return defaults;
    const saved: unknown = JSON.parse(raw);
    if (!isPlainObject(saved)) return defaults;
    const deviceId = ownProp(saved, 'deviceId');
    const deviceLabel = ownProp(saved, 'deviceLabel');
    const inputChannel = ownProp(saved, 'inputChannel');
    const rawCapture = ownProp(saved, 'rawCapture');
    if (typeof deviceId !== 'string' || typeof deviceLabel !== 'string'
      || !validChannel(inputChannel) || typeof rawCapture !== 'boolean') return defaults;
    return { deviceId, deviceLabel, inputChannel, rawCapture };
  } catch {
    // REASON: corrupt JSON or restricted storage falls back to default mic choice
    return defaults;
  }
}

export function saveMicChoice(storage: ChoiceStore | undefined, choice: MicChoice) {
  try {
    storage?.setItem(MIC_CHOICE_STORAGE_KEY, JSON.stringify(choice));
  } catch {
    // REASON: blocked site storage keeps mic choice for the current page only
  }
}

/** The device to open: the saved id, else the input whose label matches, else the system default (''). */
export function resolveMicDevice(choice: MicChoice, devices: MicDevice[]): string {
  if (!Array.isArray(devices)) return '';
  const inputs = devices.filter(
    (device) => device?.kind === 'audioinput' && isSelectableDevice(device, 'audioinput'),
  );
  const deviceId = typeof choice?.deviceId === 'string' ? choice.deviceId : '';
  if (deviceId && inputs.some((device) => device.deviceId === deviceId)) return deviceId;
  const label = typeof choice?.deviceLabel === 'string' ? choice.deviceLabel.trim().toLowerCase() : '';
  if (label) {
    const byLabel = inputs.find((device) => device.label.trim().toLowerCase() === label)
      ?? inputs.find((device) => device.label.toLowerCase().includes(label));
    if (byLabel) return byLabel.deviceId;
  }
  return '';
}

export function micStreamerOptions(choice: MicChoice, devices: MicDevice[]) {
  return {
    deviceId: resolveMicDevice(choice, devices),
    inputChannel: validChannel(choice?.inputChannel) ? choice.inputChannel : 1,
    rawCapture: choice?.rawCapture === true,
  };
}
