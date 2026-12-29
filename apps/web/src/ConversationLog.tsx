// The conversation log — one block per turn with the operator's
// line, the reply, a chip per action, a row per job it started and its panels drawn inline through the render
// registry. The data is the Client Core's framework-free reducer (@voidfab/vulpine-voice-client/presentation turnLog.ts);
// this file only draws it. A panel drawn here sends no receipt: the session sends one per frame when it arrives
// (useVigilSession), however many places draw it, so the Admin never counts a panel twice.
import { memo, useEffect, useMemo, useState, type CSSProperties, type FormEvent } from 'react';
import {
  jobStateWord, liveJobs, panelLive, readoutWord, type LogAction, type LogJob, type LogPanel, type LogTurn, type TurnLog,
} from '@voidfab/vulpine-voice-client/presentation';
import { askAnswerText, askButtons, askMethod, MAX_ASK_CHARS, MAX_ASK_ITEMS } from '@voidfab/vulpine-voice-ui-state';
import { cleanDisplayMultilineText, cleanDisplayText } from './displaySanitize';
import { safeWallNowMs } from './safeClock';
import { drawRender, renderTitle } from './render/registry';
import { renderKindWords } from './render/panelWords';
import { MarkdownText } from './transcriptText';
import type { PanelPlacement } from './settings';
import './conversationLog.css';

export type ConversationLogProps = {
  log: TurnLog;
  /** Where panels show: under their turn and floating (both), only here (inline), or only floating. */
  placement: PanelPlacement;
  /** A reply's speaker as the page names it (the persona's display name). */
  speakerName: (speaker: string | null) => string;
  /** A turn's clock time as the page prints it; default: its atMs as a local time. */
  timeOf?: (turn: LogTurn) => string;
  /** The live partial line (the operator is still speaking). */
  liveCaption?: string;
  /** Answers an open ask-back by tap, sending the words as a typed turn (the session's typed-text path; the
   * gateway's judge_ui_answer settles the dialog). Returns false when nothing went. Absent, asks are display-only. */
  onAnswer?: (text: string) => boolean | void;
};

/** Whether the floating panel draws: not when panels live in the conversation only. */
export function panelsFloat(placement: PanelPlacement): boolean {
  return placement !== 'inline';
}

const MAX_TIMEOUT_MS = 2_147_483_647;

const clock = (ms: number) => {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
};

const ACTION_WORDS: Record<LogAction['state'], string> = { running: 'running', ok: 'done', error: 'failed', settled: 'ended, outcome unknown' };
const ACTION_MARKS: Record<LogAction['state'], string> = { running: '◌', ok: '✓', error: '✕', settled: '—' };
const JOB_KIND_WORDS: Record<LogJob['kind'], string> = { background: 'job', herdr: 'agent', read: 'read', alarm: 'alarm' };
const DIVIDER_WHY: Record<string, string> = { rotation: 'the session rotated', close: 'after a close', switch: 'another session' };

function ownLookup(table: Readonly<Record<string, string>>, key: string, fallback = ''): string {
  return Object.hasOwn(table, key) ? table[key] ?? fallback : fallback;
}

function cleanOptionalText(value: string | null | undefined): string {
  return typeof value === 'string' && value ? cleanDisplayText(value) : '';
}

function soonestPanelExpiry(panels: readonly LogPanel[], nowMs: number, current: number | null): number | null {
  let next = current;
  for (const panel of panels) {
    const expiry = panel.expiresAtMs;
    if (expiry !== null && Number.isFinite(expiry) && expiry > nowMs && (next === null || expiry < next)) next = expiry;
  }
  return next;
}

/** The soonest panel expiry still ahead of `nowMs` (the log redraws then), or null. */
function nextExpiry(log: TurnLog, nowMs: number): number | null {
  let next: number | null = null;
  for (const turn of log.turns) {
    next = soonestPanelExpiry(turn.panels, nowMs, next);
  }
  return next;
}

/** The page's clock at this draw; one redraw is scheduled when the soonest panel's time runs out (no ticking). */
function useExpiryClock(log: TurnLog): number {
  const [, setTick] = useState(0);
  const nowMs = safeWallNowMs();
  const next = nextExpiry(log, nowMs);
  useEffect(() => {
    if (next === null) return;
    const delay = Math.min(MAX_TIMEOUT_MS, Math.max(0, next - safeWallNowMs()) + 20);
    const timer = window.setTimeout(() => setTick((tick) => tick + 1), delay);
    return () => window.clearTimeout(timer);
  }, [next]);
  return nowMs;
}

function ActionChip({ action }: { action: LogAction }) {
  const word = ownLookup(ACTION_WORDS, action.state);
  const mark = ownLookup(ACTION_MARKS, action.state);
  const label = cleanDisplayText(action.label);
  const durationSuffix = action.ms !== null ? `, ${action.ms} ms` : '';
  return <li className="clChip" data-state={action.state} data-via={action.via} aria-label={`${label}: ${word}${durationSuffix}`}>
    <span className="clChipMark" aria-hidden="true">{mark}</span>
    <span className="clChipLabel">{label}</span>
    {action.state === 'settled' && <span className="clChipState">outcome unknown</span>}
    {action.ms !== null && <span className="clChipMs">{action.ms} ms</span>}
  </li>;
}

function formatJobTime(job: LogJob, compact: boolean): string {
  return job.settledAtMs !== null && !compact ? clock(job.settledAtMs) : `since ${clock(job.startedAtMs)}`;
}

function inferredJobFlag(job: LogJob): 'true' | undefined {
  return job.inferred && job.state === 'running' ? 'true' : undefined;
}

/** A job row: under its turn with its detail and time; in the running strip (`compact`) one line, no detail. */
function JobRow({ job, compact = false }: { job: LogJob; compact?: boolean }) {
  const time = formatJobTime(job, compact);
  const label = cleanDisplayText(job.label);
  const detail = compact ? '' : cleanOptionalText(job.detail);
  const stateWord = cleanDisplayText(jobStateWord(job));
  return <li className={compact ? 'clJob clJobCompact' : 'clJob'} data-state={job.state} data-kind={job.kind} data-inferred={inferredJobFlag(job)}>
    <span className="clJobKind">{ownLookup(JOB_KIND_WORDS, job.kind)}</span>
    <span className="clJobLabel">{label}</span>
    <span className="clJobState">{stateWord}</span>
    {detail && <span className="clJobDetail">{detail}</span>}
    <time className="clJobTime">{time}</time>
  </li>;
}

function resolvePanelTitle(panel: LogPanel): string {
  const rawTitle = renderTitle(panel.frame.data);
  return cleanOptionalText(rawTitle) || cleanDisplayText(renderKindWords(panel.kind));
}

function formatPanelStatus(panel: LogPanel): string | null {
  if (panel.frame.status === 'partial') return 'updating';
  const again = panel.updates - 1;
  if (again <= 0) return null;
  return `updated ${again} ${again === 1 ? 'time' : 'times'}`;
}

function InlinePanel({ panel, placement, nowMs }: { panel: LogPanel; placement: PanelPlacement; nowMs: number }) {
  const title = resolvePanelTitle(panel);
  if (!panelLive(panel, nowMs)) {
    return <p className="clPanelNote" data-kind={panel.kind} data-expired="true">Panel “{title}”: its time ran out</p>;
  }
  if (placement === 'floating') {
    return <p className="clPanelNote" data-kind={panel.kind}>Panel “{title}”: shown floating</p>;
  }
  const status = formatPanelStatus(panel);
  return <figure className="clPanel" data-kind={panel.kind} data-status={panel.frame.status}>
    <figcaption><span className="clPanelTitle">{title}</span>{status && <span className="clPanelStatus">{status}</span>}</figcaption>
    <div className="renderBody">{drawRender(panel.frame)}</div>
  </figure>;
}

function Divider({ turn }: { turn: LogTurn }) {
  const after = turn.divider?.after ?? 'switch';
  return <li className="clDivider" data-after={after}><span className="clDividerWord">New session</span><span className="clDividerWhy">{ownLookup(DIVIDER_WHY, after)}</span></li>;
}

function resolveTurnBadge(turn: LogTurn): { text: string; kind: 'door' | 'gateway' } | null {
  if (turn.kind === 'door') return { text: 'this window', kind: 'door' };
  const word = cleanOptionalText(readoutWord(turn.readout));
  return word ? { text: word, kind: 'gateway' } : null;
}

function TurnMetaTags({ user, interrupted }: { user: LogTurn['user']; interrupted: boolean }) {
  return <>
    {user?.typed && <span className="clTag">{user.pending ? 'typed, sending' : 'typed'}</span>}
    {user?.revised && <span className="clTag">revised</span>}
    {interrupted && <span className="clTag" data-tone="cut">cut off</span>}
  </>;
}

/** The serial, the clock time, and the badges and tags a turn wears. */
function TurnMeta({ turn, serial, time }: { turn: LogTurn; serial: number; time: string }) {
  const door = turn.kind === 'door';
  const badge = resolveTurnBadge(turn);
  return <div className="clMeta">
    <span className="clSerial">{door ? 'D' : 'T'}-{String(serial).padStart(2, '0')}</span>
    <time>{cleanDisplayText(time)}</time>
    {badge && <span className="clBadge" data-badge={badge.kind}>{badge.text}</span>}
    {turn.observed && <span className="clBadge" data-badge="observed">observed</span>}
    <TurnMetaTags user={turn.user} interrupted={turn.interrupted} />
  </div>;
}

/** The answer row sits under the question in either grid (two columns wide, one column narrow). */
const ASK_ACTIONS_STYLE: CSSProperties = { gridColumn: '-2 / -1', display: 'flex', flexWrap: 'wrap', gap: '.4rem', margin: '.3rem 0 0' };

const ASK_TEXT_OPTIONS = { clean: cleanDisplayText } as const;

function AskInputForm({
  ask,
  value,
  locked,
  onValueChange,
  onSend,
}: {
  ask: NonNullable<LogTurn['ask']>;
  value: string;
  locked: boolean;
  onValueChange: (next: string) => void;
  onSend: (text: string | null) => void;
}) {
  const typed = askAnswerText(ask, { kind: 'input', value }, ASK_TEXT_OPTIONS);
  const submit = (event: FormEvent) => { event.preventDefault(); onSend(typed); };
  return <form className="clAskActions" style={ASK_ACTIONS_STYLE} onSubmit={submit}>
    <input type="text" aria-label="Your answer" maxLength={MAX_ASK_CHARS} value={value} disabled={locked} onChange={(event) => onValueChange(event.currentTarget.value)} />
    <button type="submit" disabled={locked || typed === null}>Send</button>
    <button type="button" aria-label="Answer: Cancel" disabled={locked} onClick={() => onSend(askAnswerText(ask, { kind: 'cancel' }, ASK_TEXT_OPTIONS))}>Cancel</button>
  </form>;
}

function AskButtonGroup({
  ask,
  locked,
  onSend,
}: {
  ask: NonNullable<LogTurn['ask']>;
  locked: boolean;
  onSend: (text: string | null) => void;
}) {
  const buttons = askButtons(ask, ASK_TEXT_OPTIONS);
  if (buttons.length === 0) return null;
  return <div className="clAskActions" role="group" aria-label="Answer" style={ASK_ACTIONS_STYLE}>
    {buttons.map((button, index) => <button key={`${button.cancel ? 'cancel' : 'option'}:${index}:${button.text}`} type="button" aria-label={`Answer: ${button.label}`} data-cancel={button.cancel ? 'true' : undefined} disabled={locked} onClick={() => onSend(button.text)}>{button.label}</button>)}
  </div>;
}

/** An open ask's buttons (Yes / No, one per option plus Cancel) or its field and Send. Each sends the words
 * the gateway's judge maps back onto the dialog (the shared mapping in vulpine-voice-ui-state). Every control is
 * disabled once an answer went or the log holds one. */
function AskActions({ ask, onAnswer }: { ask: NonNullable<LogTurn['ask']>; onAnswer: (text: string) => boolean | void }) {
  const [sent, setSent] = useState(false);
  const [value, setValue] = useState('');
  const locked = sent || ask.answer !== null;
  const send = (text: string | null) => {
    if (locked || text === null) return;
    if (onAnswer(text) !== false) setSent(true);
  };
  if (askMethod(ask) === 'input') {
    return <AskInputForm ask={ask} value={value} locked={locked} onValueChange={setValue} onSend={send} />;
  }
  return <AskButtonGroup ask={ask} locked={locked} onSend={send} />;
}

function formatAskOptions(options: readonly string[]): string[] {
  return options.slice(0, MAX_ASK_ITEMS).map((option) => cleanDisplayText(option).slice(0, MAX_ASK_CHARS)).filter(Boolean);
}

function formatAskAnswerLine(ask: NonNullable<LogTurn['ask']>): string {
  const cleanAnswer = cleanOptionalText(ask.answer);
  const answer = cleanAnswer ? `you: ${cleanAnswer}` : 'waiting for your answer';
  const cleanOutcome = ask.outcome ? cleanDisplayText(ask.outcome.replace(/_/g, ' ')) : '';
  if (!cleanOutcome) return answer;
  const answeredBy = cleanOptionalText(ask.answeredBy);
  const by = answeredBy ? ` by ${answeredBy}` : '';
  return `${answer} (${cleanOutcome}${by})`;
}

/** An ask-back: its question and choices, and the answer the operator gave (or that it still waits). While it is
 * open, on this client's own session, and the frame passes `onAnswer`, it is answerable by tap. An observed
 * session's ask stays display-only: Vigil holds no owner receipt for it. */
function AskBlock({ ask, observed, onAnswer }: { ask: NonNullable<LogTurn['ask']>; observed: boolean; onAnswer?: (text: string) => boolean | void }) {
  const title = cleanDisplayText(ask.title);
  const options = formatAskOptions(ask.options);
  const outcomeAttr = cleanOptionalText(ask.outcome) || 'open';
  const answerable = onAnswer !== undefined && !observed && ask.outcome === null;
  return <div className="clAsk" data-outcome={outcomeAttr}>
    <span className="clWho">Asked</span>
    <p className="clText">{title}{options.length > 0 && <span className="clAskOptions"> ({options.join(' / ')})</span>}</p>
    <p className="clAskAnswer">{formatAskAnswerLine(ask)}</p>
    {answerable && <AskActions key={`${ask.method}:${title}`} ask={ask} onAnswer={onAnswer} />}
  </div>;
}

type TurnBlockProps = {
  turn: LogTurn; serial: number; jobs: LogJob[]; placement: PanelPlacement; nowMs: number;
  speakerName: (speaker: string | null) => string; timeOf: (turn: LogTurn) => string;
  onAnswer?: (text: string) => boolean | void;
};

/** Which of a turn's panels are still within their ttl (a block redraws when one runs out, not on every draw). */
const liveMask = (props: TurnBlockProps) => props.turn.panels.map((panel) => (panelLive(panel, props.nowMs) ? '1' : '0')).join('');
const sameJobs = (a: LogJob[], b: LogJob[]) => a.length === b.length && a.every((job, index) => job === b[index]);
const sameTurnIdentity = (a: TurnBlockProps, b: TurnBlockProps) => a.turn === b.turn && a.serial === b.serial && a.placement === b.placement;
const sameTurnCallbacks = (a: TurnBlockProps, b: TurnBlockProps) => a.speakerName === b.speakerName && a.timeOf === b.timeOf && a.onAnswer === b.onAnswer;
const sameTurnBlockProps = (a: TurnBlockProps, b: TurnBlockProps) => sameTurnIdentity(a, b) && sameTurnCallbacks(a, b) && sameJobs(a.jobs, b.jobs) && liveMask(a) === liveMask(b);

function TurnUserLine({ user, observed }: { user: LogTurn['user']; observed: boolean }) {
  if (!user) return null;
  const userText = user.lines.map((line) => cleanDisplayMultilineText(line)).filter(Boolean).join(' ');
  return <div className={`clLine clUser speakerLine${observed ? ' observed' : ''}`}>
    <span className="clWho">You</span>
    <p className="clText">{userText}</p>
  </div>;
}

function TurnActionsList({ actions }: { actions: readonly LogAction[] }) {
  if (actions.length === 0) return null;
  return <ul className="clChips" aria-label="Actions">{actions.map((action) => <ActionChip key={action.key} action={action} />)}</ul>;
}

function TurnReplyLine({ reply, replyDone, speaker, observed }: { reply: string; replyDone: boolean; speaker: string; observed: boolean }) {
  if (!reply) return null;
  return <div className={`clLine clReply speakerLine${observed ? ' observed' : ''}`} data-done={replyDone ? 'true' : 'false'}>
    <span className="clWho">{speaker}</span>
    <div className="clText textCol"><MarkdownText text={reply} /></div>
  </div>;
}

function TurnJobsList({ jobs }: { jobs: readonly LogJob[] }) {
  if (jobs.length === 0) return null;
  return <ul className="clJobs" aria-label="Jobs">{jobs.map((job) => <JobRow key={job.key} job={job} />)}</ul>;
}

function TurnPanelsList({ panels, placement, nowMs }: { panels: readonly LogPanel[]; placement: PanelPlacement; nowMs: number }) {
  if (panels.length === 0) return null;
  return <div className="clPanels">{panels.map((panel) => <InlinePanel key={panel.renderId} panel={panel} placement={placement} nowMs={nowMs} />)}</div>;
}

function TurnErrorLine({ error }: { error: LogTurn['error'] }) {
  if (!error) return null;
  return <p className="clError" role="note"><span className="clWho">Error</span> {cleanDisplayText(error.message)}</p>;
}

function resolveDoorNote(turn: LogTurn): string {
  return turn.kind === 'door' ? cleanOptionalText(turn.actions[0]?.note) : '';
}

/** A block redraws only when its turn, its jobs, its serial, the placement, the names or a panel's ttl changed: a
 * streaming reply redraws its own turn, not the log. */
const TurnBlock = memo(function TurnBlock({ turn, serial, jobs, placement, nowMs, speakerName, timeOf, onAnswer }: TurnBlockProps) {
  if (turn.kind === 'session') return <Divider turn={turn} />;
  const reply = cleanDisplayMultilineText(turn.reply);
  const note = resolveDoorNote(turn);
  const speaker = reply ? cleanDisplayText(speakerName(turn.speaker)) : '';
  return <li className="clTurn" data-kind={turn.kind} data-readout={turn.readout ?? undefined} data-observed={turn.observed ? 'true' : undefined} data-interrupted={turn.interrupted ? 'true' : undefined}>
    <TurnMeta turn={turn} serial={serial} time={timeOf(turn)} />
    <TurnUserLine user={turn.user} observed={turn.observed} />
    {turn.ask && <AskBlock ask={turn.ask} observed={turn.observed} onAnswer={onAnswer} />}
    <TurnActionsList actions={turn.actions} />
    {note && <p className="clNote">{note}</p>}
    <TurnReplyLine reply={reply} replyDone={turn.replyDone} speaker={speaker} observed={turn.observed} />
    <TurnJobsList jobs={jobs} />
    <TurnPanelsList panels={turn.panels} placement={placement} nowMs={nowMs} />
    <TurnErrorLine error={turn.error} />
  </li>;
}, sameTurnBlockProps);

const NO_JOBS: LogJob[] = [];
const turnClock = (turn: LogTurn) => clock(turn.atMs);

function groupJobsByTurn(jobs: readonly LogJob[]): Map<string, LogJob[]> {
  const byTurn = new Map<string, LogJob[]>();
  for (const job of jobs) {
    if (!job.turnKey) continue;
    const list = byTurn.get(job.turnKey);
    if (list) list.push(job);
    else byTurn.set(job.turnKey, [job]);
  }
  return byTurn;
}

function numberLogTurns(turns: readonly LogTurn[], dropped: number): Array<{ turn: LogTurn; serial: number }> {
  let serial = dropped;
  return turns.map((turn) => {
    if (turn.kind !== 'session') serial += 1;
    return { turn, serial };
  });
}

function RunningJobsStrip({ jobs }: { jobs: readonly LogJob[] }) {
  if (jobs.length === 0) return null;
  return <section className="clRunning" aria-label="Running jobs">
    <h3>Running</h3>
    <ul className="clJobs">{jobs.map((job) => <JobRow key={job.key} job={job} compact />)}</ul>
  </section>;
}

function ConversationLogDropped({ dropped }: { dropped: number }) {
  if (dropped <= 0) return null;
  return <li className="clDropped">{dropped} earlier {dropped === 1 ? 'turn is' : 'turns are'} no longer kept</li>;
}

function ConversationLogTail({ ended, liveCaption, empty }: { ended: TurnLog['ended']; liveCaption: string; empty: boolean }) {
  return <>
    {ended && <li className="clEnd">Session ended at {clock(ended.atMs)}</li>}
    {liveCaption && <li className="clLine clUser clLive speakerLine live"><span className="clWho">You</span><p className="clText">{liveCaption}</p></li>}
    {empty && <li className="drawerEmpty">Nothing said yet.</li>}
  </>;
}

/** The log: the jobs still running at the top, then every turn, oldest first. */
export function ConversationLog({ log, placement, speakerName, timeOf, liveCaption = '', onAnswer }: ConversationLogProps) {
  const nowMs = useExpiryClock(log);
  const live = useMemo(() => liveJobs(log), [log]);
  const jobsByTurn = useMemo(() => groupJobsByTurn(log.jobs), [log.jobs]);
  const numberedTurns = useMemo(() => numberLogTurns(log.turns, log.dropped), [log.turns, log.dropped]);
  const timeOfTurn = timeOf ?? turnClock;
  const cleanLiveCaption = cleanDisplayText(liveCaption);
  const empty = log.turns.length === 0 && !cleanLiveCaption;
  return <>
    <RunningJobsStrip jobs={live} />
    <ol className="clLog" aria-label="Conversation">
      <ConversationLogDropped dropped={log.dropped} />
      {numberedTurns.map(({ turn, serial }) => (
        <TurnBlock key={turn.key} turn={turn} serial={serial} jobs={jobsByTurn.get(turn.key) ?? NO_JOBS} placement={placement} nowMs={nowMs} speakerName={speakerName} timeOf={timeOfTurn} onAnswer={onAnswer} />
      ))}
      <ConversationLogTail ended={log.ended} liveCaption={cleanLiveCaption} empty={empty} />
    </ol>
  </>;
}
