import { denseOwn, ownProp } from './textSanitize';

export type DeviceKind = 'audioinput' | 'audiooutput' | 'videoinput';

export type DeviceTrackReadyState = 'live' | 'ended';

export type DeviceInventoryRowModel = {
  deviceId: string;
  label: string;
  kind: DeviceKind;
  groupId: string;
  enabled?: boolean;
  muted?: boolean;
  readyState?: DeviceTrackReadyState;
  supportedConstraints?: readonly string[];
  selected?: boolean;
  stale?: boolean;
};

export function sortDevicesByLabel(
  devices: readonly DeviceInventoryRowModel[],
): DeviceInventoryRowModel[] {
  if (!Array.isArray(devices)) return [];
  return denseOwn(devices).sort((left, right) => {
    const rawLeftLabel = ownProp(left, 'label');
    const rawRightLabel = ownProp(right, 'label');
    const leftLabel = typeof rawLeftLabel === 'string' ? rawLeftLabel : '';
    const rightLabel = typeof rawRightLabel === 'string' ? rawRightLabel : '';
    const byLabel = leftLabel.localeCompare(rightLabel);
    if (byLabel !== 0) return byLabel;
    const rawLeftId = ownProp(left, 'deviceId');
    const rawRightId = ownProp(right, 'deviceId');
    const leftId = typeof rawLeftId === 'string' ? rawLeftId : '';
    const rightId = typeof rawRightId === 'string' ? rawRightId : '';
    return leftId.localeCompare(rightId);
  });
}
