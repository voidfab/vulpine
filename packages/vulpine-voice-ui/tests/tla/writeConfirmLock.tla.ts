type Slot = 'c1' | 'c2';
type StepKind = 'idle' | 'asking' | 'sending';
type ReceiptKind = 'none' | 'ok' | 'refused' | 'busy';
type SettleOutcome = 'ok' | 'reject' | 'invalid_receipt';

let inFlight = 0;

let c1Step: StepKind = 'idle';
let c1Live = true;
let c1PendingSend = false;
let c1Flight = false;
let c1LastReceipt: ReceiptKind = 'none';

let c2Step: StepKind = 'idle';
let c2Live = true;
let c2PendingSend = false;
let c2Flight = false;
let c2LastReceipt: ReceiptKind = 'none';

export function onAsk(who: Slot, validPlan: boolean): void {
  if (who === 'c1') {
    if (!c1Live || c1Step === 'sending' || !validPlan) return;
    c1Step = 'asking';
    c1PendingSend = true;
    c1LastReceipt = 'none';
    return;
  }
  if (!c2Live || c2Step === 'sending' || !validPlan) return;
  c2Step = 'asking';
  c2PendingSend = true;
  c2LastReceipt = 'none';
}

export function onKeep(who: Slot, matchId: boolean): void {
  if (who === 'c1') {
    if (!c1Live || c1Step !== 'asking' || !matchId) return;
    c1Step = 'idle';
    c1PendingSend = false;
    c1LastReceipt = 'none';
    return;
  }
  if (!c2Live || c2Step !== 'asking' || !matchId) return;
  c2Step = 'idle';
  c2PendingSend = false;
  c2LastReceipt = 'none';
}

export function onConfirm(who: Slot, matchId: boolean, disposeDuringCommit: boolean): void {
  if (who === 'c1') {
    if (!c1Live || !c1PendingSend || c1Step !== 'asking' || !matchId) return;
    c1PendingSend = false;
    c1Step = 'sending';
    if (disposeDuringCommit) {
      c1Live = false;
      return;
    }
    if (inFlight > 0) {
      c1Step = 'idle';
      c1LastReceipt = 'busy';
      return;
    }
    inFlight += 1;
    c1Flight = true;
    return;
  }
  if (!c2Live || !c2PendingSend || c2Step !== 'asking' || !matchId) return;
  c2PendingSend = false;
  c2Step = 'sending';
  if (disposeDuringCommit) {
    c2Live = false;
    return;
  }
  if (inFlight > 0) {
    c2Step = 'idle';
    c2LastReceipt = 'busy';
    return;
  }
  inFlight += 1;
  c2Flight = true;
}

export function onSettle(who: Slot, outcome: SettleOutcome): void {
  if (who === 'c1') {
    if (!c1Flight) return;
    c1Flight = false;
    inFlight = inFlight > 0 ? inFlight - 1 : 0;
    if (!c1Live || c1Step !== 'sending') return;
    c1Step = 'idle';
    c1LastReceipt = outcome === 'ok' ? 'ok' : 'refused';
    return;
  }
  if (!c2Flight) return;
  c2Flight = false;
  inFlight = inFlight > 0 ? inFlight - 1 : 0;
  if (!c2Live || c2Step !== 'sending') return;
  c2Step = 'idle';
  c2LastReceipt = outcome === 'ok' ? 'ok' : 'refused';
}

export function onDispose(who: Slot): void {
  if (who === 'c1') {
    c1Live = false;
    c1PendingSend = false;
    return;
  }
  c2Live = false;
  c2PendingSend = false;
}

export function onRemount(who: Slot): void {
  if (who === 'c1') {
    if (c1Live || c1Flight) return;
    c1Step = 'idle';
    c1Live = true;
    c1PendingSend = false;
    c1LastReceipt = 'none';
    return;
  }
  if (c2Live || c2Flight) return;
  c2Step = 'idle';
  c2Live = true;
  c2PendingSend = false;
  c2LastReceipt = 'none';
}

export function inFlightMutualExclusion(): boolean {
  return inFlight === 0 || inFlight === 1;
}

export function inFlightMatchesActiveFlights(): boolean {
  return inFlight === (c1Flight ? 1 : 0) + (c2Flight ? 1 : 0);
}

export function noConcurrentFlights(): boolean {
  return !(c1Flight && c2Flight);
}

export function pendingSendMatchesLiveAsking(): boolean {
  return (
    c1PendingSend === (c1Live && c1Step === 'asking') &&
    c2PendingSend === (c2Live && c2Step === 'asking')
  );
}

export function liveSendingAlwaysHasActiveFlight(): boolean {
  return (!(c1Live && c1Step === 'sending') || c1Flight) && (!(c2Live && c2Step === 'sending') || c2Flight);
}

export function activeFlightRequiresSendingStep(): boolean {
  return (!c1Flight || c1Step === 'sending') && (!c2Flight || c2Step === 'sending');
}

export function disposedNeverHoldsPendingSend(): boolean {
  return (c1Live || !c1PendingSend) && (c2Live || !c2PendingSend);
}

export function noLockLeakWhenIdle(): boolean {
  return c1Flight || c2Flight || inFlight === 0;
}

export function receiptOnlyWhenIdle(): boolean {
  return (c1Step === 'idle' || c1LastReceipt === 'none') && (c2Step === 'idle' || c2LastReceipt === 'none');
}
