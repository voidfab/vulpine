import type { DeviceInventoryRowModel, DeviceKind } from './devices';
import { denseOwn, ownProp } from './textSanitize';

export const DEVICE_PICKER_KINDS: readonly DeviceKind[] = [
  'audioinput',
  'audiooutput',
  'videoinput',
];

export type DevicePickerSelection = {
  audioinput?: string | null;
  audiooutput?: string | null;
  videoinput?: string | null;
};

export type DevicePickerColumns = Record<DeviceKind, DeviceInventoryRowModel[]>;

export function isDeviceSelectable(device: DeviceInventoryRowModel | null | undefined): boolean {
  return (
    device !== null &&
    device !== undefined &&
    typeof device === 'object' &&
    ownProp(device, 'stale') !== true &&
    ownProp(device, 'readyState') !== 'ended'
  );
}

export function isPickerSelectionConfirmable(
  devices: readonly DeviceInventoryRowModel[],
  selected: DevicePickerSelection = {},
): boolean {
  const columns = devicesByKind(devices);
  for (const kind of DEVICE_PICKER_KINDS) {
    const pickedId = ownProp(selected, kind);
    if (pickedId === undefined || pickedId === null || pickedId === '') continue;
    if (typeof pickedId !== 'string') return false;
    const match = columns[kind].find((device) => ownProp(device, 'deviceId') === pickedId);
    if (!isDeviceSelectable(match)) return false;
  }
  return true;
}

function isDeviceKind(value: unknown, columns: DevicePickerColumns): value is DeviceKind {
  return typeof value === 'string' && Object.hasOwn(columns, value);
}

export function devicesByKind(
  devices: readonly DeviceInventoryRowModel[],
): DevicePickerColumns {
  const columns: DevicePickerColumns = {
    audioinput: [],
    audiooutput: [],
    videoinput: [],
  };
  if (!devices || typeof devices !== 'object') return columns;
  const iterable = Array.isArray(devices)
    ? denseOwn(devices)
    : typeof devices[Symbol.iterator] === 'function'
      ? devices
      : null;
  if (!iterable) return columns;
  for (const device of iterable) {
    const kind = ownProp(device, 'kind');
    if (device !== null && typeof device === 'object' && isDeviceKind(kind, columns)) {
      columns[kind].push(device);
    }
  }
  return columns;
}
