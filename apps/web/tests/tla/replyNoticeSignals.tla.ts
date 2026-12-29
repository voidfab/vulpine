
type Gen = 0 | 1 | 2;
type Capability = 'supported' | 'blocked' | 'insecure';

let rnOn = false;
let rnState:
  | 'off'
  | 'waiting'
  | 'subscribing'
  | 'on'
  | 'gateway_off'
  | 'blocked'
  | 'insecure'
  | 'failed' = 'off';
let rnEndpoint: 0 | 1 | 2 = 0;
let rnHasKey = false;
let rnCapability: Capability = 'supported';
let rnObservedCap: Capability = 'supported';
let rnGen: Gen = 0;
let rnSubPendingGen: -1 | Gen = -1;
let rnRehydratePendingGen: -1 | Gen = -1;
let rnDisablePendingGen: -1 | Gen = -1;
let rnDisposed = false;
let rnSwListenerAttached = true;
let rnClickLeak = false;

let noticeKind: 'none' | 'radio' | 'alarm' = 'none';
let noticeId: 0 | 1 | 2 = 0;
let noticeHasAction = false;
let mood: 'steady' | 'tender' | 'alert' = 'steady';
let speaking = false;
let pendingResumeTurn: 0 | 1 | 2 = 0;

let pbPlayer: 0 | 1 | 2 = 1;
let pbSamplerPlayer: 0 | 1 | 2 = 0;
let pbOutputNonZero = false;
let pbStaleWrite = false;

const bumpGen = (g: Gen): Gen => (g === 0 ? 1 : 2);

export const changeCapability = (cap: Capability) => {
  if (rnCapability === cap) return;
  rnCapability = cap;
};

export const enableReplyNotice = () => {
  if (rnDisposed || (rnOn && rnState === 'on') || rnGen >= 2) return;
  rnGen = bumpGen(rnGen);
  rnObservedCap = rnCapability;
  if (rnObservedCap !== 'supported') {
    rnEndpoint = 0;
    rnState = rnObservedCap;
    return;
  }
  rnOn = true;
  rnState = 'waiting';
  if (rnHasKey) {
    rnEndpoint = 0;
    rnState = 'subscribing';
    rnSubPendingGen = rnGen;
  }
};

export const startDisableReplyNotice = () => {
  if (rnDisposed || (!rnOn && rnState === 'off') || rnDisablePendingGen !== -1 || rnGen >= 2) return;
  rnGen = bumpGen(rnGen);
  rnOn = false;
  rnEndpoint = 0;
  pendingResumeTurn = 0;
  rnState = 'off';
  rnDisablePendingGen = rnGen;
};

export const finishDisableReplyNotice = () => {
  if (rnDisablePendingGen === -1) return;
  rnDisablePendingGen = -1;
};

export const receiveWebPushKey = () => {
  if (rnDisposed) return;
  rnHasKey = true;
  if (!rnOn || rnGen >= 2) return;
  rnGen = bumpGen(rnGen);
  rnObservedCap = rnCapability;
  if (rnObservedCap !== 'supported') {
    rnEndpoint = 0;
    rnState = rnObservedCap;
    return;
  }
  rnEndpoint = 0;
  rnState = 'subscribing';
  rnSubPendingGen = rnGen;
};

export const finishSubscribe = (outcome: 'ep1' | 'ep2' | 'refused' | 'reg_fail') => {
  if (rnSubPendingGen === -1) return;
  const activeGen = rnSubPendingGen;
  rnSubPendingGen = -1;
  if (rnDisposed || activeGen !== rnGen || !rnOn) return;
  rnObservedCap = rnCapability;
  if (rnObservedCap !== 'supported') {
    rnEndpoint = 0;
    rnState = rnObservedCap;
    return;
  }
  if (outcome === 'refused') {
    rnEndpoint = 0;
    rnState = 'failed';
    return;
  }
  rnEndpoint = outcome === 'ep2' ? 2 : 1;
  rnState = outcome === 'reg_fail' ? 'failed' : 'on';
};

export const gatewayConnected = (regOk: boolean) => {
  if (rnDisposed || !rnOn) return;
  rnObservedCap = rnCapability;
  if (rnObservedCap !== 'supported') {
    if (rnGen < 2) rnGen = bumpGen(rnGen);
    rnSubPendingGen = -1;
    rnEndpoint = 0;
    rnState = rnObservedCap;
    return;
  }
  if (rnState === 'subscribing') return;
  if (rnState === 'gateway_off' || rnState === 'failed') {
    rnState = 'waiting';
  }
  if (rnEndpoint !== 0 && regOk) {
    rnState = 'on';
  }
};

export const sessionStarted = () => {
  if (rnDisposed) return;
  if (rnOn && rnState === 'waiting') {
    rnState = 'gateway_off';
  }
};

export const receiveChip = (kind: 'radio' | 'alarm' | 'mood', id: 1 | 2, hasAction: boolean) => {
  if (kind === 'mood') {
    mood = id === 1 ? 'tender' : 'alert';
    return;
  }
  if (noticeKind === 'alarm' && kind !== 'alarm') return;
  noticeKind = kind;
  noticeId = id;
  noticeHasAction = hasAction;
};

export const tapChip = (id: 1 | 2) => {
  if (noticeKind === 'none' || noticeId !== id || !noticeHasAction) return;
  noticeHasAction = false;
};

export const clearChip = (id: 1 | 2) => {
  if (noticeKind === 'none' || noticeId !== id) return;
  noticeKind = 'none';
  noticeId = 0;
  noticeHasAction = false;
};

export const reconnectStateSnapshot = (hasAlarm: boolean, hasRadio: boolean) => {
  if (hasAlarm) {
    noticeKind = 'alarm';
    noticeId = 2;
    noticeHasAction = false;
    return;
  }
  if (hasRadio) {
    noticeKind = 'radio';
    noticeId = 1;
    noticeHasAction = true;
    return;
  }
  noticeKind = 'none';
  noticeId = 0;
  noticeHasAction = false;
};

export const startRehydrate = () => {
  if (rnDisposed || rnRehydratePendingGen !== -1 || rnGen >= 2) return;
  rnGen = bumpGen(rnGen);
  rnObservedCap = rnCapability;
  if (!rnOn) {
    rnEndpoint = 0;
    rnState = 'off';
    return;
  }
  if (rnObservedCap !== 'supported') {
    rnEndpoint = 0;
    rnState = rnObservedCap;
    return;
  }
  rnRehydratePendingGen = rnGen;
};

export const finishRehydrate = (hasEp: boolean, regOk: boolean) => {
  if (rnRehydratePendingGen === -1) return;
  const activeGen = rnRehydratePendingGen;
  rnRehydratePendingGen = -1;
  if (rnDisposed || activeGen !== rnGen || !rnOn) return;
  rnObservedCap = rnCapability;
  if (rnObservedCap !== 'supported') {
    rnEndpoint = 0;
    rnState = rnObservedCap;
    return;
  }
  if (hasEp) {
    rnEndpoint = 1;
    rnState = regOk ? 'on' : rnState === 'gateway_off' ? 'gateway_off' : 'waiting';
  } else {
    rnEndpoint = 0;
    if (rnState !== 'gateway_off') rnState = 'waiting';
  }
};

export const swMessageClick = (staleListener: boolean) => {
  if (staleListener || rnDisposed || !rnSwListenerAttached) return;
  if (rnDisposed) rnClickLeak = true;
};

export const startSpeakingAndNotify = (turnId: 1 | 2) => {
  if (rnDisposed) return;
  speaking = true;
  if (pbPlayer !== 0) {
    pbSamplerPlayer = pbPlayer;
    pbOutputNonZero = true;
  } else {
    pbSamplerPlayer = 0;
    pbOutputNonZero = false;
  }
  if (rnOn && rnState === 'on' && rnEndpoint !== 0) {
    pendingResumeTurn = turnId;
  }
};

export const bargeIn = () => {
  if (!speaking && pendingResumeTurn === 0 && pbSamplerPlayer === 0 && !pbOutputNonZero) return;
  speaking = false;
  pendingResumeTurn = 0;
  pbSamplerPlayer = 0;
  pbOutputNonZero = false;
};

export const rebindSession = (hasNextPlayer: boolean) => {
  if (rnDisposed || rnGen >= 2) return;
  rnGen = bumpGen(rnGen);
  rnSubPendingGen = -1;
  rnRehydratePendingGen = -1;
  speaking = false;
  pbPlayer = hasNextPlayer ? (pbPlayer === 1 ? 2 : 1) : 0;
  pbSamplerPlayer = 0;
  pbOutputNonZero = false;
};

export const syncPlaybackSampler = (live: boolean, hasPlayer: boolean) => {
  if (rnDisposed) return;
  speaking = live;
  pbPlayer = hasPlayer ? (pbPlayer === 0 ? 1 : pbPlayer) : 0;
  if (!speaking || pbPlayer === 0) {
    pbSamplerPlayer = 0;
    pbOutputNonZero = false;
    return;
  }
  pbSamplerPlayer = pbPlayer;
  pbOutputNonZero = true;
};

export const tickPlaybackSampler = (tickPlayer: 1 | 2, staleTick: boolean) => {
  if (rnDisposed || staleTick || pbSamplerPlayer === 0 || tickPlayer !== pbSamplerPlayer || tickPlayer !== pbPlayer || !speaking) {
    return;
  }
  if (pbSamplerPlayer !== pbPlayer || !speaking || rnDisposed) {
    pbStaleWrite = true;
    return;
  }
  pbOutputNonZero = true;
};

export const disposeCoordinator = () => {
  if (rnDisposed || rnGen >= 2) return;
  rnDisposed = true;
  rnSwListenerAttached = false;
  rnGen = bumpGen(rnGen);
  rnSubPendingGen = -1;
  rnRehydratePendingGen = -1;
  speaking = false;
  pbSamplerPlayer = 0;
  pbOutputNonZero = false;
};

export const offNeverReportsActive = () =>
  rnOn || (rnState !== 'on' && rnState !== 'waiting' && rnState !== 'subscribing' && rnState !== 'gateway_off');

export const onRequiresEndpointAndObservedSupported = () =>
  rnState !== 'on' || (rnOn && rnEndpoint !== 0 && rnObservedCap === 'supported');

export const noActionWithoutNotice = () =>
  noticeKind !== 'none' || (!noticeHasAction && noticeId === 0);

export const noStalePendingResumeWhenOff = () =>
  rnOn || pendingResumeTurn === 0;

export const subscribingImpliesOnAndSupported = () =>
  rnState !== 'subscribing' || (rnOn && rnObservedCap === 'supported');

export const moodAlwaysValid = () =>
  mood === 'steady' || mood === 'tender' || mood === 'alert';

export const swListenerAbsentWhenDisposed = () =>
  !rnDisposed || !rnSwListenerAttached;

export const noStaleClickAfterDispose = () =>
  !rnClickLeak;

export const samplerMatchesLivePlayer = () =>
  pbSamplerPlayer === 0 || (!rnDisposed && speaking && pbPlayer !== 0 && pbSamplerPlayer === pbPlayer);

export const outputZeroWhenNotSpeakingOrNoPlayer = () =>
  (!pbOutputNonZero) || (!rnDisposed && speaking && pbPlayer !== 0);

export const noStaleSamplerWrite = () =>
  !pbStaleWrite;
