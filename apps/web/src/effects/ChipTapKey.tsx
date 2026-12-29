import { cleanDisplayText } from '../displaySanitize';
import type { VigilNotice } from '../session/gatewaySignals';

/**
 * A gateway chip that declares a tap action gets a key over every frame (the frames show the
 * chip's sentence as their notice line; this is its button). The missed-address offer ("Got it. Run what you
 * said?") reads "Run it": the gateway runs the words it kept as a turn, once; the words never reach this page. A
 * 44 px tap target at 390 px. Nothing while the notice offers no tap.
 */
export function chipTapWords(notice: VigilNotice | null | undefined): string | null {
  return notice?.action === 'run_as_turn' ? 'Run it' : null;
}

export function ChipTapKey({ notice, onTap }: { notice: VigilNotice | null | undefined; onTap(): void }) {
  const words = chipTapWords(notice);
  if (!words || !notice) return null;
  const cleanText = cleanDisplayText(notice.text);
  return (
    <button type="button" className="chipTapKey" data-chip-tap={notice.action} aria-label={cleanText ? `${cleanText} ${words}` : words} title="Run what you said as a turn" onClick={onTap}>
      ▸ {words}
    </button>
  );
}
