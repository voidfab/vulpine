import { cleanDisplayText } from './displaySanitize';
import type { CueNotice } from './session/cueNotices';

function sourceWords(source: string): string {
  return cleanDisplayText(source).replace(/_/g, ' ');
}

export function cueNoticeLabel(notice: CueNotice): string {
  if (notice.kind === 'announce_cue') {
    const source = sourceWords(notice.cue.source);
    if (notice.cue.critical) return source ? `Urgent announcement · ${source}` : 'Urgent announcement';
    if (!source) return notice.cue.here ? 'Announcement' : 'Room announcement';
    return notice.cue.here ? `Announcement · ${source}` : `Room announcement · ${source}`;
  }
  return notice.cue.after_reply ? 'Room laughed' : 'Laughter in the room';
}

export function VigilCueIndicator({ notice }: { notice: CueNotice | null | undefined }) {
  if (!notice) return null;
  const label = cueNoticeLabel(notice);
  if (notice.kind === 'announce_cue') {
    const cleanSource = cleanDisplayText(notice.cue.source);
    return (
      <p
        className="vigilCueNotice"
        data-chrome="cue-notice"
        data-cue-kind={notice.kind}
        data-cue-source={cleanSource}
        data-cue-critical={notice.cue.critical ? 'true' : 'false'}
        data-cue-here={notice.cue.here ? 'true' : 'false'}
        role="status"
        aria-live="polite"
      >
        {label}
      </p>
    );
  }
  return (
    <p
      className="vigilCueNotice"
      data-chrome="cue-notice"
      data-cue-kind={notice.kind}
      data-cue-after-reply={notice.cue.after_reply ? 'true' : 'false'}
      role="status"
      aria-live="polite"
    >
      {label}
    </p>
  );
}
