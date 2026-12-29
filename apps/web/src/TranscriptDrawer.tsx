import { useMemo } from 'react';
import { initialTurnLog, type LogTurn, type TurnLog } from '@voidfab/vulpine-voice-client/presentation';
import { cleanDisplayText } from './displaySanitize';
import type { TranscriptLine } from './session/useVigilSession';
import { ConversationLog } from './ConversationLog';
import type { PanelPlacement } from './settings';
import { useModalScope } from './useModalScope';
import { useConversationFollow } from './useConversationFollow';
import './minimalTranscript.css';

/**
 * The whole conversation, one key away from the subtitle frames:
 * Restored shows two lines.
 * With the `?observe` switch, `observing` names the session followed read
 * only, and its lines (`observed`) are marked.
 * The drawer is the conversation log — each turn with its
 * actions, jobs and panels (ConversationLog). The live page passes the Client
 * Core's log; a caller with lines only (the showcase) gets them as turns.
 */
export function TranscriptDrawer({ lines, liveCaption, onCopy, onClose, observing = null, log, placement = 'both', speakerName, presentation = 'legacy', onAnswer }: {
  /** Answers an open ask by tap (the session's typed send); absent, asks are display-only. */
  onAnswer?: (text: string) => boolean | void;
  lines: TranscriptLine[];
  liveCaption: string;
  onCopy: () => void;
  onClose: () => void;
  observing?: string | null;
  /** The session's conversation log; absent, the lines are drawn as turns. */
  log?: TurnLog;
  placement?: PanelPlacement;
  speakerName?: (speaker: string | null) => string;
  /** Minimal is a neutral reading dialog; all existing call sites retain the legacy drawer. */
  presentation?: 'minimal' | 'legacy';
}) {
  const fromLines = useMemo(() => (log ? null : logFromLines(lines)), [log, lines]);
  const shown = log ?? fromLines?.log ?? initialTurnLog;
  const safeLiveCaption = cleanDisplayText(liveCaption);
  const cleanObserving = observing ? cleanDisplayText(observing) : '';
  const follow = useConversationFollow(shown, safeLiveCaption);
  const dialogRef = useModalScope(onClose);

  const timeOf = useMemo(() => (fromLines ? (turn: LogTurn) => fromLines.at.get(turn.key) ?? '' : undefined), [fromLines]);
  const safeSpeakerName = useMemo(
    () => (speaker: string | null) => cleanDisplayText((speakerName ?? lineSpeaker)(speaker)) || 'Reply',
    [speakerName],
  );
  const turnCount = shown.turns.filter((turn) => turn.kind !== 'session').length;
  const minimal = presentation === 'minimal';

  // Both presentations draw the same log and share the same follow refs and copy authority.
  const content = <>
    <header>
      <div className="drawerTitle"><h2>{minimal ? 'Full log' : 'Conversation'}</h2><p className="drawerCount">{turnCount} {turnCount === 1 ? 'turn' : 'turns'} · oldest first</p>
        {observing && <p className="drawerObserving" data-observing={cleanObserving}>observing{cleanObserving ? ` ${cleanObserving}` : ''} · read only</p>}
      </div>
      <div className="drawerActions"><button type={minimal ? 'button' : undefined} data-action={minimal ? 'copy' : undefined} onClick={onCopy}>{minimal ? 'Copy with metadata' : 'copy with metadata'}</button><button type={minimal ? 'button' : undefined} data-action={minimal ? 'close' : undefined} onClick={onClose}>{minimal ? 'Close' : 'close'}</button></div>
    </header>
    <div className="log clScroller" ref={follow.scrollerRef} tabIndex={0} role="region" aria-label="Conversation turns" onScroll={follow.onScroll}>
      <div ref={follow.contentRef}><ConversationLog log={shown} placement={placement} speakerName={safeSpeakerName} timeOf={timeOf} liveCaption={safeLiveCaption} onAnswer={onAnswer} /></div>
    </div>
    <footer className="drawerReadBar"><span>{follow.following ? 'Following latest' : 'Reading history'}</span><button type={minimal ? 'button' : undefined} data-action="latest" onClick={follow.jumpToLatest}>{minimal ? 'Jump to latest' : 'jump to latest'} <span aria-hidden="true">↓</span></button></footer>
  </>;
  return <section ref={dialogRef} className={`transcriptDrawer conversationDrawer${minimal ? ' minimalTranscriptOverlay' : ''}`} role="dialog" aria-modal="true" aria-label="Conversation log">
    {minimal ? <div className="minimalTranscriptDialog">{content}</div> : content}
  </section>;
}

/** A line's own speaker word (lines mode), or "Reply". */
const lineSpeaker = (speaker: string | null) => cleanDisplayText(speaker ?? '') || 'Reply';

/**
 * Lines as turns, for a caller that has no log (the showcase's scripted call): a "You" line opens a turn and the next
 * line from anyone else is its reply. The lines' own clock strings are kept per turn.
 */
export function logFromLines(lines: TranscriptLine[]): { log: TurnLog; at: Map<string, string> } {
  const turns: LogTurn[] = [];
  const at = new Map<string, string>();
  for (const line of lines) {
    const speaker = cleanDisplayText(line.speaker);
    const you = /\byou$/i.test(speaker);
    const last = turns[turns.length - 1];
    if (!you && last && !last.reply && last.observed === Boolean(line.observed)) {
      turns[turns.length - 1] = { ...last, reply: line.text, replyDone: true, speaker };
      continue;
    }
    const key = `line-${turns.length + 1}`;
    at.set(key, cleanDisplayText(line.at));
    turns.push({
      key, kind: 'turn', turnId: line.turnId ?? null, atMs: turns.length, generation: 1, observed: Boolean(line.observed),
      user: you ? { lines: [line.text], typed: false, pending: false, revised: false, utteranceId: null, committed: true } : null,
      reply: you ? '' : line.text, replyDone: !you, speaker: you ? null : speaker, readout: null, actions: [], panels: [],
      ask: null, interrupted: false, error: null, divider: null,
    });
  }
  return { log: { ...initialTurnLog, turns }, at };
}
