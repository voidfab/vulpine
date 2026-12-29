import { cleanDisplayText } from '../displaySanitize';
import {
  ANNOUNCE_CUE_FEATURE,
  LAUGHTER_FEATURE,
  announceCueEvent,
  laughterCueEvent,
  type AnnounceCueEvent,
  type LaughterCueEvent,
} from '@voidfab/vulpine-voice-client';

export type CueNotice =
  | {
      feature: typeof ANNOUNCE_CUE_FEATURE;
      kind: 'announce_cue';
      cue: AnnounceCueEvent;
    }
  | {
      feature: typeof LAUGHTER_FEATURE;
      kind: 'laughter';
      cue: LaughterCueEvent;
    };

type CueDiagnosticData =
  | {
      feature: typeof ANNOUNCE_CUE_FEATURE;
      id: string;
      source: string;
      critical: boolean;
      here: boolean;
    }
  | {
      feature: typeof LAUGHTER_FEATURE;
      afterReply: boolean;
      sinceReplyMs: number;
    };

function eventTypeOf(event: unknown): unknown {
  if (!event || typeof event !== 'object') return undefined;
  try {
    if (!('type' in event)) return undefined;
    return Reflect.get(event, 'type');
  } catch {
    // REASON: Hostile cue event getters fail closed without throwing.
    return undefined;
  }
}

export function classifyCueEvent(event: unknown): CueNotice | null {
  const type = eventTypeOf(event);
  try {
    if (type === ANNOUNCE_CUE_FEATURE) {
      const cue = announceCueEvent(event);
      if (!cue) return null;
      const id = cleanDisplayText(cue.id);
      const source = cleanDisplayText(cue.source);
      if (!id) return null;
      return {
        feature: ANNOUNCE_CUE_FEATURE,
        kind: 'announce_cue',
        cue: { ...cue, id, source },
      };
    }
    if (type === LAUGHTER_FEATURE) {
      const cue = laughterCueEvent(event);
      return cue ? { feature: LAUGHTER_FEATURE, kind: 'laughter', cue } : null;
    }
  } catch {
    // REASON: Hostile getters on cue payloads fail closed to null.
    return null;
  }
  return null;
}

export function cueDiagnosticData(notice: CueNotice): CueDiagnosticData {
  if (notice.kind === 'announce_cue') {
    return {
      feature: notice.feature,
      id: cleanDisplayText(notice.cue.id),
      source: cleanDisplayText(notice.cue.source),
      critical: notice.cue.critical,
      here: notice.cue.here,
    };
  }
  return {
    feature: notice.feature,
    afterReply: notice.cue.after_reply,
    sinceReplyMs: notice.cue.since_reply_ms,
  };
}

const CUE_NOTICE_DECAY_MS = {
  announce_cue: 4500,
  laughter: 3000,
} as const;

export function cueNoticeDecayMs(notice: CueNotice): number {
  const kind = notice?.kind;
  return typeof kind === 'string' && Object.hasOwn(CUE_NOTICE_DECAY_MS, kind)
    ? CUE_NOTICE_DECAY_MS[kind]
    : CUE_NOTICE_DECAY_MS.laughter;
}

export function reduceCueNotice(current: CueNotice | null, event: unknown): CueNotice | null {
  const type = eventTypeOf(event);
  if (type === 'disconnected' || type === 'ready') return null;
  return classifyCueEvent(event) ?? current;
}
