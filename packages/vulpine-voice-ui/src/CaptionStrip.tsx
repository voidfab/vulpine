import { captionText, type CaptionKind } from './caption';
import { cleanUiText } from './textSanitize';

export type CaptionStripProps = {
  kind: CaptionKind;
  text: string;
  speaker?: string;
  className?: string;
};

export function CaptionStrip({ kind, text, speaker, className }: CaptionStripProps) {
  const visible = captionText(kind, text);
  if (visible === null) return null;
  const cleanSpeaker = cleanUiText(speaker, 64);
  return (
    <div
      className={className}
      data-chrome="caption"
      data-kind={kind}
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {cleanSpeaker ? <span data-field="speaker">{cleanSpeaker}</span> : null}
      <p data-field="text">{visible}</p>
    </div>
  );
}
