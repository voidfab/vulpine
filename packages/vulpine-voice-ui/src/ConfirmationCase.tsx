import { confirmationCase, type ConfirmationCaseInput } from './case';

export type ConfirmationCaseProps = ConfirmationCaseInput & {
  className?: string;
};

export function ConfirmationCase({ className, ...input }: ConfirmationCaseProps) {
  const model = confirmationCase(input);
  return (
    <span
      className={className}
      data-chrome="confirmation-case"
      data-status={model.status}
      data-awaiting-permission={model.awaitingPermission ? 'true' : 'false'}
      data-cancel-inflight={model.cancelInFlight ? 'true' : 'false'}
    />
  );
}
