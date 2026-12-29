export function minimalProbeMounted(root: ParentNode = document): boolean {
  return root.querySelector('.minimalFrame') !== null;
}

export function readMinimalProbeValues(root: ParentNode = document): Array<string | null> {
  const frame = root.querySelector('.minimalFrame');
  return frame ? [frame.getAttribute('data-link'), frame.getAttribute('data-phase')] : [];
}

export function findMinimalSettingsButton(root: ParentNode = document): HTMLButtonElement | null {
  return [...root.querySelectorAll<HTMLButtonElement>('.minimalNav button')]
    .find((button) => button.textContent?.trim() === 'Settings') ?? null;
}

export function findMinimalInterruptButton(root: ParentNode = document): HTMLButtonElement | null {
  return [...root.querySelectorAll<HTMLButtonElement>('#ops-pane-voice [data-voice-session] button')]
    .find((button) => button.textContent?.trim().toLowerCase() === 'interrupt') ?? null;
}
