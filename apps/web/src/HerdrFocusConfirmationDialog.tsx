import type { HerdrPaneFocusChallenge } from '@voidfab/vulpine-voice-client';
import { ConfirmationCase, ConfirmationFrame } from '@voidfab/vulpine-voice-ui';
import { cleanDisplayText } from './displaySanitize';
import './herdrFocusConfirmation.css';
import { useModalScope } from './useModalScope';

export function HerdrFocusConfirmationDialog({
  challenge,
  onDecision,
}: {
  challenge: HerdrPaneFocusChallenge;
  onDecision(approved: boolean): void;
}) {
  const dialogRef = useModalScope<HTMLDivElement>(() => onDecision(false));
  const nonce = cleanDisplayText(challenge.nonce);
  const paneId = cleanDisplayText(challenge.paneId);
  return (
    <div ref={dialogRef} className="herdrConfirmationOverlay">
      <ConfirmationFrame
        id={nonce}
        className="herdrConfirmationModal"
        actionsClassName="herdrConfirmationActions"
        role="alertdialog"
        title="Focus Herdr pane?"
        confirmLabel="Focus pane"
        cancelLabel="Cancel"
        confirmClassName="approve"
        showClose={false}
        autoFocusCancel
        labelledBy="herdr-focus-title"
        describedBy="herdr-focus-description"
        onDecision={(decision) => onDecision(decision === 'confirm')}
      >
        <p id="herdr-focus-description">Vulpine is requesting focus for this exact pane:</p>
        <code>{paneId}</code>
        <ConfirmationCase offered />
      </ConfirmationFrame>
    </div>
  );
}
