export type TransportConnectState =
  | 'disconnected'
  | 'initialized'
  | 'connecting'
  | 'connected'
  | 'ready'
  | 'error';

export type ConnectAction = 'connect' | 'disconnect';

export type ConnectControlModel = {
  state: TransportConnectState;
  disabled: boolean;
  loading: boolean;
  action: ConnectAction;
};

const VALID_STATES: ReadonlySet<TransportConnectState> = new Set([
  'disconnected',
  'initialized',
  'connecting',
  'connected',
  'ready',
  'error',
]);

const ENABLED: ReadonlySet<TransportConnectState> = new Set([
  'disconnected',
  'initialized',
  'ready',
]);

export function connectControl(state: TransportConnectState): ConnectControlModel {
  const safeState: TransportConnectState = VALID_STATES.has(state) ? state : 'error';
  const enabled = ENABLED.has(safeState);
  const action: ConnectAction = safeState === 'ready' || safeState === 'connected' ? 'disconnect' : 'connect';
  return {
    state: safeState,
    disabled: !enabled,
    loading: !enabled,
    action,
  };
}
