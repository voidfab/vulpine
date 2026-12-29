
type Slot = 0 | 1 | 2;
type SlotState = 'free' | 'prepare' | 'gum' | 'capturing';
type StartMode = 'auto' | 'ptt' | 'retry';
type Gen = 0 | 1 | 2 | 3;

let mounted = true;
let mountGen: 1 | 2 = 1;
let connected = true;
let autoMic = true;
let listening = false;
let pttActive = false;
let captureGen: Gen = 0;

let inFlight = false;
let pendingSuccessor = false;
let cancelEpoch: Gen = 0;

let microtaskPending = false;
let microtaskEpoch: Gen = 0;
let resumeTimerPending = false;
let resumeTimerEpoch: Gen = 0;

let s1: SlotState = 'free';
let s2: SlotState = 'free';
let s1Gen: Gen = 0;
let s2Gen: Gen = 0;
let s1Mode: StartMode = 'auto';
let s2Mode: StartMode = 'auto';
let nextSlot: 1 | 2 = 1;

let overlappingStreamObserved = false;
let wedgedSuccessorObserved = false;
let staleStartSurvivedObserved = false;
let postUnmountStartObserved = false;

const getSlot = (slot: 1 | 2): SlotState => (slot === 1 ? s1 : s2);

const setSlot = (slot: 1 | 2, state: SlotState) => {
  if (slot === 1) s1 = state;
  else s2 = state;
};

const getSlotGen = (slot: 1 | 2): Gen => (slot === 1 ? s1Gen : s2Gen);

const setSlotGen = (slot: 1 | 2, gen: Gen) => {
  if (slot === 1) s1Gen = gen;
  else s2Gen = gen;
};

const getSlotMode = (slot: 1 | 2): StartMode => (slot === 1 ? s1Mode : s2Mode);

const setSlotMode = (slot: 1 | 2, mode: StartMode) => {
  if (slot === 1) s1Mode = mode;
  else s2Mode = mode;
};

const allocateSlot = (): Slot => {
  const first: 1 | 2 = nextSlot;
  const second: 1 | 2 = first === 1 ? 2 : 1;
  if (getSlot(first) === 'free') {
    nextSlot = second;
    return first;
  }
  if (getSlot(second) === 'free') {
    nextSlot = first;
    return second;
  }
  return 0;
};

const nextGen = (g: Gen): Gen => (g === 0 ? 1 : g === 1 ? 2 : 3);

const bumpCaptureGen = (): boolean => {
  if (captureGen >= 3) return false;
  captureGen = nextGen(captureGen);
  return true;
};

const bumpCancelEpoch = (): boolean => {
  if (cancelEpoch >= 3) return false;
  cancelEpoch = nextGen(cancelEpoch);
  return true;
};

const stopCapturingSlots = () => {
  if (s1 === 'capturing') {
    s1 = 'free';
    s1Gen = 0;
  }
  if (s2 === 'capturing') {
    s2 = 'free';
    s2Gen = 0;
  }
};

const beginStart = (mode: StartMode, needsPrepare: boolean) => {
  if (!mounted) {
    postUnmountStartObserved = true;
    return;
  }
  if (mode === 'ptt' ? pttActive : listening) return;
  if (mode === 'ptt' && listening && (s1 === 'capturing' || s2 === 'capturing')) {
    if (inFlight) return;
    pttActive = true;
    return;
  }
  if (inFlight) return;
  const slot = allocateSlot();
  if (slot === 0) return;
  inFlight = true;
  setSlot(slot, needsPrepare ? 'prepare' : 'gum');
  setSlotGen(slot, captureGen);
  setSlotMode(slot, mode);
};

const runAutoStart = (delayed: boolean) => {
  if (!autoMic || listening) return;
  if (inFlight) {
    pendingSuccessor = true;
    return;
  }
  if (delayed) {
    resumeTimerPending = true;
    resumeTimerEpoch = cancelEpoch;
    return;
  }
  beginStart('auto', true);
};

export const requestAutoStart = (delayed: boolean) => {
  if (!mounted || !connected) return;
  runAutoStart(delayed);
};

export const startPtt = () => {
  if (!mounted || !connected) return;
  beginStart('ptt', false);
};

export const startRetry = () => {
  if (!mounted || listening || inFlight) return;
  if (connected && autoMic) {
    beginStart('auto', false);
    return;
  }
  beginStart('retry', false);
};

export const finishPrepare = (slot: 1 | 2, ok: boolean) => {
  if (getSlot(slot) !== 'prepare') return;
  const startGen = getSlotGen(slot);
  if (!ok || startGen !== captureGen) {
    setSlot(slot, 'free');
    setSlotGen(slot, 0);
    inFlight = false;
    const hadSuccessor = pendingSuccessor;
    pendingSuccessor = false;
    if (hadSuccessor) {
      microtaskPending = true;
      microtaskEpoch = cancelEpoch;
    }
    return;
  }
  setSlot(slot, 'gum');
};

export const settleGetUserMedia = (slot: 1 | 2, outcome: 'started' | 'false_start' | 'failed' | 'cancelled_drain') => {
  if (getSlot(slot) !== 'gum') return;
  const startGen = getSlotGen(slot);
  const mode = getSlotMode(slot);
  inFlight = false;
  const hadSuccessor = pendingSuccessor;
  pendingSuccessor = false;

  if (startGen !== captureGen || outcome === 'false_start' || outcome === 'failed') {
    setSlot(slot, 'free');
    setSlotGen(slot, 0);
  } else if (outcome === 'cancelled_drain' && mode !== 'retry') {
    setSlot(slot, 'free');
    setSlotGen(slot, 0);
    if (bumpCaptureGen()) {
      stopCapturingSlots();
      resumeTimerPending = true;
      resumeTimerEpoch = cancelEpoch;
    }
  } else if (mode === 'retry') {
    setSlot(slot, 'free');
    setSlotGen(slot, 0);
    bumpCaptureGen();
  } else {
    const other: 1 | 2 = slot === 1 ? 2 : 1;
    if (getSlot(other) === 'capturing') {
      overlappingStreamObserved = true;
    }
    if (!mounted) {
      postUnmountStartObserved = true;
    }
    setSlot(slot, 'capturing');
    listening = true;
    pttActive = mode === 'ptt';
  }

  if (hadSuccessor) {
    microtaskPending = true;
    microtaskEpoch = cancelEpoch;
  }
};

export const runQueuedMicrotask = () => {
  if (!microtaskPending) return;
  const epoch = microtaskEpoch;
  microtaskPending = false;
  microtaskEpoch = 0;
  if (epoch !== cancelEpoch) return;
  if (!mounted || !connected) {
    staleStartSurvivedObserved = true;
    return;
  }
  runAutoStart(false);
};

export const fireResumeTimer = () => {
  if (!resumeTimerPending) return;
  const epoch = resumeTimerEpoch;
  resumeTimerPending = false;
  resumeTimerEpoch = 0;
  if (epoch !== cancelEpoch) return;
  if (!mounted || !connected) {
    staleStartSurvivedObserved = true;
    return;
  }
  runAutoStart(false);
};

export const stopTalking = () => {
  if (!mounted) return;
  if (!pttActive && !listening && !inFlight) return;
  if (captureGen >= 3 || cancelEpoch >= 3) return;
  bumpCaptureGen();
  bumpCancelEpoch();
  pendingSuccessor = false;
  resumeTimerPending = false;
  resumeTimerEpoch = 0;
  pttActive = false;
  listening = false;
  stopCapturingSlots();
};

export const interrupt = () => {
  if (!mounted) return;
  if (captureGen >= 3 || cancelEpoch >= 3) return;
  bumpCaptureGen();
  bumpCancelEpoch();
  pendingSuccessor = false;
  resumeTimerPending = false;
  resumeTimerEpoch = 0;
  listening = false;
  pttActive = false;
  stopCapturingSlots();
};

export const toggleAutoMic = () => {
  if (!mounted) return;
  if (!autoMic) {
    autoMic = true;
    if (connected) runAutoStart(false);
    return;
  }
  if (captureGen >= 3 || cancelEpoch >= 3) return;
  autoMic = false;
  bumpCaptureGen();
  bumpCancelEpoch();
  pendingSuccessor = false;
  resumeTimerPending = false;
  resumeTimerEpoch = 0;
  listening = false;
  pttActive = false;
  stopCapturingSlots();
};

export const chooseMic = () => {
  if (!mounted || !connected) return;
  if (!bumpCaptureGen()) return;
  const wasListening = listening || inFlight;
  stopCapturingSlots();
  if (wasListening) {
    listening = false;
    pttActive = false;
    runAutoStart(false);
  }
};

export const disconnect = () => {
  if (!mounted || !connected) return;
  if (captureGen >= 3 || cancelEpoch >= 3) return;
  bumpCaptureGen();
  bumpCancelEpoch();
  connected = false;
  pendingSuccessor = false;
  listening = false;
  pttActive = false;
  stopCapturingSlots();
};

export const reconnectReady = () => {
  if (!mounted || connected) return;
  connected = true;
  runAutoStart(false);
};

export const unmount = () => {
  if (!mounted) return;
  if (captureGen >= 3 || cancelEpoch >= 3) return;
  mounted = false;
  pendingSuccessor = false;
  resumeTimerPending = false;
  resumeTimerEpoch = 0;
  bumpCancelEpoch();
  bumpCaptureGen();
  listening = false;
  pttActive = false;
  stopCapturingSlots();
};

export const remount = () => {
  if (mounted || mountGen >= 2) return;
  mountGen = 2;
  mounted = true;
  connected = true;
};

export const noOverlappingMediaStreamLeak = () =>
  !overlappingStreamObserved &&
  !(s1 === 'capturing' && s2 === 'capturing') &&
  (mounted || (s1 !== 'capturing' && s2 !== 'capturing')) &&
  (s1 !== 'capturing' || s1Gen === captureGen) &&
  (s2 !== 'capturing' || s2Gen === captureGen);

export const noWedgedSuccessorQueue = () =>
  !wedgedSuccessorObserved &&
  (inFlight || !pendingSuccessor) &&
  inFlight === (s1 === 'prepare' || s1 === 'gum' || s2 === 'prepare' || s2 === 'gum');

export const noStaleStartSurvivesCancel = () =>
  !staleStartSurvivedObserved && !postUnmountStartObserved;

export const listeningMatchesCapture = () =>
  (!listening && !pttActive) || (mounted && (s1 === 'capturing' || s2 === 'capturing'));

export const singleInFlightStart = () =>
  !((s1 === 'prepare' || s1 === 'gum') && (s2 === 'prepare' || s2 === 'gum'));
