import type { MicrophoneCaptureFault } from '@voidfab/vulpine-voice-client';
import {
  deviceLifecycle,
  isDeviceSelectable,
  isPickerSelectionConfirmable,
  type DeviceInventoryRowModel,
  type DeviceLifecycleModel,
  type DevicePermission,
  type DeviceTrackReadyState,
} from '@voidfab/vulpine-voice-ui';
import { cleanDisplayText } from './displaySanitize';
import { MIC_GONE, MIC_MISSING, micFaultOnDeviceChange, micFaultOnPermission } from './session/actionGate';

export type VigilDeviceKind = 'audioinput' | 'videoinput';

export type VigilDeviceLike = {
  deviceId: string;
  label: string;
  kind?: string;
  groupId?: string;
  stale?: boolean;
  readyState?: DeviceTrackReadyState;
};

type MicCaptureFaultHooks = {
  isCurrent: () => boolean;
  isActive?: () => boolean;
  selectedDeviceId: () => string;
  permission?: () => string;
  apiFault: string;
  stopCaptureForGate: () => void;
  onRetired: (fault: string, effectiveFault: string, deviceId: string) => void;
};

function isVigilDeviceKind(kind: unknown): kind is VigilDeviceKind {
  return kind === 'audioinput' || kind === 'videoinput';
}

function isDeviceLike(device: unknown): device is VigilDeviceLike {
  if (!device || typeof device !== 'object') return false;
  return typeof Reflect.get(device, 'deviceId') === 'string' && typeof Reflect.get(device, 'label') === 'string';
}

function normalizeReadyState(value: unknown): DeviceTrackReadyState | undefined {
  return value === 'live' || value === 'ended' ? value : undefined;
}

function normalizePermission(value: unknown): DevicePermission {
  return value === 'granted' || value === 'denied' || value === 'notAsked' ? value : 'granted';
}

function toDeviceInventoryRow(
  device: VigilDeviceLike,
  kind: VigilDeviceKind,
): DeviceInventoryRowModel {
  const kindMismatch = typeof device.kind === 'string' && device.kind !== '' && device.kind !== kind;
  const readyState = normalizeReadyState(device.readyState);
  const stale = device.stale === true || kindMismatch;
  return {
    deviceId: device.deviceId,
    label: device.label,
    kind,
    groupId: typeof device.groupId === 'string' ? device.groupId : '',
    ...(stale || device.stale === false ? { stale } : {}),
    ...(readyState !== undefined ? { readyState } : {}),
  };
}

function toInventoryRows(
  devices: readonly VigilDeviceLike[],
  kind: VigilDeviceKind,
): DeviceInventoryRowModel[] {
  if (!Array.isArray(devices)) return [];
  const rows: DeviceInventoryRowModel[] = [];
  for (const device of devices) {
    if (isDeviceLike(device)) rows.push(toDeviceInventoryRow(device, kind));
  }
  return rows;
}

export function isSelectableDevice(
  device: VigilDeviceLike | null | undefined,
  kind: VigilDeviceKind,
): boolean {
  if (!isVigilDeviceKind(kind) || !isDeviceLike(device)) return false;
  return isDeviceSelectable(toDeviceInventoryRow(device, kind));
}

export function canConfirmDeviceChoice(
  devices: readonly VigilDeviceLike[],
  kind: VigilDeviceKind,
  deviceId: string,
): boolean {
  if (!isVigilDeviceKind(kind) || typeof deviceId !== 'string') return false;
  if (deviceId === '') return true;
  const rows = toInventoryRows(devices, kind);
  const selection = kind === 'audioinput' ? { audioinput: deviceId } : { videoinput: deviceId };
  return isPickerSelectionConfirmable(rows, selection);
}

export function resolveSelectableChoice(
  devices: readonly VigilDeviceLike[],
  kind: VigilDeviceKind,
  nextId: string,
): { deviceId: string; deviceLabel: string } | null {
  if (!canConfirmDeviceChoice(devices, kind, nextId)) return null;
  if (nextId === '') return { deviceId: '', deviceLabel: '' };
  if (!Array.isArray(devices)) return null;
  const match = devices.find((entry) => isDeviceLike(entry) && entry.deviceId === nextId);
  return match ? { deviceId: match.deviceId, deviceLabel: match.label } : null;
}

export function deviceOptionMeta(
  device: VigilDeviceLike,
  kind: VigilDeviceKind,
  label: string,
): { selectable: boolean; label: string } {
  const safeLabel = cleanDisplayText(typeof label === 'string' ? label : '');
  const selectable = isSelectableDevice(device, kind);
  return { selectable, label: selectable ? safeLabel : `${safeLabel} (unavailable)` };
}

export function deviceChoiceLifecycle(input: {
  devices: readonly VigilDeviceLike[];
  kind: VigilDeviceKind;
  selectedDeviceId: string;
  trackReadyState?: DeviceTrackReadyState | null;
  active?: boolean;
  permission?: DevicePermission;
}): DeviceLifecycleModel {
  const kind: VigilDeviceKind = isVigilDeviceKind(input.kind) ? input.kind : 'audioinput';
  const rows = isVigilDeviceKind(input.kind) ? toInventoryRows(input.devices, kind) : [];
  return deviceLifecycle({
    permission: normalizePermission(input.permission),
    devices: rows,
    selectedDeviceId: typeof input.selectedDeviceId === 'string' ? input.selectedDeviceId : '',
    trackReadyState: normalizeReadyState(input.trackReadyState) ?? null,
    active: Boolean(input.active),
  });
}

export function isMicCaptureLive(listening: boolean, inFlight: boolean): boolean {
  return listening || inFlight;
}

function applyPermissionToMicFault(permission: string, fault: string): string {
  return permission ? micFaultOnPermission(permission, fault) : fault;
}

export function micFaultAfterChoice(permission: string): string {
  return applyPermissionToMicFault(permission, '');
}

export function micFaultAfterDeviceChange(fault: string, permission: string): string {
  return applyPermissionToMicFault(permission, micFaultOnDeviceChange(fault));
}

export function micPermissionAfterCaptureStart(permission: string): string {
  return permission === 'denied' ? 'granted' : permission;
}

export function createMicFaultSetter(
  apiFault: string,
  faultRef: { current: string },
  setRawFault: (next: string | ((prev: string) => string)) => void,
): (next: string | ((prev: string) => string)) => void {
  return (next) => {
    if (typeof next === 'function') {
      const currentStartFault = faultRef.current === apiFault ? '' : faultRef.current;
      const value = next(currentStartFault);
      faultRef.current = apiFault || value;
      setRawFault(value);
      return;
    }
    faultRef.current = apiFault || next;
    setRawFault(next);
  };
}

function shouldPreserveMicGone(input: {
  active: boolean;
  devices: readonly VigilDeviceLike[];
  selectedDeviceId: string;
  faultBeforeRefresh: string;
}): boolean {
  return !input.active
    && input.faultBeforeRefresh === MIC_GONE
    && !canConfirmDeviceChoice(input.devices, 'audioinput', input.selectedDeviceId);
}

export function reconcileMicDevicesAfterRefresh(input: {
  stale: boolean;
  active: boolean;
  devices: readonly VigilDeviceLike[];
  selectedDeviceId: string;
  permission: string;
  faultBeforeRefresh: string;
}): { retireCapture: boolean; nextFault: string | null } {
  if (input.stale || !input.selectedDeviceId) {
    return { retireCapture: false, nextFault: null };
  }
  const lifecycle = deviceChoiceLifecycle({
    devices: input.devices,
    kind: 'audioinput',
    selectedDeviceId: input.selectedDeviceId,
    active: input.active,
  });
  if (input.active && lifecycle.retire) {
    return { retireCapture: true, nextFault: applyPermissionToMicFault(input.permission, MIC_GONE) };
  }
  if (shouldPreserveMicGone(input)) {
    return { retireCapture: false, nextFault: applyPermissionToMicFault(input.permission, MIC_GONE) };
  }
  return { retireCapture: false, nextFault: null };
}

function shouldRetireOnTrackEnded(fault: MicrophoneCaptureFault | null | undefined, hooks: MicCaptureFaultHooks): boolean {
  if (fault?.kind !== 'track_ended') return false;
  try {
    if (!hooks.isCurrent()) return false;
    return hooks.isActive ? Boolean(hooks.isActive()) : true;
  } catch {
    // REASON: a throwing liveness hook fails closed so track-ended events cannot crash the streamer
    return false;
  }
}

function readHookString(getter: (() => string) | undefined): string {
  if (typeof getter !== 'function') return '';
  try {
    const value = getter();
    return typeof value === 'string' ? value : '';
  } catch {
    // REASON: a throwing state reader degrades to empty string so capture retirement still completes
    return '';
  }
}

function retireMicForTrackEnded(hooks: MicCaptureFaultHooks): void {
  const deviceId = readHookString(hooks.selectedDeviceId);
  const rawFault = deviceId ? MIC_GONE : MIC_MISSING;
  const nextFault = applyPermissionToMicFault(readHookString(hooks.permission), rawFault);
  try {
    hooks.stopCaptureForGate();
  } catch {
    // REASON: a throwing capture stop must not prevent reporting the retired mic fault
  }
  try {
    hooks.onRetired(nextFault, hooks.apiFault || nextFault, deviceId);
  } catch {
    // REASON: isolate throwing retirement callback from audio capture event dispatch
  }
}

export function bindMicCaptureFault(
  streamer: { onCaptureFault(cb: (fault: MicrophoneCaptureFault) => void): void },
  hooks: MicCaptureFaultHooks,
): void {
  streamer.onCaptureFault((fault) => {
    if (!shouldRetireOnTrackEnded(fault, hooks)) return;
    retireMicForTrackEnded(hooks);
  });
}
