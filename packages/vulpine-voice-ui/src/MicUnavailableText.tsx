import { micUnavailableText, normalizeDeviceErrorReason, type DeviceErrorReason } from './deviceError';

export type MicUnavailableTextProps = {
  reason: DeviceErrorReason;
  className?: string;
};

export function MicUnavailableText({ reason, className }: MicUnavailableTextProps) {
  const safeReason = normalizeDeviceErrorReason(reason);
  return (
    <p className={className} data-reason={safeReason} role="status">
      {micUnavailableText(safeReason)}
    </p>
  );
}
