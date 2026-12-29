import type { HerdrCommandChallenge } from '@voidfab/vulpine-voice-client';
import { ConfirmationCase, ConfirmationFrame } from '@voidfab/vulpine-voice-ui';
import { cleanDisplayText } from './displaySanitize';
import './herdrFocusConfirmation.css';
import { useModalScope } from './useModalScope';

const recipeLabels: Record<HerdrCommandChallenge['recipe'], string> = {
  working_directory: 'Working directory',
  git_status_short: 'Short Git status',
};

export function HerdrCommandConfirmationDialog({
  challenge,
  onDecision,
}: {
  challenge: HerdrCommandChallenge;
  onDecision(approved: boolean): void;
}) {
  const dialogRef = useModalScope<HTMLDivElement>(() => onDecision(false));
  const nonce = cleanDisplayText(challenge.nonce);
  const paneId = cleanDisplayText(challenge.paneId);
  const recipeLabel = Object.hasOwn(recipeLabels, challenge.recipe)
    ? recipeLabels[challenge.recipe]
    : cleanDisplayText(String(challenge.recipe));
  return (
    <div ref={dialogRef} className="herdrConfirmationOverlay">
      <ConfirmationFrame
        id={nonce}
        className="herdrConfirmationModal"
        actionsClassName="herdrConfirmationActions"
        title="Approve bounded recipe admission?"
        confirmLabel="Approve"
        cancelLabel="Cancel"
        showClose={false}
        labelledBy="herdr-command-title"
        describedBy="herdr-command-description"
        onDecision={(decision) => onDecision(decision === 'confirm')}
      >
        <p id="herdr-command-description">
          Vulpine is requesting admission of the closed <strong>{recipeLabel}</strong>{' '}
          recipe for this exact continuity-owned pane. The current reviewed runtime will return a
          hold and will not execute it:
        </p>
        <code>{paneId}</code>
        <ConfirmationCase offered />
      </ConfirmationFrame>
    </div>
  );
}
