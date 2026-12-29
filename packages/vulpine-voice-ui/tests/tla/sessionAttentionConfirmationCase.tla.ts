type SaBaseAttention =
  | 'idle'
  | 'done'
  | 'working'
  | 'listening'
  | 'speaking'
  | 'needsInput'
  | 'error';
type SaAttention = SaBaseAttention | 'approveQuestion';
type SaCaseSettlement = 'none' | 'confirm' | 'cancel' | 'deny' | 'expired';
type SaCaseStatus = 'none' | 'offered' | 'confirmed' | 'human_owned' | 'returned';

let saBaseAttention: SaBaseAttention = 'idle';
let saOffered = false;
let saSettled: SaCaseSettlement = 'none';
let saHumanOwned = false;
let saReturned = false;
let saAwaitingPermission = false;
let saInflight = false;

function saPriority(state: SaAttention): number {
  if (state === 'error') return 7;
  if (state === 'approveQuestion') return 6;
  if (state === 'needsInput') return 5;
  if (state === 'speaking') return 4;
  if (state === 'listening') return 3;
  if (state === 'working') return 2;
  if (state === 'done') return 1;
  return 0;
}

function saRefused(): boolean {
  return saSettled !== 'none' && saSettled !== 'confirm';
}

function saComputeCaseStatus(): SaCaseStatus {
  if (saRefused()) return 'none';
  if (saReturned && saHumanOwned) return 'returned';
  if (saHumanOwned) return 'human_owned';
  if (saSettled === 'confirm') return 'confirmed';
  if (saOffered) return 'offered';
  return 'none';
}

function saComputeAwaitingPermission(): boolean {
  const status = saComputeCaseStatus();
  const active = status === 'offered' || status === 'confirmed' || status === 'human_owned';
  return active && saAwaitingPermission;
}

function saComputeCancelInFlight(): boolean {
  return saComputeCaseStatus() === 'confirmed' && saInflight;
}

function saComputeCaseAttention(): 'idle' | 'needsInput' | 'approveQuestion' {
  const status = saComputeCaseStatus();
  if (status === 'offered') return 'approveQuestion';
  if (saComputeAwaitingPermission()) return 'needsInput';
  return 'idle';
}

function saComputeMergedAttention(): SaAttention {
  const caseAtt = saComputeCaseAttention();
  return saPriority(caseAtt) > saPriority(saBaseAttention) ? caseAtt : saBaseAttention;
}

function saComputeNeedsAttention(): boolean {
  return saComputeMergedAttention() === 'approveQuestion';
}

export function saSetBaseAttention(next: SaBaseAttention): void {
  saBaseAttention = next;
}

export function saSetInflight(active: boolean): void {
  if (active && saComputeCaseStatus() === 'human_owned') return;
  saInflight = active;
}

export function saOfferCase(needPermission: boolean): void {
  const status = saComputeCaseStatus();
  if (status !== 'none' && status !== 'returned') return;
  saOffered = true;
  saSettled = 'none';
  saHumanOwned = false;
  saReturned = false;
  saAwaitingPermission = needPermission;
}

export function saTogglePermissionWait(waiting: boolean): void {
  const status = saComputeCaseStatus();
  if (status !== 'offered' && status !== 'confirmed' && status !== 'human_owned') return;
  saAwaitingPermission = waiting;
}

export function saVisualClose(): void {
  if (saComputeCaseStatus() !== 'offered') return;
}

export function saSettleCase(decision: 'confirm' | 'cancel' | 'deny' | 'expired'): void {
  if (saComputeCaseStatus() !== 'offered') return;
  saSettled = decision;
  if (decision !== 'confirm') {
    saOffered = false;
    saHumanOwned = false;
    saReturned = false;
    saAwaitingPermission = false;
  }
}

export function saCompleteCancelInflight(): void {
  if (!saComputeCancelInFlight()) return;
  saInflight = false;
}

export function saHandoffHumanOwned(): void {
  if (saComputeCaseStatus() !== 'confirmed') return;
  if (saInflight) return;
  saHumanOwned = true;
}

export function saReturnFromHuman(): void {
  if (saComputeCaseStatus() !== 'human_owned') return;
  saReturned = true;
  saAwaitingPermission = false;
}

export function saResetCase(): void {
  const status = saComputeCaseStatus();
  if (status !== 'none' && status !== 'returned') return;
  saOffered = false;
  saSettled = 'none';
  saHumanOwned = false;
  saReturned = false;
  saAwaitingPermission = false;
}

export function saInvCancelInFlightOnlyWhenConfirmedAndInflight(): boolean {
  return saComputeCancelInFlight() === (saComputeCaseStatus() === 'confirmed' && saInflight);
}

export function saInvHumanOwnedNeverHasActiveCancelInFlight(): boolean {
  if (saComputeCaseStatus() !== 'human_owned') return true;
  return !saInflight && !saComputeCancelInFlight();
}

export function saInvRefusedNeverHumanOwnedOrReturned(): boolean {
  if (!saRefused()) return true;
  return saComputeCaseStatus() === 'none' && !saComputeAwaitingPermission() && !saComputeCancelInFlight();
}

export function saInvReturnedRequiresHumanOwnedAndClearsPermission(): boolean {
  if (saComputeCaseStatus() !== 'returned') return true;
  return saHumanOwned && !saComputeAwaitingPermission() && !saComputeCancelInFlight();
}

export function saInvErrorOutranksApproveQuestionAndNeedsInput(): boolean {
  if (saBaseAttention !== 'error') return true;
  return saComputeMergedAttention() === 'error' && !saComputeNeedsAttention();
}

export function saInvOfferedWithoutErrorYieldsApproveQuestion(): boolean {
  if (saComputeCaseStatus() !== 'offered' || saBaseAttention === 'error') return true;
  return saComputeMergedAttention() === 'approveQuestion' && saComputeNeedsAttention();
}

export function saInvSettledOrReturnedNeverEmitsApproveQuestion(): boolean {
  if (saComputeCaseStatus() === 'offered') return true;
  return saComputeCaseAttention() !== 'approveQuestion' && !saComputeNeedsAttention();
}

export function saInvNeedsInputNeverBeatsErrorOrApproveQuestion(): boolean {
  if (saComputeCaseAttention() !== 'needsInput') return true;
  if (saBaseAttention === 'error') return saComputeMergedAttention() === 'error';
  return saComputeMergedAttention() === 'needsInput' && !saComputeNeedsAttention();
}

export function saInvNeedsAttentionExactMatch(): boolean {
  return saComputeNeedsAttention() === (saComputeMergedAttention() === 'approveQuestion');
}
