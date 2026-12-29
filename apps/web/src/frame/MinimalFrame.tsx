import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { LogTurn, TurnLog } from '@voidfab/vulpine-voice-client/presentation';
import { ConversationLog } from '../ConversationLog';
import { cleanDisplayText } from '../displaySanitize';
import { TextComposer } from '../TextComposer';
import { logFromLines } from '../TranscriptDrawer';
import { displaySpeakerName } from '../portrait/faceFrames';
import { useConversationFollow } from '../useConversationFollow';
import { vigilMicGate } from '../voiceChrome';
import { observingLine } from './parts';
import type { VigilFrameProps } from './types';
import '../minimalChrome.css';
import './MinimalFrame.css';

type CaptureOpenKind = 'talk' | 'retry';

const PHASE_WORDS: Record<VigilFrameProps['chrome']['presentation'], string> = {
  idle: 'Ready', listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking', asleep: 'Standby',
};

function phaseWord(presentation: VigilFrameProps['chrome']['presentation']): string {
  return Object.hasOwn(PHASE_WORDS, presentation) ? PHASE_WORDS[presentation] : 'Ready';
}

function connectionStatusText(
  connected: boolean,
  phase: VigilFrameProps['session']['phase'],
  presentation: VigilFrameProps['chrome']['presentation'],
): string {
  if (!connected) return 'Offline';
  return `Connected · ${phase === 'error' ? 'Needs attention' : phaseWord(presentation)}`;
}

function describeVoiceFailure(error: unknown): string {
  try {
    const raw = error instanceof Error ? error.message : String(error);
    return cleanDisplayText(raw) || 'Microphone action failed.';
  } catch {
    // REASON: Hostile thrown objects with poisoned getters or null prototypes fail closed to a safe error line.
    return 'Microphone action failed.';
  }
}

function canOpenMicrophone(
  kind: CaptureOpenKind,
  state: { pending: boolean; readOnly: boolean; connected: boolean; blocked: string; retry: boolean },
): boolean {
  if (state.pending || state.readOnly || !state.connected) return false;
  return kind === 'retry' ? state.retry : !state.blocked;
}

function voiceHintText(state: {
  blocked: string;
  opening: CaptureOpenKind | null;
  pttActive: boolean;
  autoMicEnabled: boolean;
}): string {
  if (state.blocked) return state.blocked;
  if (state.opening) return 'Waiting for the microphone. You can cancel below.';
  if (state.pttActive) return 'Microphone open. Send when you’re done.';
  return state.autoMicEnabled
    ? 'Automatic microphone is enabled in Settings.'
    : 'Microphone off. Tap Talk, then Send voice.';
}

function voiceButtonLabel(opening: CaptureOpenKind | null, pttActive: boolean): string {
  if (opening === 'talk') return 'Opening microphone…';
  if (opening === 'retry') return 'Checking microphone…';
  return pttActive ? 'Send voice' : 'Talk';
}

function resolveDockNotice(systemNotice: string, wakingNotice: string | null | undefined, sessionError: string, blocked: string): string {
  const liveNotice = cleanDisplayText(systemNotice || (wakingNotice ?? ''));
  if (!liveNotice || liveNotice === sessionError || liveNotice === blocked) return '';
  return liveNotice;
}

function stripActivePanel(log: TurnLog, activePanelId: string | undefined): TurnLog {
  if (!activePanelId) return log;
  return {
    ...log,
    turns: log.turns.map((turn) => (turn.panels.some((panel) => panel.renderId === activePanelId)
      ? { ...turn, panels: turn.panels.filter((panel) => panel.renderId !== activePanelId) }
      : turn)),
  };
}

function resolveSpeakerLabel(
  speaker: string | null,
  characters: VigilFrameProps['session']['characters'],
  supportName: string,
): string {
  const resolved = speaker ? cleanDisplayText(displaySpeakerName(speaker, characters)) : '';
  return resolved || cleanDisplayText(supportName);
}

/** Keep log rendering/following independent from capture and the page-local draft. */
export function MinimalConversation(props: VigilFrameProps) {
  const { session, support } = props;
  const fromLines = useMemo(() => (session.turnLog ? null : logFromLines(props.dialogLines)), [session.turnLog, props.dialogLines]);
  const log = fromLines ? fromLines.log : session.turnLog!;
  // The active panel prop keeps its dismiss/expiry behavior. Avoid drawing the same render twice when the log
  // also owns it; older visual responses remain attached to their turns. A panel arriving before a turn still
  // has a real inline home here.
  const activePanelId = props.panel ? session.render?.renderId : undefined;
  const shown = useMemo(() => stripActivePanel(log, activePanelId), [log, activePanelId]);
  const timeOf = useMemo(() => (fromLines ? (turn: LogTurn) => fromLines.at.get(turn.key) ?? '' : undefined), [fromLines]);
  const speakerName = useCallback(
    (speaker: string | null) => resolveSpeakerLabel(speaker, session.characters, support.name),
    [session.characters, support.name],
  );
  const liveCaption = cleanDisplayText(session.liveCaption);
  const follow = useConversationFollow(log, liveCaption, props.panel);
  const observer = observingLine(session);
  return <section className="minimalConversation" aria-label="Conversation workspace">
    <header className="minimalConversationHeader"><h1>Conversation</h1><div className="minimalLogActions"><button type="button" title="The whole conversation" onClick={props.openTranscript}>Full log</button><button type="button" onClick={props.copyTranscript}>Copy</button></div></header>
    {observer && <p className="minimalObserve" role="status">{observer}</p>}
    <div className="minimalScroller" tabIndex={0} role="region" aria-label="Conversation turns" ref={follow.scrollerRef} onScroll={follow.onScroll}>
      <div className="minimalContent" ref={follow.contentRef}>
        <ConversationLog log={shown} placement="inline" speakerName={speakerName} timeOf={timeOf} liveCaption={liveCaption} onAnswer={observer ? undefined : session.sendTypedText} />
        {props.panel && <section className="minimalPanelHome" data-panel-home="rail" aria-label="Visual response">{props.panel}</section>}
      </div>
    </div>
    {!follow.following && <footer className="minimalReadBar"><span role="status">Reading history</span><button type="button" data-action="latest" onClick={() => { follow.jumpToLatest(); follow.scrollerRef.current?.focus({ preventScroll: true }); }}>Jump to latest</button></footer>}
  </section>;
}

/** Capture admission/coalescing stays in one hook; all actual work remains session-owned. */
function useVoiceControls(session: VigilFrameProps['session'], chrome: VigilFrameProps['chrome'], readOnly: boolean) {
  const gate = vigilMicGate(session, chrome, {
    readOnlyReason: readOnly ? 'This conversation is read only. Voice controls are off.' : undefined,
  });
  const blocked = cleanDisplayText(gate.blocked);
  const pending = useRef(false);
  const mountedRef = useRef(true);
  const attemptRef = useRef(0);
  const [opening, setOpening] = useState<CaptureOpenKind | null>(null);
  const [actionError, setActionError] = useState('');
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const retry = gate.retry;
  const replying = session.phase === 'thinking' || session.phase === 'speaking';

  const runSessionAction = (action: () => void) => {
    setActionError('');
    try {
      action();
    } catch (error) {
      if (mountedRef.current) setActionError(describeVoiceFailure(error));
    }
  };

  // Manual capture is a tap to open / tap to send, not a hold gesture. Its pending permission request is cancellable
  // through stopTalking, which retires the session's in-flight capture generation (not a local pretend recording).
  const openMicrophone = async (kind: CaptureOpenKind) => {
    if (!canOpenMicrophone(kind, { pending: pending.current, readOnly, connected: session.connected, blocked, retry })) return;
    const attempt = attemptRef.current + 1;
    attemptRef.current = attempt;
    pending.current = true;
    setOpening(kind);
    setActionError('');
    try {
      await (kind === 'retry' ? session.retryMicrophone() : session.startPushToTalk());
    } catch (error) {
      if (mountedRef.current && attemptRef.current === attempt) setActionError(describeVoiceFailure(error));
    } finally {
      if (attemptRef.current === attempt) {
        pending.current = false;
        if (mountedRef.current) setOpening(null);
      }
    }
  };

  const voice = () => {
    if (blocked || pending.current) return;
    if (session.pttActive) runSessionAction(session.stopTalking);
    else void openMicrophone('talk');
  };
  const cancelCapture = () => {
    if (!readOnly) runSessionAction(session.stopTalking);
  };
  const interruptReply = () => {
    if (!readOnly && session.connected) runSessionAction(session.interrupt);
  };
  const reconnectLink = () => runSessionAction(session.reconnect);
  const hint = voiceHintText({ blocked, opening, pttActive: session.pttActive, autoMicEnabled: session.autoMicEnabled });

  return {
    blocked, opening, actionError, retry, replying, openMicrophone, voice, cancelCapture, interruptReply, reconnectLink,
    hint, notices: gate.notices, hasMicIssue: gate.hasMicIssue,
  };
}

function DockRecoveryActions({ connected, readOnly, retry, opening, hasMicIssue, reconnectLink, openMicrophone, openSettings }: {
  connected: boolean;
  readOnly: boolean;
  retry: boolean;
  opening: CaptureOpenKind | null;
  hasMicIssue: boolean;
  reconnectLink: () => void;
  openMicrophone: (kind: CaptureOpenKind) => Promise<void>;
  openSettings: () => void;
}) {
  const showVoiceSettings = connected && !readOnly && hasMicIssue;
  return <>
    {!connected && <button type="button" data-action="reconnect" onClick={reconnectLink}>Reconnect</button>}
    {retry && <button type="button" data-action="retry-microphone" disabled={opening !== null} onClick={() => void openMicrophone('retry')}>Try microphone again</button>}
    {showVoiceSettings && <button type="button" onClick={openSettings}>Voice settings</button>}
  </>;
}

function DockActiveActions({ connected, readOnly, opening, replying, cancelCapture, interruptReply }: {
  connected: boolean;
  readOnly: boolean;
  opening: CaptureOpenKind | null;
  replying: boolean;
  cancelCapture: () => void;
  interruptReply: () => void;
}) {
  const disableInterrupt = readOnly || !connected;
  return <>
    {opening && <button type="button" data-action="cancel-capture" disabled={readOnly} onClick={cancelCapture}>Cancel</button>}
    {replying && <button type="button" data-action="interrupt" disabled={disableInterrupt} onClick={interruptReply}>Stop reply</button>}
  </>;
}

function voiceActionDescribedBy(voiceHint: string, hintId: string, shownError: string, errorId: string): string | undefined {
  if (voiceHint) return hintId;
  return shownError ? errorId : undefined;
}

function DockVoiceActions({ session, readOnly, blocked, opening, retry, replying, hasMicIssue, openMicrophone, voice, cancelCapture, interruptReply, reconnectLink, voiceHint, hintId, shownError, errorId, openVoice, openOperations }: Pick<ReturnType<typeof useVoiceControls>, 'blocked' | 'opening' | 'retry' | 'replying' | 'hasMicIssue' | 'openMicrophone' | 'voice' | 'cancelCapture' | 'interruptReply' | 'reconnectLink'> & {
  session: VigilFrameProps['session'];
  readOnly: boolean;
  voiceHint: string;
  hintId: string;
  shownError: string;
  errorId: string;
  openVoice: VigilFrameProps['openVoice'];
  openOperations: VigilFrameProps['openOperations'];
}) {
  const describedBy = voiceActionDescribedBy(voiceHint, hintId, shownError, errorId);
  const openSettings = openVoice ?? openOperations;
  return <div className="minimalVoiceActions">
    <DockRecoveryActions connected={session.connected} readOnly={readOnly} retry={retry} opening={opening} hasMicIssue={hasMicIssue} reconnectLink={reconnectLink} openMicrophone={openMicrophone} openSettings={openSettings} />
    <DockActiveActions connected={session.connected} readOnly={readOnly} opening={opening} replying={replying} cancelCapture={cancelCapture} interruptReply={interruptReply} />
    <button type="button" className="minimalPrimary" data-action="voice" data-recording={session.pttActive ? 'true' : undefined} disabled={Boolean(blocked) || opening !== null} aria-describedby={describedBy} onClick={voice}>
      {voiceButtonLabel(opening, session.pttActive)}
    </button>
  </div>;
}

export function MinimalDock(props: VigilFrameProps) {
  const { session, chrome } = props;
  const readOnly = observingLine(session) !== '';
  const hintId = useId();
  const errorId = useId();
  const controls = useVoiceControls(session, chrome, readOnly);
  const sessionError = session.error ? cleanDisplayText(session.error) : '';
  const notice = resolveDockNotice(props.systemNotice, controls.notices.waking, sessionError, controls.blocked);
  const shownError = sessionError || controls.actionError;
  // When the specific link failure is already the dock's alert, do not restate it as two
  // generic offline hints. The composer keeps its unique draft fact; Talk points at the real failure.
  const offlineError = !session.connected && Boolean(sessionError);
  const voiceHint = offlineError ? '' : controls.hint;
  return <footer className="minimalDock">
    {shownError && <p id={errorId} className="minimalError" role="alert">{shownError}</p>}
    <TextComposer onSend={session.sendTypedText} connected={session.connected} readOnly={readOnly} disconnectedHint={offlineError ? 'Your draft stays on this page.' : undefined} />
    {(voiceHint || notice) && <div className="minimalVoiceInfo">{voiceHint && <p id={hintId} className="minimalVoiceHint">{voiceHint}</p>}{notice && <p className="minimalNotice" role="status">{notice}</p>}</div>}
    <DockVoiceActions session={session} readOnly={readOnly} blocked={controls.blocked} opening={controls.opening} retry={controls.retry} replying={controls.replying} hasMicIssue={controls.hasMicIssue} openMicrophone={controls.openMicrophone} voice={controls.voice} cancelCapture={controls.cancelCapture} interruptReply={controls.interruptReply} reconnectLink={controls.reconnectLink} voiceHint={voiceHint} hintId={hintId} shownError={shownError} errorId={errorId} openVoice={props.openVoice} openOperations={props.openOperations} />
  </footer>;
}

/** An ordinary voice conversation. No portrait, device, timer or gateway is started by mounting this frame. */
export function MinimalFrame(props: VigilFrameProps) {
  const { session, support } = props;
  const readOnly = observingLine(session) !== '';
  const linkState = session.connected ? 'online' : 'offline';
  const cleanedError = session.error ? cleanDisplayText(session.error) : '';
  const phaseState = (cleanedError || cleanDisplayText(props.chrome.session)).toLowerCase();
  const supportName = cleanDisplayText(support.name);
  const connectionText = connectionStatusText(session.connected, session.phase, props.chrome.presentation);
  return <section className="minimalFrame" aria-label="Vigil, minimal frame" data-presentation={props.chrome.presentation} data-link={linkState} data-phase={phaseState} data-read-only={readOnly ? 'true' : undefined}>
    <header className="minimalHeader">
      <div className="minimalIdentity"><span className="minimalBrand">Vigil</span><span className="minimalPersona">{supportName}</span></div>
      <div className="minimalConnection" role="status" data-connected={session.connected ? 'true' : 'false'}><i aria-hidden="true" />{connectionText}</div>
      <nav className="minimalNav" aria-label="Session"><button type="button" onClick={props.openMemory}>Memory</button><button type="button" onClick={props.openOperations}>Settings</button></nav>
    </header>
    <MinimalConversation {...props} />
    <MinimalDock {...props} />
  </section>;
}
