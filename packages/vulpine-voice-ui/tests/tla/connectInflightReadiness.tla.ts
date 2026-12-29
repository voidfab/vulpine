type ConnectState =
  | 'disconnected'
  | 'initialized'
  | 'connecting'
  | 'connected'
  | 'ready'
  | 'error';
type ConnectAction = 'connect' | 'disconnect';
type ReadinessLevel = 'up' | 'down' | 'warn';
type CoreWorker = 'llm' | 'tts' | 'asr';

let connectState: ConnectState = 'disconnected';
let inflight = false;
let cancelRequested = false;
let llmLevel: ReadinessLevel = 'down';
let ttsLevel: ReadinessLevel = 'down';
let asrLevel: ReadinessLevel = 'down';

function derivedConnectEnabled(): boolean {
  return connectState === 'disconnected' || connectState === 'initialized' || connectState === 'ready';
}

function derivedConnectDisabled(): boolean {
  return !derivedConnectEnabled();
}

function derivedConnectLoading(): boolean {
  return !derivedConnectEnabled();
}

function derivedConnectAction(): ConnectAction {
  return connectState === 'ready' || connectState === 'connected' ? 'disconnect' : 'connect';
}

function derivedCancelVisible(): boolean {
  return inflight && connectState === 'ready' && llmLevel !== 'down';
}

function derivedCancelDisabled(): boolean {
  return !derivedCancelVisible();
}

function resetWorkersAndInflight(): void {
  inflight = false;
  cancelRequested = false;
  llmLevel = 'down';
  ttsLevel = 'down';
  asrLevel = 'down';
}

export function onInitialize(): void {
  if (connectState !== 'disconnected') return;
  connectState = 'initialized';
}

export function onClickConnect(): void {
  if (derivedConnectDisabled() || derivedConnectAction() !== 'connect') return;
  connectState = 'connecting';
  resetWorkersAndInflight();
}

export function onSocketOpen(): void {
  if (connectState !== 'connecting') return;
  connectState = 'connected';
}

export function onHandshakeReady(): void {
  if (connectState !== 'connected') return;
  connectState = 'ready';
  llmLevel = 'up';
  ttsLevel = 'up';
  asrLevel = 'up';
}

export function onClickDisconnect(): void {
  if (derivedConnectDisabled() || derivedConnectAction() !== 'disconnect') return;
  connectState = 'disconnected';
  resetWorkersAndInflight();
}

export function onTransportDrop(): void {
  if (connectState === 'disconnected') return;
  connectState = 'disconnected';
  resetWorkersAndInflight();
}

export function onTransportError(): void {
  if (connectState !== 'connecting' && connectState !== 'connected' && connectState !== 'ready') return;
  connectState = 'error';
  resetWorkersAndInflight();
}

export function onRecoverFromError(reinitialize: boolean): void {
  if (connectState !== 'error') return;
  connectState = reinitialize ? 'initialized' : 'disconnected';
  resetWorkersAndInflight();
}

export function onWorkerReadiness(worker: CoreWorker, level: ReadinessLevel): void {
  if (connectState !== 'connected' && connectState !== 'ready') return;
  if (worker === 'llm') {
    llmLevel = level;
    if (level === 'down') {
      inflight = false;
      cancelRequested = false;
    }
    return;
  }
  if (worker === 'tts') {
    ttsLevel = level;
    return;
  }
  asrLevel = level;
}

export function onStartInflight(): void {
  if (connectState !== 'ready' || llmLevel === 'down' || inflight) return;
  inflight = true;
  cancelRequested = false;
}

export function onRequestCancel(): void {
  if (!derivedCancelVisible() || derivedCancelDisabled()) return;
  cancelRequested = true;
}

export function onInflightSettle(): void {
  if (!inflight) return;
  inflight = false;
  cancelRequested = false;
}

export function connectDisabledMatchesLoading(): boolean {
  return derivedConnectDisabled() === derivedConnectLoading();
}

export function settledStatesNeverStuckLoading(): boolean {
  const settled = connectState === 'disconnected' || connectState === 'initialized' || connectState === 'ready';
  if (settled) {
    return !derivedConnectDisabled() && !derivedConnectLoading();
  }
  return derivedConnectDisabled() && derivedConnectLoading();
}

export function connectActionMatchesState(): boolean {
  const isDisconnect = derivedConnectAction() === 'disconnect';
  return isDisconnect === (connectState === 'ready' || connectState === 'connected');
}

export function noDanglingInflightCancelWhenNotReady(): boolean {
  if (connectState === 'ready') return true;
  return !inflight && !cancelRequested && !derivedCancelVisible() && derivedCancelDisabled();
}

export function noDanglingInflightCancelWhenLlmDown(): boolean {
  if (llmLevel !== 'down') return true;
  return !inflight && !cancelRequested && !derivedCancelVisible() && derivedCancelDisabled();
}

export function cancelVisibleAndDisabledMutuallyExclusive(): boolean {
  if (derivedCancelVisible() === derivedCancelDisabled()) return false;
  if (cancelRequested && (!inflight || !derivedCancelVisible())) return false;
  return true;
}

export function workersDownWhenDisconnectedOrError(): boolean {
  if (connectState === 'connected' || connectState === 'ready') return true;
  return llmLevel === 'down' && ttsLevel === 'down' && asrLevel === 'down';
}

export function degradedWarnKeepsReadyInteractive(): boolean {
  if (connectState !== 'ready') return true;
  if (derivedConnectDisabled() || derivedConnectAction() !== 'disconnect') return false;
  if (inflight && llmLevel !== 'down') {
    return derivedCancelVisible() && !derivedCancelDisabled();
  }
  return true;
}
