import type { TransportConnectState } from './connect';
import { inflightCancel, type InflightCancelContext } from './inflight';
import type { ReadinessPillModel } from './readiness';

export type InflightCancelProps = {
  inflight: boolean;
  connectState?: TransportConnectState;
  readiness?: readonly ReadinessPillModel[];
  className?: string;
  onCancel?: () => void;
};

export function InflightCancel({
  inflight,
  connectState,
  readiness,
  className,
  onCancel,
}: InflightCancelProps) {
  const context: InflightCancelContext | undefined =
    connectState !== undefined || readiness !== undefined ? { connectState, readiness } : undefined;
  const model = inflightCancel(inflight, context);
  if (!model.visible) return null;
  return (
    <button
      type="button"
      className={className}
      data-chrome="inflight-cancel"
      disabled={model.disabled}
      onClick={() => {
        if (model.disabled) return;
        if (typeof onCancel === 'function') onCancel();
      }}
    >
      Cancel
    </button>
  );
}
