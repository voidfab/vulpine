import type { ReactNode } from 'react';

import { connectControl, type TransportConnectState } from './connect';

export type ConnectControlProps = {
  state: TransportConnectState;
  onConnect: () => void;
  onDisconnect: () => void;
  className?: string;
  children?: ReactNode;
};

export function ConnectControl({
  state,
  onConnect,
  onDisconnect,
  className,
  children,
}: ConnectControlProps) {
  const model = connectControl(state);
  return (
    <button
      type="button"
      className={className}
      data-state={model.state}
      data-action={model.action}
      data-loading={model.loading ? 'true' : 'false'}
      disabled={model.disabled}
      aria-busy={model.loading}
      onClick={() => {
        if (model.disabled) return;
        if (model.action === 'disconnect') {
          if (typeof onDisconnect === 'function') onDisconnect();
        } else if (typeof onConnect === 'function') {
          onConnect();
        }
      }}
    >
      {children ?? model.action}
    </button>
  );
}
