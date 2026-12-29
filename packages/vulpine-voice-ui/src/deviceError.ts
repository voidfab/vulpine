export type DeviceErrorReason =
  | 'blocked'
  | 'in_use'
  | 'no_microphone'
  | 'not_supported'
  | 'unavailable';

const COPY: Readonly<Record<DeviceErrorReason, string>> = Object.freeze({
  blocked: 'Microphone permission blocked',
  in_use: 'Microphone in use',
  no_microphone: 'No microphone',
  not_supported: 'Microphone not supported',
  unavailable: 'Microphone unavailable',
});

export function normalizeDeviceErrorReason(reason: unknown): DeviceErrorReason {
  switch (reason) {
    case 'blocked':
    case 'in_use':
    case 'no_microphone':
    case 'not_supported':
    case 'unavailable':
      return reason;
    default:
      return 'unavailable';
  }
}

export function micUnavailableText(reason: DeviceErrorReason): string {
  return COPY[normalizeDeviceErrorReason(reason)];
}

export function deviceErrorFromMedia(error: unknown): DeviceErrorReason | null {
  if (error === null || typeof error !== 'object') return null;
  let name = '';
  try {
    if ('name' in error) {
      const rawName: unknown = Reflect.get(error, 'name');
      if (typeof rawName === 'string') name = rawName;
    }
  } catch (err) {
    /* REASON: hostile error getter must fail closed to null */
    void err;
    return null;
  }
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') return 'blocked';
  if (name === 'NotFoundError') return 'no_microphone';
  if (name === 'NotReadableError') return 'in_use';
  if (name === 'NotSupportedError' || name === 'OverconstrainedError') return 'not_supported';
  if (name === 'AbortError') return 'unavailable';
  return null;
}
