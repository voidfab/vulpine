type WriteKind = 'idle' | 'asking' | 'sending';
type DialogMethod = 'none' | 'confirm' | 'select' | 'input';
type DialogAnswer = 'none' | 'yes' | 'no' | 'cancel' | 'opt1' | 'opt2' | 'typed';

const MAX_ID = 3;

let writeKind: WriteKind = 'idle';
let nextPlanId = 1;
let activePlanId = 0;
let lastReceiptPlanId = 0;
let highestSettledPlanId = 0;

let dialogMethod: DialogMethod = 'none';
let nextDialogId = 1;
let activeDialogId = 0;
let lastAnswerMethod: DialogMethod = 'none';
let lastAnswer: DialogAnswer = 'none';
let justReset = false;

export function writeAsk(): void {
  justReset = false;
  if (writeKind === 'sending' || nextPlanId > MAX_ID) return;
  activePlanId = nextPlanId;
  nextPlanId += 1;
  writeKind = 'asking';
}

export function writeKeep(matchId: boolean): void {
  justReset = false;
  if (writeKind !== 'asking' || !matchId) return;
  writeKind = 'idle';
  activePlanId = 0;
  lastReceiptPlanId = 0;
}

export function writeConfirm(matchId: boolean): void {
  justReset = false;
  if (writeKind !== 'asking' || !matchId) return;
  writeKind = 'sending';
}

export function writeSettle(matchId: boolean): void {
  justReset = false;
  if (writeKind !== 'sending' || !matchId) return;
  lastReceiptPlanId = activePlanId;
  if (activePlanId > highestSettledPlanId) highestSettledPlanId = activePlanId;
  activePlanId = 0;
  writeKind = 'idle';
}

export function openDialog(method: 'confirm' | 'select' | 'input'): void {
  justReset = false;
  if (nextDialogId > MAX_ID) return;
  dialogMethod = method;
  activeDialogId = nextDialogId;
  nextDialogId += 1;
}

export function answerConfirm(confirmed: boolean): void {
  justReset = false;
  if (dialogMethod !== 'confirm') return;
  lastAnswerMethod = 'confirm';
  lastAnswer = confirmed ? 'yes' : 'no';
  dialogMethod = 'none';
  activeDialogId = 0;
}

export function answerSelect(option: 'opt1' | 'opt2' | 'out_of_window' | 'control_only'): void {
  justReset = false;
  if (dialogMethod !== 'select') return;
  if (option !== 'opt1' && option !== 'opt2') return;
  lastAnswerMethod = 'select';
  lastAnswer = option;
  dialogMethod = 'none';
  activeDialogId = 0;
}

export function answerInput(kind: 'valid' | 'blank' | 'control_only'): void {
  justReset = false;
  if (dialogMethod !== 'input' || kind !== 'valid') return;
  lastAnswerMethod = 'input';
  lastAnswer = 'typed';
  dialogMethod = 'none';
  activeDialogId = 0;
}

export function answerCancel(): void {
  justReset = false;
  if (dialogMethod === 'none') return;
  lastAnswerMethod = dialogMethod;
  lastAnswer = dialogMethod === 'confirm' ? 'no' : 'cancel';
  dialogMethod = 'none';
  activeDialogId = 0;
}

export function resetSession(): void {
  if (writeKind === 'sending') {
    lastReceiptPlanId = activePlanId;
    if (activePlanId > highestSettledPlanId) highestSettledPlanId = activePlanId;
  } else if (writeKind === 'asking') {
    lastReceiptPlanId = 0;
  }
  writeKind = 'idle';
  activePlanId = 0;
  dialogMethod = 'none';
  activeDialogId = 0;
  justReset = true;
}

export function writeIdleHasNoActivePlan(): boolean {
  return (writeKind === 'idle') === (activePlanId === 0);
}

export function planIdsMonotonic(): boolean {
  return (
    activePlanId < nextPlanId &&
    lastReceiptPlanId < nextPlanId &&
    lastReceiptPlanId <= highestSettledPlanId &&
    highestSettledPlanId < nextPlanId
  );
}

export function dialogIdsMonotonic(): boolean {
  return (dialogMethod === 'none') === (activeDialogId === 0) && activeDialogId < nextDialogId;
}

export function validDialogAnswerForMethod(): boolean {
  if (lastAnswerMethod === 'none') return lastAnswer === 'none';
  if (lastAnswerMethod === 'confirm') return lastAnswer === 'yes' || lastAnswer === 'no';
  if (lastAnswerMethod === 'select') return lastAnswer === 'opt1' || lastAnswer === 'opt2' || lastAnswer === 'cancel';
  return lastAnswer === 'typed' || lastAnswer === 'cancel';
}

export function noStuckActiveAfterReset(): boolean {
  return !justReset || (writeKind === 'idle' && activePlanId === 0 && dialogMethod === 'none' && activeDialogId === 0);
}
