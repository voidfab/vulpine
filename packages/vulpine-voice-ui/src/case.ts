import type { ConfirmationDecision } from './confirmation';
import { ownProp } from './textSanitize';

export type ConfirmationCaseStatus =
  | 'none'
  | 'offered'
  | 'confirmed'
  | 'human_owned'
  | 'returned';

export type ConfirmationCaseInput = {
  offered?: boolean;
  settled?: ConfirmationDecision | null;
  humanOwned?: boolean;
  returned?: boolean;
  awaitingPermission?: boolean;
  inflight?: boolean;
};

export type ConfirmationCaseModel = {
  status: ConfirmationCaseStatus;
  awaitingPermission: boolean;
  cancelInFlight: boolean;
};

export const CONFIRMATION_CASE_STATUSES: readonly ConfirmationCaseStatus[] = [
  'none',
  'offered',
  'confirmed',
  'human_owned',
  'returned',
];

export function confirmationCase(input: ConfirmationCaseInput = {}): ConfirmationCaseModel {
  const settled = ownProp(input, 'settled');
  const refused = settled !== undefined && settled !== null && settled !== 'confirm';
  let status: ConfirmationCaseStatus = 'none';
  if (!refused) {
    const humanOwned = ownProp(input, 'humanOwned') === true;
    if (ownProp(input, 'returned') === true && humanOwned) {
      status = 'returned';
    } else if (humanOwned) {
      status = 'human_owned';
    } else if (settled === 'confirm') {
      status = 'confirmed';
    } else if (ownProp(input, 'offered') === true) {
      status = 'offered';
    }
  }
  const activeCase = status === 'offered' || status === 'confirmed' || status === 'human_owned';
  return {
    status,
    awaitingPermission: activeCase && ownProp(input, 'awaitingPermission') === true,
    cancelInFlight: status === 'confirmed' && ownProp(input, 'inflight') === true,
  };
}
