// Operations → Session's options: Observe (follow another live session read only,
// text only; the session picker from the gateway's `list_sessions`, else an id or the gateway's pick) and Panel
// (any sample render on this page, so every kind the render panel draws is one click away). Observe's
// apply binds again in place (the session rebuilds its Client Core); the page does not reload. Panel
// also carries "Panels" (in the conversation / floating / both) and "Panel look" (graphite / field kit / porcelain).
// And "Open on a show", the switch that lets a new panel open the closed conversation log.
import { useEffect, useState } from 'react';
import type { BrainContextEvent, DirectVerbRow, LiveSessionRow } from '@voidfab/vulpine-voice-client';
import { cleanDisplayText } from '../../displaySanitize';
import { safeWallNowMs } from '../../safeClock';
import { replyNoticeLine } from '../../session/replyNotice';
import { openOnShowLine } from '../../render/openOnShow';
import { SAMPLE_RENDERS } from '../../render/samples';
import { RENDERERS, VIGIL_RENDER_KINDS } from '../../render/registry';
import type { VigilSession } from '../../session/useVigilSession';
import { DEFAULT_PANELS, observeSwitchOf, PANEL_LOOKS, type ObserveChoice, type PanelLook, type PanelPlacement, type PanelsChoice } from '../../settings';
import type { VigilOptions } from '../vigilOptions';
import { RoomSection } from './ParityOptions';
import { MoreOptions } from '../MoreOptions';

type ObserveSession = Pick<VigilSession, 'observeSwitch' | 'observing' | 'liveSessions' | 'listSessions' | 'sessionId' | 'connected'>;

function safeInvoke(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // REASON: isolate throwing caller callbacks from drawer button handlers
  }
}

function invokeReplyNotice(setReplyNotice: VigilSession['setReplyNotice'], on: boolean): void {
  try {
    void Promise.resolve(setReplyNotice(on)).catch(() => {
      // REASON: browser notification toggle failures are surfaced via session state, not unhandled rejections
    });
  } catch {
    // REASON: isolate throwing toggle callbacks from drawer checkbox handlers
  }
}

function safeNonNegativeCount(value: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function normalizeObserveChoice(choice: ObserveChoice | null | undefined): ObserveChoice {
  return {
    on: Boolean(choice?.on),
    sessionId: typeof choice?.sessionId === 'string' ? choice.sessionId : '',
  };
}

function normalizeObserveRows(session: Pick<ObserveSession, 'liveSessions'>): readonly LiveSessionRow[] {
  const raw = session.liveSessions?.sessions;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((row): row is LiveSessionRow => Boolean(row && typeof row.sessionId === 'string'))
    .sort((a, b) => Number(Boolean(b.observable)) - Number(Boolean(a.observable)));
}

function observeListNote(session: Pick<ObserveSession, 'listSessions' | 'connected'>): string {
  try {
    if (session.listSessions()) return 'Asked the gateway for its live sessions.';
  } catch {
    // REASON: report list_sessions invocation failure inline instead of crashing the drawer
    return 'Could not ask the gateway for its live sessions.';
  }
  return session.connected
    ? 'This gateway does not offer list_sessions: type an id, or leave it empty for the gateway\'s pick.'
    : 'No link: connect first.';
}

/** A live session's option words: its id, its frontend and phase; Vigil's own marked. */
export function sessionOptionLabel(row: LiveSessionRow, own: string | null): string {
  const id = cleanDisplayText(row.sessionId) || 'session';
  const kind = row.kind ? cleanDisplayText(row.kind) : '';
  const role = row.role ? cleanDisplayText(row.role) : '';
  const frontend = [kind, role].filter(Boolean).join(' ') || 'frontend not declared';
  const phase = cleanDisplayText(row.phase) || 'unknown';
  const mark = row.sessionId === own ? ' (this page)' : row.observable ? '' : ' (a ui: not observable)';
  return `${id} · ${frontend} · ${phase}${mark}`;
}

/** What the page is doing now: bound as an observer (of whom), or bound as itself. */
export function observeStatus(session: Pick<VigilSession, 'observeSwitch' | 'observing'>): string {
  if (session.observeSwitch === null) return 'Not observing: Vigil binds as itself (voice both ways).';
  const asked = session.observeSwitch === true ? 'the gateway\'s pick' : cleanDisplayText(session.observeSwitch) || 'the gateway\'s pick';
  const observing = session.observing ? cleanDisplayText(session.observing) : '';
  return session.observing
    ? `Observing ${observing ? `${observing} ` : ''}· read only (asked for ${asked}).`
    : `Bound as an observer (text only), asking for ${asked}; nothing observed yet.`;
}

function ObservePickerRow({
  rows,
  own,
  draft,
  onPick,
  onList,
}: {
  rows: readonly LiveSessionRow[];
  own: string | null;
  draft: ObserveChoice;
  onPick: (sessionId: string) => void;
  onList: () => void;
}) {
  const selected = rows.some((row) => row.sessionId === draft.sessionId) ? draft.sessionId : '';
  const emptyOption = rows.length > 0 ? 'the gateway picks (the sole live session)' : 'list the sessions, or type an id';
  return <div className="opsModel optionObserve">
    <label htmlFor="vigil-observe-pick"><span>Session</span></label>
    <select id="vigil-observe-pick" value={selected} disabled={!draft.on} onChange={(event) => onPick(event.target.value)}>
      <option value="">{emptyOption}</option>
      {rows.map((row, index) => <option key={`${row.sessionId}-${index}`} value={row.sessionId} disabled={!row.observable || row.sessionId === own}>{sessionOptionLabel(row, own)}</option>)}
    </select>
    <button type="button" onClick={onList}>list sessions</button>
  </div>;
}

function ObserveSection({ options, session }: { options: VigilOptions; session: ObserveSession }) {
  const stored = normalizeObserveChoice(options.settings.observe);
  const [draft, setDraft] = useState<ObserveChoice>(stored);
  useEffect(() => setDraft(stored), [stored.on, stored.sessionId]);
  const [listNote, setListNote] = useState('');
  const rows = normalizeObserveRows(session);
  const own = session.liveSessions?.ownSession ?? (session.sessionId || null);
  const unchanged = observeSwitchOf(draft) === session.observeSwitch;
  const apply = () => safeInvoke(() => options.applyObserve(draft));
  return <section className="operationsSection vigilOptions" data-options="observe">
    <h3>Observe</h3>
    <label className="opsToggle"><input id="vigil-observe-on" type="checkbox" checked={draft.on} onChange={(event) => setDraft({ ...draft, on: event.target.checked })} /> follow another session (read only, text only: the mic stays off)</label>
    <ObservePickerRow
      rows={rows}
      own={own}
      draft={draft}
      onPick={(sessionId) => setDraft({ ...draft, sessionId })}
      onList={() => setListNote(observeListNote(session))}
    />
    <div className="opsModel optionObserve">
      <label htmlFor="vigil-observe-id"><span>Session id</span></label>
      <input id="vigil-observe-id" type="text" value={draft.sessionId} maxLength={64} disabled={!draft.on} placeholder="empty: the gateway picks" spellCheck={false} autoComplete="off" onChange={(event) => setDraft({ ...draft, sessionId: event.target.value })} />
      <button type="button" disabled={unchanged} title={unchanged ? 'This is how the page is bound now.' : 'Binds again with the other hello; the page does not reload.'} onClick={apply}>apply</button>
    </div>
    {listNote && <p className="operationsHint" data-line="observe-list">{listNote}</p>}
    <p className="operationsHint" data-line="observe-status">{observeStatus(session)}</p>
    <p className="operationsHint">The observed session&apos;s lines join the transcript marked ◦; what you type still goes to this page&apos;s own session, and its dialogs cannot be answered here. Remembered; <code>?observe</code> or <code>?observe=&lt;id&gt;</code> wins for one load.</p>
  </section>;
}

/** A sample's option words: its kind, marked when this page does not declare it to the gateway or draws no renderer for it. */
export function sampleLabel(kind: string): string {
  const cleanKind = typeof kind === 'string' ? cleanDisplayText(kind) : '';
  if (typeof kind !== 'string' || !Object.hasOwn(RENDERERS, kind)) return `${cleanKind} (unknown kind: the fallback card)`;
  return VIGIL_RENDER_KINDS.some((k) => k === kind) ? cleanKind : `${cleanKind} (drawn, not declared to the gateway)`;
}

/** The placement choices' words, in the order the control shows them. */
const PLACEMENT_LABELS: Record<PanelPlacement, string> = { inline: 'in the conversation', floating: 'floating', both: 'both' };
const PANEL_LOOK_LABELS: Record<PanelLook, string> = { graphite: 'graphite', 'field-kit': 'field kit', porcelain: 'porcelain' };
const PLACEMENT_ORDER: readonly PanelPlacement[] = ['inline', 'floating', 'both'];

function resolvePanelsChoice(panels: PanelsChoice | null | undefined): PanelsChoice {
  const placement: PanelPlacement = panels && Object.hasOwn(PLACEMENT_LABELS, panels.placement)
    ? panels.placement
    : DEFAULT_PANELS.placement;
  const look: PanelLook = panels && Object.hasOwn(PANEL_LOOK_LABELS, panels.look)
    ? panels.look
    : DEFAULT_PANELS.look;
  return { placement, look };
}

/** What the placement does, in a line under the control. */
export function placementHint(placement: PanelPlacement): string {
  if (placement === 'inline') return 'Panels draw under their turn in the conversation log only; no floating panel.';
  // Where it floats is the frame's panel home (src/frame/registry.tsx), inline on Eros and Minimal
  if (placement === 'floating') return 'Panels show in the frame\'s panel home (clear of its keys and portraits); the log names each one under its turn.';
  return 'Panels draw under their turn in the conversation log, and the newest also shows in the frame\'s panel home.';
}

/** Session → Panel → Open on a show: on by default; off leaves a closed log closed on a new panel. */
export function OpenOnShowSwitch({ options }: { options: Pick<VigilOptions, 'settings' | 'update'> }) {
  const on = options.settings.openOnShow !== false;
  return <>
    <label className="opsToggle optionOpenOnShow"><input id="vigil-open-on-show" type="checkbox" checked={on} onChange={(event) => safeInvoke(() => options.update('openOnShow', event.target.checked))} /> Open on a show</label>
    <p className="operationsHint" data-line="open-on-show">{openOnShowLine(on)} <code>?openOnShow=0</code> turns it off for one load.</p>
  </>;
}

/** Panels (where a panel shows) and Panel look, remembered in this browser and mirrored by the URL. */
function PanelChoices({ options }: { options: VigilOptions }) {
  const panels = resolvePanelsChoice(options.settings.panels);
  const choose = (next: Partial<PanelsChoice>) => safeInvoke(() => options.update('panels', { ...panels, ...next }));
  return <>
    <div className="opsModel optionPanels" role="radiogroup" aria-label="Panels">
      <span>Panels</span>
      <div className="moodChips">
        {PLACEMENT_ORDER.map((placement) => <button key={placement} type="button" role="radio" aria-checked={panels.placement === placement} className={panels.placement === placement ? 'armed' : ''} onClick={() => choose({ placement })}>{PLACEMENT_LABELS[placement]}</button>)}
      </div>
    </div>
    <p className="operationsHint" data-line="panels-placement">{placementHint(panels.placement)}</p>
  </>;
}

/** Panel's set-once choices, behind its "more" key: the look and Open on a show. */
function PanelLookChoices({ options }: { options: VigilOptions }) {
  const panels = resolvePanelsChoice(options.settings.panels);
  return <>
    <OpenOnShowSwitch options={options} />
    <div className="opsModel optionPanels" role="radiogroup" aria-label="Panel look">
      <span>Panel look</span>
      <div className="moodChips">
        {PANEL_LOOKS.map((look) => <button key={look} type="button" role="radio" aria-checked={panels.look === look} className={panels.look === look ? 'armed' : ''} onClick={() => safeInvoke(() => options.update('panels', { ...panels, look }))}>{PANEL_LOOK_LABELS[look]}</button>)}
      </div>
    </div>
  </>;
}

function PanelSection({ session, onShown, options }: { session: Pick<VigilSession, 'showRender' | 'render' | 'dismissRender'>; onShown: () => void; options: VigilOptions }) {
  const [kind, setKind] = useState(SAMPLE_RENDERS[0]?.kind ?? '');
  const show = () => {
    const sample = SAMPLE_RENDERS.find((frame) => frame.kind === kind);
    if (!sample) return;
    // a fresh id each press, so a second press of one kind redraws it after a dismiss
    try {
      session.showRender({ ...sample, renderId: `${sample.renderId}-${safeWallNowMs().toString(36)}` });
    } catch {
      // REASON: keep Operations open if the local sample renderer callback throws
      return;
    }
    safeInvoke(onShown);
  };
  return <section className="operationsSection vigilOptions" data-options="panel">
    <h3>Panel</h3>
    <PanelChoices options={options} />
    <div className="operationsActions">
      <button type="button" disabled={!session.render} title={session.render ? undefined : 'No panel is showing.'} onClick={() => safeInvoke(session.dismissRender)}>dismiss panel</button>
    </div>
    <MoreOptions id="ops-more-panel" holds="look, open on a show, samples">
      <PanelLookChoices options={options} />
      <div className="opsModel optionPanel">
        <label htmlFor="vigil-panel-sample"><span>Sample</span></label>
        <select id="vigil-panel-sample" value={kind} onChange={(event) => setKind(event.target.value)}>
          {SAMPLE_RENDERS.map((frame) => <option key={frame.kind} value={frame.kind}>{sampleLabel(frame.kind)}</option>)}
        </select>
      </div>
      <div className="operationsActions">
        <button type="button" onClick={show}>show sample</button>
      </div>
      <p className="operationsHint">Shows the sample on this page only (Operations closes so you see it); nothing goes to the gateway and no receipt is sent. The gateway&apos;s own renders still replace it.</p>
    </MoreOptions>
  </section>;
}

/** When a closed verb listens, in the drawer's words. */
export function verbListens(verb: DirectVerbRow): string {
  const when = cleanDisplayText(verb.when);
  if (verb.enabled === 'off') return `off (${when})`;
  return verb.enabled === 'on' && when === 'always' ? 'always' : when;
}

function directVerbUsesSuffix(uses30d: number): string {
  return typeof uses30d === 'number' && Number.isFinite(uses30d) && uses30d > 0
    ? ` · ${Math.trunc(uses30d)} in 30 days`
    : '';
}

/** The gateway's closed verbs, read only: the rows it sent at bind (the Admin's Direct verbs card). */
export function DirectVerbsSection({ verbs }: { verbs: DirectVerbRow[] | null }) {
  const rows = Array.isArray(verbs) ? verbs.filter((verb): verb is DirectVerbRow => Boolean(verb && typeof verb.id === 'string')) : null;
  return <section className="operationsSection vigilOptions" data-options="direct-verbs">
    <h3>Direct verbs</h3>
    <p className="operationsHint">Said after the wake, these run in the gateway itself, with no brain turn.</p>
    {/* a stand-in session (the showcase's, a test's) may carry none: the same line as an older gateway's */}
    {!rows
      ? <p className="operationsHint" data-line="direct-verbs-none">Not sent yet: the gateway sends them when the session binds (an older gateway sends none).</p>
      : <ul className="directVerbs" data-line="direct-verbs">
        {rows.map((verb, index) => {
          const id = cleanDisplayText(verb.id);
          const rawPhrases = Array.isArray(verb.phrases) ? verb.phrases : [];
          const phrases = rawPhrases.filter((phrase): phrase is string => typeof phrase === 'string').map((phrase) => cleanDisplayText(phrase)).filter(Boolean);
          const what = cleanDisplayText(verb.what);
          return <li key={`${verb.id}-${index}`} data-direct-verb={id}>
            <strong>{phrases.map((phrase) => `“${phrase}”`).join(' · ')}</strong>
            <span> · {what} · {verbListens(verb)}{directVerbUsesSuffix(verb.uses30d)}</span>
          </li>;
        })}
      </ul>}
  </section>;
}

/** A count as the line reads it: 312, 2.1k, 256k, 1.2M. */
function compactCount(n: number): string {
  const safe = safeNonNegativeCount(n);
  const cut = (value: number) => (value >= 100 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, ''));
  if (safe >= 1_000_000) return `${cut(safe / 1_000_000)}M`;
  if (safe >= 1_000) return `${cut(safe / 1_000)}k`;
  return String(Math.round(safe));
}

/** "41.3k of 256k (16%) · last turn: in 2.1k, out 312, cached 38.9k". */
export function brainContextLine(context: BrainContextEvent | null): string {
  if (!context) return 'No turn yet on this session (an older gateway sends none).';
  const used = safeNonNegativeCount(context.contextUsed);
  const limit = typeof context.contextLimit === 'number' && Number.isFinite(context.contextLimit) && context.contextLimit > 0
    ? context.contextLimit
    : null;
  const size = limit
    ? `${compactCount(used)} of ${compactCount(limit)} (${Math.round((used / limit) * 100)}%)`
    : `${compactCount(used)} (window not reported)`;
  return `${size} · last turn: in ${compactCount(context.input)}, out ${compactCount(context.output)}, cached ${compactCount(context.cached)}`;
}

/** The session's brain context after its last turn, one compact line (the gateway's `brain_context`). */
export function BrainContextSection({ context }: { context: BrainContextEvent | null }) {
  return <section className="operationsSection vigilOptions" data-options="brain-context">
    <h3>Brain context</h3>
    <p className="operationsHint" data-line="brain-context">{brainContextLine(context)}</p>
  </section>;
}

/** Session → Notify: a notification when a reply was cut off by a lost link. Off by default. */
export function ReplyNoticeSection({ session }: { session: Pick<VigilSession, 'replyNotice' | 'setReplyNotice'> }) {
  const line = replyNoticeLine(session.replyNotice.state);
  return <section className="operationsSection vigilOptions" data-options="reply-notice">
    <h3>Notify</h3>
    <label className="opsToggle optionReplyNotice"><input id="vigil-reply-notice" type="checkbox" checked={session.replyNotice.on} onChange={(event) => invokeReplyNotice(session.setReplyNotice, event.target.checked)} /> Notify when a reply is waiting</label>
    {line === null ? null : <p className="operationsHint" data-line="reply-notice">{line}</p>}
  </section>;
}

/** Session's option sections, after Session and before the plugin cards. */
export function SessionOptions({ options, session, onShown }: { options: VigilOptions; session: ObserveSession & Pick<VigilSession, 'showRender' | 'render' | 'dismissRender' | 'room' | 'directVerbs' | 'brainContext' | 'replyNotice' | 'setReplyNotice'>; onShown: () => void }) {
  // The panel and the brain context in view; the room, observe and the verb list (set once, or
  // read now and then) behind one "more" key
  return <>
    <PanelSection session={session} onShown={onShown} options={options} />
    <BrainContextSection context={session.brainContext} />
    <section className="operationsSection opsMoreSection" data-options="session-more">
      <h3>More</h3>
      <MoreOptions id="ops-more-session" holds="room, observe, direct verbs, notify">
        <RoomSection options={options} session={session} />
        <ReplyNoticeSection session={session} />
        <ObserveSection options={options} session={session} />
        <DirectVerbsSection verbs={session.directVerbs} />
      </MoreOptions>
    </section>
  </>;
}
