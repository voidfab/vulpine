
type Slot = 0 | 1 | 2;
type SlotState = 'free' | 'pending' | 'recording' | 'stopping';
type Gen = 0 | 1 | 2;

let mounted = true;
let mountGen: Gen = 1;
let starting = false;
let startingGen: Gen = 0;

let s1: SlotState = 'free';
let s2: SlotState = 'free';
let s1Gen: Gen = 0;
let s2Gen: Gen = 0;
let nextSlot: 1 | 2 = 1;

let activeSlot: Slot = 0;
let stoppingActive = false;
let recording = false;

let decoding = false;
let decodingGen: Gen = 0;
let loading = false;
let loadGen: Gen = 0;
let loaderState: 'idle' | 'loading' | 'ready' | 'failed' = 'idle';

let doubleRecorderObserved = false;
let doubleStopObserved = false;
let staleSendObserved = false;
let postDisposeMutationObserved = false;
let wedgedStartObserved = false;
let staleLoadClobberObserved = false;

const slotStatus = (slot: 1 | 2): SlotState => (slot === 2 ? s2 : s1);

const markSlot = (slot: 1 | 2, state: SlotState, gen?: Gen) => {
  if (slot === 2) {
    s2 = state;
    if (gen !== undefined) s2Gen = gen;
  } else {
    s1 = state;
    if (gen !== undefined) s1Gen = gen;
  }
};

const slotGen = (slot: 1 | 2): Gen => (slot === 2 ? s2Gen : s1Gen);

const claimFreeRecorderSlot = (): Slot => {
  if (nextSlot === 1 && s1 === 'free') {
    nextSlot = 2;
    return 1;
  }
  if (s2 === 'free') {
    nextSlot = 1;
    return 2;
  }
  if (s1 === 'free') {
    nextSlot = 2;
    return 1;
  }
  return 0;
};

export const clickDictate = (micAvailable: boolean) => {
  if (!mounted) return;
  if (activeSlot !== 0) {
    if (stoppingActive) return;
    if (slotStatus(activeSlot) !== 'recording') {
      doubleStopObserved = true;
      return;
    }
    stoppingActive = true;
    markSlot(activeSlot, 'stopping');
    return;
  }
  if (starting) return;
  if (!micAvailable) return;
  const slot = claimFreeRecorderSlot();
  if (slot === 0) return;
  starting = true;
  startingGen = mountGen;
  markSlot(slot, 'pending', mountGen);
};

export const enableLoader = () => {
  if (!mounted || loading) return;
  loading = true;
  loadGen = mountGen;
  loaderState = 'loading';
};

export const settleLoader = (ok: boolean) => {
  if (!loading) return;
  const gen = loadGen;
  loading = false;
  loadGen = 0;
  if (!mounted || gen !== mountGen) {
    if (loaderState === 'ready' && !ok) staleLoadClobberObserved = true;
    return;
  }
  loaderState = ok ? 'ready' : 'failed';
};

export const settleGetUserMedia = (slot: 1 | 2, outcome: 'ok' | 'start_throws' | 'start_sync_error' | 'refused') => {
  if (slotStatus(slot) !== 'pending') return;
  const gen = slotGen(slot);
  if (starting && startingGen === gen) {
    starting = false;
    startingGen = 0;
  }
  if (outcome === 'refused') {
    markSlot(slot, 'free', 0);
    return;
  }
  if (!mounted || gen !== mountGen) {
    markSlot(slot, 'free', 0);
    return;
  }
  if (outcome === 'start_throws' || outcome === 'start_sync_error') {
    markSlot(slot, 'free', 0);
    return;
  }
  if (activeSlot !== 0) {
    doubleRecorderObserved = true;
    markSlot(slot, 'free', 0);
    return;
  }
  activeSlot = slot;
  stoppingActive = false;
  markSlot(slot, 'recording');
  recording = true;
};

export const bargeInCancel = () => {
  if (!mounted || activeSlot === 0 || stoppingActive) return;
  if (slotStatus(activeSlot) !== 'recording') {
    doubleStopObserved = true;
    return;
  }
  stoppingActive = true;
  markSlot(activeSlot, 'stopping');
};

const settleActiveRecorder = (slot: 1 | 2): Gen | 0 => {
  const st = slotStatus(slot);
  if (st !== 'recording' && st !== 'stopping') return 0;
  const gen = slotGen(slot);
  markSlot(slot, 'free', 0);
  if (activeSlot === slot) {
    activeSlot = 0;
    stoppingActive = false;
  }
  if (!mounted || gen !== mountGen) return 0;
  if (activeSlot === 0) recording = false;
  return gen;
};

export const onRecorderStop = (slot: 1 | 2, hasEngine: boolean) => {
  const gen = settleActiveRecorder(slot);
  if (gen !== 0 && hasEngine) {
    decoding = true;
    decodingGen = gen;
  }
};

export const onRecorderError = (slot: 1 | 2) => {
  settleActiveRecorder(slot);
};

export const settleDecodeTranscribe = () => {
  if (!decoding) return;
  const gen = decodingGen;
  decoding = false;
  decodingGen = 0;
  if (!mounted || gen !== mountGen) return;
  if (!mounted) {
    postDisposeMutationObserved = true;
  }
  if (gen !== mountGen) {
    staleSendObserved = true;
  }
};

export const disposeUnmount = () => {
  if (!mounted) return;
  mounted = false;
  starting = false;
  startingGen = 0;
  loading = false;
  loadGen = 0;
  if (activeSlot !== 0) {
    markSlot(activeSlot, 'free', 0);
    activeSlot = 0;
    stoppingActive = false;
  }
  recording = false;
  if (starting) {
    wedgedStartObserved = true;
  }
};

export const remount = () => {
  if (mounted || mountGen >= 2) return;
  mountGen = 2;
  mounted = true;
};

export const noLeakedStreamOrRecorder = () =>
  ((s1 !== 'recording' && s1 !== 'stopping') || activeSlot === 1) &&
  ((s2 !== 'recording' && s2 !== 'stopping') || activeSlot === 2) &&
  (activeSlot !== 1 || s1 === 'recording' || s1 === 'stopping') &&
  (activeSlot !== 2 || s2 === 'recording' || s2 === 'stopping') &&
  (mounted || (s1 !== 'recording' && s1 !== 'stopping' && s2 !== 'recording' && s2 !== 'stopping' && activeSlot === 0));

export const noConcurrentRecorders = () =>
  !doubleRecorderObserved &&
  !((s1 === 'recording' || s1 === 'stopping') && (s2 === 'recording' || s2 === 'stopping'));

export const noDoubleStopOnInactive = () =>
  !doubleStopObserved &&
  (!stoppingActive || (activeSlot !== 0 && (activeSlot === 1 ? s1 === 'stopping' : s2 === 'stopping')));

export const noWedgedStartingFlag = () =>
  !wedgedStartObserved &&
  starting === ((s1 === 'pending' && s1Gen === mountGen && mounted) || (s2 === 'pending' && s2Gen === mountGen && mounted));

export const noStaleSendOrPostDisposeMutation = () =>
  !staleSendObserved && !postDisposeMutationObserved;

export const recordingMatchesActiveRecorder = () =>
  !recording || (mounted && activeSlot !== 0);

export const noStaleLoadClobber = () =>
  !staleLoadClobberObserved && (!loading || (mounted && loadGen === mountGen));
