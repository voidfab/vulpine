import { deviceLifecycle, type DeviceLifecycleInput } from './lifecycle';
import { ownProp, sanitizeUiText } from './textSanitize';

export type DeviceLifecycleProps = DeviceLifecycleInput & {
  className?: string;
};

export function DeviceLifecycle({ className, ...input }: DeviceLifecycleProps) {
  const model = deviceLifecycle(input);
  return (
    <div
      className={className}
      data-chrome="device-lifecycle"
      data-phase={model.phase}
      data-interactive={model.interactive ? 'true' : 'false'}
      data-loader={model.loader ? 'true' : 'false'}
      data-retire={model.retire ? 'true' : 'false'}
      data-selected-id={sanitizeUiText(ownProp(model.selected, 'deviceId'))}
    />
  );
}
