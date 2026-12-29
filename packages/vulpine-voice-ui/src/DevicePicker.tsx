import { DeviceInventoryRow } from './DeviceInventoryRow';
import type { DeviceInventoryRowModel } from './devices';
import {
  DEVICE_PICKER_KINDS,
  devicesByKind,
  isDeviceSelectable,
  isPickerSelectionConfirmable,
  type DevicePickerSelection,
} from './picker';
import { ownProp, sanitizeUiText } from './textSanitize';

export type DevicePickerProps = {
  devices?: readonly DeviceInventoryRowModel[];
  selected?: DevicePickerSelection;
  className?: string;
  onSelect?: (selected: DevicePickerSelection) => void;
  onConfirm: (selected: DevicePickerSelection) => void;
  onCancel: () => void;
};

export function DevicePicker({
  devices = [],
  selected = {},
  className,
  onSelect,
  onConfirm,
  onCancel,
}: DevicePickerProps) {
  const safeSelected: DevicePickerSelection =
    selected !== null && typeof selected === 'object' && !Array.isArray(selected) ? selected : {};
  const cleanSelected: DevicePickerSelection = {};
  for (const kind of DEVICE_PICKER_KINDS) {
    const raw = ownProp(safeSelected, kind);
    if (typeof raw === 'string' || raw === null) {
      cleanSelected[kind] = raw;
    }
  }
  const columns = devicesByKind(devices);
  const confirmable = isPickerSelectionConfirmable(devices, safeSelected);
  const selectFn = typeof onSelect === 'function' ? onSelect : undefined;
  const confirmFn = typeof onConfirm === 'function' ? onConfirm : undefined;
  const cancelFn = typeof onCancel === 'function' ? onCancel : undefined;
  return (
    <div className={className} data-chrome="device-picker" data-confirmable={confirmable ? 'true' : 'false'}>
      {DEVICE_PICKER_KINDS.map((kind) => {
        const picked = ownProp(cleanSelected, kind);
        return (
          <ul key={kind} data-kind={kind}>
            {columns[kind].map((device, index) => {
              const selectable = isDeviceSelectable(device);
              const rawId = ownProp(device, 'deviceId');
              const deviceId = typeof rawId === 'string' ? rawId : '';
              return (
                <DeviceInventoryRow
                  key={`${sanitizeUiText(deviceId)}-${index}`}
                  device={{
                    ...device,
                    selected: deviceId.length > 0 && typeof picked === 'string' && picked === deviceId,
                  }}
                  onSelect={
                    selectFn && selectable
                      ? () => selectFn({ ...cleanSelected, [kind]: deviceId })
                      : undefined
                  }
                />
              );
            })}
          </ul>
        );
      })}
      <button type="button" data-action="cancel" onClick={cancelFn}>
        Cancel
      </button>
      <button
        type="button"
        data-action="confirm"
        disabled={!confirmable}
        onClick={() => {
          if (confirmable && confirmFn) confirmFn({ ...cleanSelected });
        }}
      >
        Confirm
      </button>
    </div>
  );
}
