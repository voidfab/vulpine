type QuitMode = 'default' | 'last-window-closed' | 'explicit';
type WindowState = 'open' | 'hidden' | 'closed' | 'quit';
type ConfirmState = 'none' | 'streaming' | 'executable' | 'settled' | 'expired' | 'aborted';
type DevicePermission = 'notAsked' | 'denied' | 'granted';
type DeviceHealth = 'absent' | 'ok' | 'stale' | 'unavailable';
type DevicePhase = 'uninitialized' | 'probing' | 'denied' | 'unavailable' | 'stale' | 'off' | 'on';

let quitMode: QuitMode = 'default';
let windowState: WindowState = 'open';
let connected = true;

let busySession = false;
let busyConfirm = false;

let confirmState: ConfirmState = 'none';
let liveConfirmCount = 0;

let permission: DevicePermission = 'notAsked';
let probing = false;
let deviceHealth: DeviceHealth = 'absent';
let deviceActive = false;

function isConfirmLive(): boolean {
  return confirmState === 'streaming' || confirmState === 'executable';
}

function expireLiveConfirm(): void {
  if (isConfirmLive()) {
    confirmState = 'expired';
    liveConfirmCount = 0;
  }
  busyConfirm = false;
}

function computeDevicePhase(): DevicePhase {
  const identityStale = deviceHealth === 'stale';
  const denied = permission === 'denied';
  const unavailable = deviceHealth === 'unavailable' || (permission === 'granted' && deviceHealth === 'absent');
  if (probing) return 'probing';
  if (denied) return 'denied';
  if (identityStale) return 'stale';
  if (unavailable) return 'unavailable';
  if (permission !== 'granted') return 'uninitialized';
  return deviceActive ? 'on' : 'off';
}

function quitApp(): void {
  windowState = 'quit';
  connected = false;
  expireLiveConfirm();
  busySession = false;
  deviceActive = false;
}

export function onSetQuitMode(mode: QuitMode): void {
  if (windowState === 'quit') return;
  quitMode = mode;
  if (mode === 'last-window-closed' && windowState === 'closed') {
    quitApp();
  }
}

export function onSetHidden(hidden: boolean): void {
  if (windowState === 'open' && hidden) {
    windowState = 'hidden';
    return;
  }
  if (windowState === 'hidden' && !hidden) {
    windowState = 'open';
  }
}

export function onCloseWindow(): void {
  if (windowState === 'quit' || windowState === 'closed') return;
  if (quitMode === 'last-window-closed') {
    quitApp();
    return;
  }
  windowState = 'closed';
  deviceActive = false;
}

export function onReopenWindow(): void {
  if (windowState !== 'closed') return;
  windowState = 'open';
}

export function onExplicitQuit(): void {
  if (windowState === 'quit') return;
  quitApp();
}

export function onHoldSession(): void {
  if (windowState === 'quit' || !connected) return;
  busySession = true;
}

export function onReleaseSession(): void {
  busySession = false;
}

export function onOpenConfirm(streaming: boolean): void {
  if (windowState === 'quit' || !connected) return;
  if (isConfirmLive()) return;
  confirmState = streaming ? 'streaming' : 'executable';
  liveConfirmCount = 1;
  busyConfirm = true;
}

export function onConfirmReady(): void {
  if (confirmState !== 'streaming') return;
  confirmState = 'executable';
}

export function onConfirmDecide(): void {
  if (confirmState !== 'executable') return;
  confirmState = 'settled';
  liveConfirmCount = 0;
  busyConfirm = false;
}

export function onConfirmAbort(): void {
  if (!isConfirmLive()) return;
  confirmState = 'aborted';
  liveConfirmCount = 0;
  busyConfirm = false;
}

export function onDisconnectOrTimeout(): void {
  if (windowState === 'quit') return;
  connected = false;
  expireLiveConfirm();
  busySession = false;
  if (deviceActive) {
    deviceActive = false;
    deviceHealth = 'stale';
  }
}

export function onReconnect(): void {
  if (windowState === 'quit' || connected) return;
  connected = true;
}

export function onProbeStart(): void {
  if (windowState === 'quit') return;
  probing = true;
  deviceActive = false;
}

export function onProbeResult(perm: DevicePermission, health: DeviceHealth): void {
  if (!probing) return;
  probing = false;
  permission = perm;
  deviceHealth = health;
  deviceActive = false;
}

export function onToggleDevice(active: boolean): void {
  if (windowState === 'quit' || windowState === 'closed' || !connected) return;
  const phase = computeDevicePhase();
  if (phase !== 'off' && phase !== 'on') return;
  deviceActive = active;
}

export function onDeviceUnplug(): void {
  if (deviceHealth === 'ok') {
    deviceHealth = 'stale';
  }
  deviceActive = false;
}

export function onRetireDevice(): void {
  if (deviceHealth === 'stale') {
    deviceHealth = 'absent';
  }
  deviceActive = false;
}

export function noStuckBusyConfirmLatch(): boolean {
  return busyConfirm === isConfirmLive();
}

export function noBusyHoldWhenDisconnectedOrQuit(): boolean {
  return (windowState !== 'quit' && connected) || (!busyConfirm && !busySession);
}

export function noOrphanedConfirmationAttempt(): boolean {
  if (liveConfirmCount !== (isConfirmLive() ? 1 : 0)) return false;
  if (windowState === 'quit' || !connected) return liveConfirmCount === 0;
  return true;
}

export function settledConfirmationNeverLive(): boolean {
  if (confirmState === 'settled' || confirmState === 'expired' || confirmState === 'aborted' || confirmState === 'none') {
    return liveConfirmCount === 0 && !busyConfirm;
  }
  return liveConfirmCount === 1 && busyConfirm;
}

export function deviceInteractiveAndLoaderMutuallyExclusive(): boolean {
  const phase = computeDevicePhase();
  const interactive = phase === 'off' || phase === 'on';
  const loader = phase === 'uninitialized' || phase === 'probing';
  return !(interactive && loader);
}

export function deviceOnRequiresHealthyLiveSession(): boolean {
  if (computeDevicePhase() !== 'on') return true;
  return (
    permission === 'granted' &&
    deviceHealth === 'ok' &&
    !probing &&
    connected &&
    (windowState === 'open' || windowState === 'hidden')
  );
}

export function staleOrHiddenRequiresRetire(): boolean {
  const phase = computeDevicePhase();
  const hidden = windowState === 'hidden' || windowState === 'closed' || windowState === 'quit';
  const retire = hidden || deviceHealth === 'stale';
  if (phase === 'stale') {
    return retire && !deviceActive;
  }
  return (!hidden && deviceHealth !== 'stale') || retire;
}

export function quitModeLastWindowClosesApp(): boolean {
  if (quitMode === 'last-window-closed' && windowState === 'closed') return false;
  return windowState !== 'quit' || (!connected && !deviceActive && liveConfirmCount === 0);
}
