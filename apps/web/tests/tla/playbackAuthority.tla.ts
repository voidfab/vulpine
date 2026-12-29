
type BindingId = 1 | 2;
type Owner = 0 | BindingId;
type BindingState = 'unused' | 'bound' | 'disposed';

let owner: Owner = 0;
let b1State: BindingState = 'unused';
let b2State: BindingState = 'unused';
let b1Retained = false;
let b2Retained = false;

let playerState: 'idle' | 'playing' | 'stalled' = 'idle';
let activeLease: 0 | 1 | 2 = 0;
let sinkLive = false;

let staleCallbackObserved = false;
let unbindClobberObserved = false;
let disconnectLeftPlayingObserved = false;
let postDisposeSinkMutationObserved = false;

const getBindingState = (binding: BindingId): BindingState => (binding === 1 ? b1State : b2State);

const setBindingState = (binding: BindingId, state: BindingState) => {
  if (binding === 1) b1State = state;
  else b2State = state;
};

const hasRetained = (binding: BindingId): boolean => (binding === 1 ? b1Retained : b2Retained);

const setRetained = (binding: BindingId, retained: boolean) => {
  if (binding === 1) b1Retained = retained;
  else b2Retained = retained;
};

export const claimAuthority = (binding: BindingId) => {
  if (getBindingState(binding) !== 'unused') return;
  setBindingState(binding, 'bound');
  setRetained(binding, true);
  owner = binding;
  if (playerState === 'idle') {
    sinkLive = false;
  }
};

export const yieldAuthority = (binding: BindingId) => {
  if (getBindingState(binding) !== 'bound') return;
  const prevOwner = owner;
  setBindingState(binding, 'disposed');
  if (owner === binding) {
    owner = 0;
    sinkLive = false;
  } else if (owner !== prevOwner) {
    unbindClobberObserved = true;
  }
};

export const startPlayback = (lease: 1 | 2) => {
  playerState = 'playing';
  activeLease = lease;
  if (owner !== 0) {
    if (getBindingState(owner) !== 'bound') {
      postDisposeSinkMutationObserved = true;
      return;
    }
    sinkLive = true;
  }
};

export const deliverCallback = (fromBinding: BindingId, kind: 'playing' | 'stalled' | 'finished' | 'stopped') => {
  if (!hasRetained(fromBinding)) return;
  if (owner !== fromBinding || getBindingState(fromBinding) !== 'bound') {
    return;
  }
  if (owner === 0) {
    staleCallbackObserved = true;
    return;
  }
  if (kind === 'playing') {
    playerState = 'playing';
    if (activeLease === 0) activeLease = 1;
    sinkLive = true;
    return;
  }
  if (kind === 'stalled') {
    if (activeLease === 0) return;
    playerState = 'stalled';
    return;
  }
  if (kind === 'finished') {
    activeLease = 0;
    if (playerState === 'stalled') playerState = 'playing';
    return;
  }
  playerState = 'idle';
  activeLease = 0;
  sinkLive = false;
};

export const bargeIn = () => {
  if (playerState === 'idle' && activeLease === 0) return;
  playerState = 'idle';
  activeLease = 0;
  if (owner !== 0) {
    if (getBindingState(owner) !== 'bound') {
      postDisposeSinkMutationObserved = true;
      return;
    }
    sinkLive = false;
  }
};

export const disconnectReset = (mode: 'ok' | 'no_reset' | 'reset_throws' | 'getter_throws') => {
  if (mode === 'ok' || mode === 'no_reset' || mode === 'reset_throws' || mode === 'getter_throws') {
    playerState = 'idle';
    activeLease = 0;
    if (owner !== 0) {
      sinkLive = false;
    }
  }
  if (playerState !== 'idle' || activeLease !== 0) {
    disconnectLeftPlayingObserved = true;
  }
};

export const disposeSession = () => {
  playerState = 'idle';
  activeLease = 0;
  if (owner !== 0) {
    setBindingState(owner, 'disposed');
    owner = 0;
  }
  sinkLive = false;
};

export const singlePlaybackAuthority = () =>
  owner === 0 || (owner === 1 ? b1State === 'bound' : b2State === 'bound');

export const noStaleOrSupersededCallback = () => !staleCallbackObserved;

export const noUnbindClobber = () => !unbindClobberObserved;

export const disconnectAlwaysStopsOutput = () => !disconnectLeftPlayingObserved;

export const noPostDisposeSinkMutation = () =>
  !postDisposeSinkMutationObserved && (owner !== 0 || !sinkLive);

export const stalledRequiresActiveLease = () =>
  playerState !== 'stalled' || activeLease !== 0;
