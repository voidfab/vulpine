import type { DeviceErrorReason } from './deviceError';
import type { DeviceInventoryRowModel, DeviceTrackReadyState } from './devices';
import { denseOwn, ownProp } from './textSanitize';

export type DeviceLifecyclePhase =
  | 'uninitialized'
  | 'probing'
  | 'denied'
  | 'unavailable'
  | 'stale'
  | 'off'
  | 'on';

export type DevicePermission = 'notAsked' | 'denied' | 'granted';

export type DeviceLifecycleInput = {
  permission?: DevicePermission;
  probing?: boolean;
  devices?: readonly DeviceInventoryRowModel[];
  selectedDeviceId?: string | null;
  trackReadyState?: DeviceTrackReadyState | null;
  active?: boolean;
  hidden?: boolean;
  error?: DeviceErrorReason | null;
};

export type DeviceLifecycleModel = {
  phase: DeviceLifecyclePhase;
  interactive: boolean;
  loader: boolean;
  retire: boolean;
  selected: DeviceInventoryRowModel | null;
};

export const DEVICE_LIFECYCLE_PHASES: readonly DeviceLifecyclePhase[] = [
  'uninitialized',
  'probing',
  'denied',
  'unavailable',
  'stale',
  'off',
  'on',
];

const PHASE_SET: ReadonlySet<string> = new Set(DEVICE_LIFECYCLE_PHASES);

const UNAVAILABLE_ERRORS: ReadonlySet<string> = new Set([
  'in_use',
  'no_microphone',
  'not_supported',
  'unavailable',
]);

export function isDeviceLifecyclePhase(value: string): value is DeviceLifecyclePhase {
  return typeof value === 'string' && PHASE_SET.has(value);
}

function findSelectedDevice(
  devices: readonly DeviceInventoryRowModel[],
  selectedId: string,
): DeviceInventoryRowModel | null {
  if (selectedId === '') return null;
  return devices.find((row) => ownProp(row, 'deviceId') === selectedId) ?? null;
}

function isDeviceStale(
  input: unknown,
  selectedId: string,
  selected: DeviceInventoryRowModel | null,
): boolean {
  return (
    (selectedId !== '' && selected === null) ||
    ownProp(input, 'trackReadyState') === 'ended' ||
    ownProp(selected, 'readyState') === 'ended' ||
    ownProp(selected, 'stale') === true
  );
}

function resolveLifecyclePhase(
  input: unknown,
  deviceCount: number,
  identityStale: boolean,
): DeviceLifecyclePhase {
  if (ownProp(input, 'probing') === true) return 'probing';
  const permission = ownProp(input, 'permission');
  const error = ownProp(input, 'error');
  if (permission === 'denied' || error === 'blocked') return 'denied';
  if (identityStale) return 'stale';
  const hasUnavailableError = typeof error === 'string' && UNAVAILABLE_ERRORS.has(error);
  if (hasUnavailableError || (permission === 'granted' && deviceCount === 0)) return 'unavailable';
  if (permission !== 'granted') return 'uninitialized';
  return ownProp(input, 'active') === true ? 'on' : 'off';
}

export function deviceLifecycle(input: DeviceLifecycleInput = {}): DeviceLifecycleModel {
  const rawDevices = ownProp(input, 'devices');
  const devices = Array.isArray(rawDevices)
    ? denseOwn(rawDevices).filter((row): row is DeviceInventoryRowModel => row !== null && typeof row === 'object')
    : [];
  const rawSelectedId = ownProp(input, 'selectedDeviceId');
  const selectedId = typeof rawSelectedId === 'string' ? rawSelectedId : '';
  const selected = findSelectedDevice(devices, selectedId);
  const identityStale = isDeviceStale(input, selectedId, selected);
  const phase = resolveLifecyclePhase(input, devices.length, identityStale);

  return {
    phase,
    interactive: phase === 'off' || phase === 'on',
    loader: phase === 'uninitialized' || phase === 'probing',
    retire: ownProp(input, 'hidden') === true || identityStale,
    selected,
  };
}
