
type Gen = 0 | 1 | 2;
type Expiry = 0 | 1 | 2 | 3;
type Tick = 0 | 1 | 2;
type Epoch = 0 | 1 | 2;

let paired = true;
let storedExpiry: Expiry = 1;
let nowTick: Tick = 0;
let phase: 'idle' | 'checking' | 'renewed' | 'up_to_date' | 'failed' | 'expired' = 'idle';
let hasLastError = false;
let generation: Gen = 0;
let inFlightGen: -1 | Gen = -1;
let inFlightReadExpiry: Expiry = 0;
let applyGen: -1 | Gen = -1;
let applyReadExpiry: Expiry = 0;
let inCooldown = false;
let downgraded = false;

let connected = true;
let replyStreamRequested = false;
let replyStreamPending = false;
let replyEpoch: Epoch = 0;
let replyFenceEpoch: Epoch = 0;
let staleReplyPlayed = false;
let nonReplyDecoded = false;

const bumpGen = (g: Gen): Gen => (g === 0 ? 1 : 2);
const nextTick = (t: Tick): Tick => (t === 0 ? 1 : 2);
const nextEpoch = (e: Epoch): Epoch => (e === 0 ? 1 : 2);

export const tickClock = () => {
  if (nowTick >= 2) return;
  nowTick = nextTick(nowTick);
};

export const assessPins = () => {
  if (!paired) return;
  if (storedExpiry <= nowTick) {
    phase = 'expired';
    hasLastError = true;
  }
};

export const startCheckAndRenew = (force: boolean) => {
  if (inFlightGen !== -1 || generation >= 2) return;
  if (!paired) {
    phase = 'idle';
    hasLastError = false;
    return;
  }
  if (storedExpiry <= nowTick) {
    phase = 'expired';
    hasLastError = true;
    return;
  }
  const needsRenewal = storedExpiry <= nowTick + 1;
  if (!force && !needsRenewal) {
    phase = 'up_to_date';
    hasLastError = false;
    return;
  }
  if (!force && phase === 'failed' && inCooldown) return;
  generation = bumpGen(generation);
  phase = 'checking';
  inFlightGen = generation;
  inFlightReadExpiry = storedExpiry;
  inCooldown = true;
};

export const cooldownElapsed = () => {
  if (!inCooldown) return;
  inCooldown = false;
};

const commitIncomingPins = (readExp: Expiry, incoming: 2 | 3) => {
  if (incoming <= nowTick) {
    phase = 'expired';
    hasLastError = true;
    return;
  }
  if (incoming < readExp) {
    phase = 'failed';
    hasLastError = true;
    return;
  }
  if (incoming === readExp) {
    phase = 'up_to_date';
    hasLastError = false;
    return;
  }
  if (incoming < storedExpiry) {
    downgraded = true;
  }
  storedExpiry = incoming;
  phase = 'renewed';
  hasLastError = false;
};

export const finishCheckAndRenew = (
  outcome: 'renew_v2' | 'renew_v3' | 'unchanged' | 'expired' | 'fail',
) => {
  if (inFlightGen === -1) return;
  const activeGen = inFlightGen;
  const readExp = inFlightReadExpiry;
  inFlightGen = -1;
  if (activeGen !== generation) return;
  if (outcome === 'fail') {
    phase = 'failed';
    hasLastError = true;
    return;
  }
  if (outcome === 'expired') {
    phase = 'expired';
    hasLastError = true;
    return;
  }
  if (outcome === 'unchanged') {
    phase = 'up_to_date';
    hasLastError = false;
    return;
  }
  commitIncomingPins(readExp, outcome === 'renew_v2' ? 2 : 3);
};

export const startApplyPinsFile = () => {
  if (applyGen !== -1 || !paired || generation >= 2) return;
  generation = bumpGen(generation);
  inFlightGen = -1;
  applyGen = generation;
  applyReadExpiry = storedExpiry;
};

export const finishApplyPinsFile = (incoming: 2 | 3) => {
  if (applyGen === -1) return;
  const activeGen = applyGen;
  const readExp = applyReadExpiry;
  applyGen = -1;
  if (activeGen !== generation) return;
  commitIncomingPins(readExp, incoming);
};

export const resetCoordinator = () => {
  if (generation >= 2) return;
  generation = bumpGen(generation);
  inFlightGen = -1;
  applyGen = -1;
  phase = 'idle';
  hasLastError = false;
  inCooldown = false;
};

export const togglePaired = (next: boolean) => {
  if (paired === next) return;
  paired = next;
  if (next && storedExpiry === 0) storedExpiry = 1;
};

export const requestStreamFallback = () => {
  if (!connected || replyStreamRequested || replyStreamPending) return;
  replyStreamRequested = true;
  replyStreamPending = true;
};

export const settleStreamFallback = (ok: boolean) => {
  if (!replyStreamPending) return;
  replyStreamPending = false;
  if (!ok) {
    replyStreamRequested = false;
  }
};

export const controlAdvanceEpoch = () => {
  if (!connected || replyEpoch >= 2) return;
  replyEpoch = nextEpoch(replyEpoch);
  if (replyEpoch > replyFenceEpoch) {
    replyFenceEpoch = replyEpoch;
  }
};

export const receiveMedia = (kind: 'reply' | 'mic', epoch: Epoch) => {
  if (!connected) return;
  if (kind !== 'reply') return;
  if (epoch < replyFenceEpoch) return;
  if (epoch < replyEpoch) {
    staleReplyPlayed = true;
  }
  replyFenceEpoch = epoch;
  replyEpoch = epoch;
};

export const disconnectTransport = () => {
  if (!connected) return;
  connected = false;
  replyStreamPending = false;
  replyStreamRequested = false;
};

export const reconnectTransport = () => {
  if (connected) return;
  connected = true;
  replyStreamRequested = false;
  replyStreamPending = false;
  replyEpoch = 0;
  replyFenceEpoch = 0;
};

export const noPinDowngrade = () => !downgraded;
export const noStaleReplyEpoch = () => !staleReplyPlayed && replyEpoch >= replyFenceEpoch;
export const noNonReplyDecoded = () => !nonReplyDecoded;
export const noStreamFallbackWedge = () =>
  (!replyStreamPending || replyStreamRequested) && (connected || (!replyStreamPending && !replyStreamRequested));
export const idleHasNoError = () => phase !== 'idle' || !hasLastError;
export const expiredHasError = () => phase !== 'expired' || hasLastError;
export const singleActiveMutator = () => !(inFlightGen === generation && applyGen === generation);
