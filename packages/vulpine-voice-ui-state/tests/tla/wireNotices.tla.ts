type SessionTag = 'none' | 'anon' | 's1' | 's2';
type IncomingSession = 'anon' | 's1' | 's2';
type ReadId = 'r1' | 'r2' | 'r3';
type IncomingReadId = ReadId | 'legacy';
type ReadingMode = 'inactive' | 'reading' | 'finished';
type ReadingState = 'none' | 'active' | 'finished_2' | 'finished_1';
type ProgressKind = 'none' | 'tool_progress' | 'recovery';
type EventTag =
  | 'other'
  | 'disconnected'
  | 'stt_error'
  | 'user_transcript'
  | 'tool_receipt'
  | 'stt_recovered_or_ready';

const MAX_OWN_READS = 2;
const HOLD_TICKS = 2;

let sttFaultSession: SessionTag = 'none';
let sttLoadingSession: SessionTag = 'none';
let doorTtl = 0;
let readEndedTtl = 0;
let readingState: ReadingState = 'none';
let ownReads: ReadId[] = [];
let progressKind: ProgressKind = 'none';
let lastEvent: EventTag = 'other';

function removeOwnRead(id: ReadId): void {
  const next: ReadId[] = [];
  for (const item of ownReads) {
    if (item !== id) next.push(item);
  }
  ownReads = next;
}

function hasOwnRead(id: ReadId): boolean {
  for (const item of ownReads) {
    if (item === id) return true;
  }
  return false;
}

function finishedReadingTtl(): number {
  if (readingState === 'finished_2') return 2;
  if (readingState === 'finished_1') return 1;
  return 0;
}

function nextExpiryDelta(): number {
  let earliest = -1;
  if (doorTtl > 0 && (earliest < 0 || doorTtl < earliest)) earliest = doorTtl;
  if (readEndedTtl > 0 && (earliest < 0 || readEndedTtl < earliest)) earliest = readEndedTtl;
  if (readEndedTtl === 0) {
    const fTtl = finishedReadingTtl();
    if (fTtl > 0 && (earliest < 0 || fTtl < earliest)) earliest = fTtl;
  }
  return earliest;
}

function earliestReadLapseDelta(): number {
  const doorNow = doorTtl > 0;
  const readNow = readEndedTtl > 0;
  const fTtl = finishedReadingTtl();
  const posNow = !readNow && (readingState === 'active' || fTtl > 0);
  const lapseAt1 =
    (doorTtl > 1) !== doorNow ||
    (readEndedTtl > 1) !== readNow ||
    (!(readEndedTtl > 1) && (readingState === 'active' || fTtl > 1)) !== posNow;
  if (lapseAt1) return 1;
  const lapseAt2 = doorNow || readNow || (readingState === 'active') !== posNow;
  if (lapseAt2) return 2;
  return -1;
}

export function onSttLoading(session: IncomingSession): void {
  if (session !== 'anon' && sttFaultSession !== 'none' && sttFaultSession !== session) {
    sttFaultSession = 'none';
  }
  sttLoadingSession = session;
  lastEvent = 'other';
}

export function onSttReady(session: IncomingSession): void {
  if (
    sttLoadingSession !== 'none' &&
    (session === 'anon' || sttLoadingSession === 'anon' || session === sttLoadingSession)
  ) {
    sttLoadingSession = 'none';
  }
  if (progressKind === 'recovery') progressKind = 'none';
  lastEvent = 'stt_recovered_or_ready';
}

export function onSttError(session: IncomingSession): void {
  sttLoadingSession = 'none';
  sttFaultSession = session;
  lastEvent = 'stt_error';
}

export function onSttRecovered(session: IncomingSession): void {
  if (
    sttFaultSession !== 'none' &&
    (session === 'anon' || sttFaultSession === 'anon' || session === sttFaultSession)
  ) {
    sttFaultSession = 'none';
  }
  if (progressKind === 'recovery') progressKind = 'none';
  lastEvent = 'stt_recovered_or_ready';
}

export function onProgress(kind: 'tool_progress' | 'recovery', active: boolean): void {
  progressKind = active ? kind : 'none';
  lastEvent = 'other';
}

export function onToolReceipt(): void {
  doorTtl = HOLD_TICKS;
  if (progressKind === 'tool_progress') progressKind = 'none';
  lastEvent = 'tool_receipt';
}

export function onReadRequested(id: ReadId): void {
  const deduped: ReadId[] = [];
  for (const item of ownReads) {
    if (item !== id) deduped.push(item);
  }
  deduped.push(id);
  ownReads = deduped.length > MAX_OWN_READS ? deduped.slice(deduped.length - MAX_OWN_READS) : deduped;
  lastEvent = 'other';
}

export function onReadError(id: IncomingReadId): void {
  const isOwn = ownReads.length === 0 || id === 'legacy' || hasOwnRead(id);
  if (isOwn) {
    readEndedTtl = HOLD_TICKS;
    readingState = 'none';
    if (id !== 'legacy') removeOwnRead(id);
  }
  lastEvent = 'other';
}

export function onReadingProgress(mode: ReadingMode, id: 'none' | ReadId): void {
  if (id !== 'none') removeOwnRead(id);
  if (mode === 'inactive') {
    readingState = 'none';
  } else {
    readEndedTtl = 0;
    readingState = mode === 'finished' ? 'finished_2' : 'active';
  }
  lastEvent = 'other';
}

export function onWireNoticeTick(): void {
  if (doorTtl > 0) doorTtl -= 1;
  if (readEndedTtl > 0) readEndedTtl -= 1;
  if (readingState === 'finished_2') readingState = 'finished_1';
  else if (readingState === 'finished_1') readingState = 'none';
  lastEvent = 'other';
}

export function onUserTranscript(): void {
  sttLoadingSession = 'none';
  sttFaultSession = 'none';
  lastEvent = 'user_transcript';
}

export function onSession(session: 's1' | 's2'): void {
  if (sttLoadingSession !== 'none' && sttLoadingSession !== 'anon' && sttLoadingSession !== session) {
    sttLoadingSession = 'none';
  }
  if (sttFaultSession !== 'none' && sttFaultSession !== session) {
    sttFaultSession = 'none';
  }
  lastEvent = 'other';
}

export function onDisconnected(): void {
  sttLoadingSession = 'none';
  doorTtl = 0;
  readEndedTtl = 0;
  readingState = 'none';
  ownReads = [];
  progressKind = 'none';
  lastEvent = 'disconnected';
}

export function ownReadsBounded(): boolean {
  return ownReads.length <= MAX_OWN_READS;
}

export function ownReadsUnique(): boolean {
  for (let i = 0; i < ownReads.length; i += 1) {
    for (let j = i + 1; j < ownReads.length; j += 1) {
      if (ownReads[i] === ownReads[j]) return false;
    }
  }
  return true;
}

export function readAndPositionMutuallyExclusive(): boolean {
  return !(readEndedTtl > 0 && readingState !== 'none');
}

export function cleanAfterDisconnect(): boolean {
  if (lastEvent !== 'disconnected') return true;
  return (
    sttLoadingSession === 'none' &&
    doorTtl === 0 &&
    readEndedTtl === 0 &&
    readingState === 'none' &&
    ownReads.length === 0 &&
    progressKind === 'none'
  );
}

export function noLoadingAfterSttError(): boolean {
  return lastEvent !== 'stt_error' || sttLoadingSession === 'none';
}

export function noFaultOrLoadingAfterTranscript(): boolean {
  return lastEvent !== 'user_transcript' || (sttFaultSession === 'none' && sttLoadingSession === 'none');
}

export function noToolProgressAfterReceipt(): boolean {
  return lastEvent !== 'tool_receipt' || progressKind !== 'tool_progress';
}

export function noRecoveryAfterSttRecoveredOrReady(): boolean {
  return lastEvent !== 'stt_recovered_or_ready' || progressKind !== 'recovery';
}

export function noCrossSessionFaultAndLoading(): boolean {
  if (sttFaultSession === 'none' || sttLoadingSession === 'none' || sttLoadingSession === 'anon') return true;
  return sttFaultSession === sttLoadingSession;
}

export function nextExpiryMatchesEarliestReadLapse(): boolean {
  const expected = earliestReadLapseDelta();
  const actual = nextExpiryDelta();
  if (actual !== expected) return false;
  return actual === -1 || (actual >= 1 && actual <= HOLD_TICKS);
}

export function noSpuriousExpiryWhenOnlyPersistentOrExpired(): boolean {
  if (doorTtl === 0 && readEndedTtl === 0 && finishedReadingTtl() === 0) {
    return nextExpiryDelta() === -1;
  }
  return true;
}
