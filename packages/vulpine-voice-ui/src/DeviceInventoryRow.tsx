import type { DeviceInventoryRowModel, DeviceKind, DeviceTrackReadyState } from './devices';
import { denseOwn, ownProp, sanitizeUiText } from './textSanitize';

export type DeviceInventoryRowProps = {
  device: DeviceInventoryRowModel;
  className?: string;
  onSelect?: () => void;
};

function normalizeDeviceKind(value: unknown): DeviceKind | '' {
  switch (value) {
    case 'audioinput':
    case 'audiooutput':
    case 'videoinput':
      return value;
    default:
      return '';
  }
}

function normalizeDeviceReadyState(value: unknown): DeviceTrackReadyState | '' {
  switch (value) {
    case 'live':
    case 'ended':
      return value;
    default:
      return '';
  }
}

export function DeviceInventoryRow({ device, className, onSelect }: DeviceInventoryRowProps) {
  const deviceId = sanitizeUiText(ownProp(device, 'deviceId'));
  const kind = normalizeDeviceKind(ownProp(device, 'kind'));
  const groupId = sanitizeUiText(ownProp(device, 'groupId'));
  const readyState = normalizeDeviceReadyState(ownProp(device, 'readyState'));
  const label = sanitizeUiText(ownProp(device, 'label'));
  const rawConstraints = ownProp(device, 'supportedConstraints');
  const constraints = Array.isArray(rawConstraints) ? denseOwn(rawConstraints) : undefined;
  const enabled = ownProp(device, 'enabled');
  const muted = ownProp(device, 'muted');
  const selected = ownProp(device, 'selected');
  const stale = ownProp(device, 'stale');
  const selectFn = typeof onSelect === 'function' ? onSelect : undefined;
  return (
    <li
      className={className}
      role={selectFn ? 'button' : undefined}
      onClick={selectFn}
      data-device-id={deviceId}
      data-kind={kind}
      data-group-id={groupId}
      data-ready-state={readyState}
      data-enabled={enabled === undefined ? '' : enabled ? 'true' : 'false'}
      data-muted={muted === undefined ? '' : muted ? 'true' : 'false'}
      data-selected={selected ? 'true' : 'false'}
      data-stale={stale ? 'true' : 'false'}
    >
      <span data-field="label">{label}</span>
      <span data-field="kind">{kind}</span>
      {readyState ? <span data-field="readyState">{readyState}</span> : null}
      {constraints?.map((constraint, index) => {
        const safeConstraint = sanitizeUiText(constraint);
        return (
          <span key={`${safeConstraint}-${index}`} data-field="constraint">
            {safeConstraint}
          </span>
        );
      })}
    </li>
  );
}
