import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { VOICE_PLUGIN_IDS, type PluginReadings, type VoicePluginId } from '@voidfab/vulpine-voice-client/presentation';
import { DiagnosticEntryRows } from '@voidfab/vulpine-voice-ui';
import { describeVoiceChrome } from '@voidfab/vulpine-voice-ui-state';
import { canConfirmDeviceChoice, deviceChoiceLifecycle, resolveSelectableChoice } from '../deviceSelection';
import { VIGIL_FRAMES, isVigilFrameChoice } from '../frame/registry';
import { observingLine } from '../frame/parts';
import type { WorkspaceControls } from '../frame/types';
import { ModelDropdown, modelWord } from '../ModelDropdown';
import { MAX_INPUT_CHANNEL } from '../session/micChoice';
import type { VigilSession } from '../session/useVigilSession';
import { useModalScope } from '../useModalScope';
import { vigilMicGate, type VoiceChrome } from '../voiceChrome';
import { EffectUiMount } from '../ui';
import { DiagnosticsSummaryCard } from './DiagnosticsSummaryCard';
import type { OperationsPanelProps } from './OperationsPanel';
import {
  OPERATIONS_TABS,
  clampInputChannel,
  clampLevelPercent,
  cleanText,
  formatBargeInLevel,
  formatClock,
  formatDefaultMicOption,
  listMicDeviceOptions,
  nextTabForKey,
  ownPluginReading,
  parseInputChannel,
  personaWord,
  resolveInitialTab,
  safePluginTone,
  sanitizeDiagnostics,
  type OperationsTab,
} from './operationsShared';
import { DiagnosticsOptions } from './sections/DiagnosticsOptions';
import { HardpointTransitionSection } from './sections/HardpointTransitionSection';
import { VoicePicker } from './sections/ParityOptions';
import { SessionOptions } from './sections/SessionOptions';
import './MinimalSettingsPanel.css';

const TAB_LABELS: Record<OperationsTab, string> = { look: 'Appearance', voice: 'Voice', session: 'Session', diagnostics: 'Advanced' };
const READ_ONLY = 'This conversation is read only. Voice and session changes are off here.';
type MicActionKind = 'talk' | 'retry';

function SettingsSection({ title, children }: { title: string; children: ReactNode }) {
  return <section className="minimalSettingsSection"><h3>{title}</h3>{children}</section>;
}

function WorkspaceAppearanceFields({ id, workspace }: { id: string; workspace: WorkspaceControls }) {
  const mode = workspace.mode === 'plate' ? 'plate' : 'screen';
  return <>
    <label className="minimalSettingsField" htmlFor={`${id}-mode`}><span>Color mode</span>
      <select id={`${id}-mode`} value={mode} onChange={(event) => {
        const next = event.target.value;
        if (next === 'screen' || next === 'plate') workspace.setMode(next);
      }}><option value="screen">Screen</option><option value="plate">Plate</option></select>
    </label>
    <label className="minimalSettingsCheck" htmlFor={`${id}-assistant`}><input id={`${id}-assistant`} type="checkbox" checked={workspace.panels.assistant} onChange={(event) => workspace.setPanelVisible('assistant', event.target.checked)} /><span>Show assistant profile</span></label>
    <label className="minimalSettingsCheck" htmlFor={`${id}-user`}><input id={`${id}-user`} type="checkbox" checked={workspace.panels.user} onChange={(event) => workspace.setPanelVisible('user', event.target.checked)} /><span>Show your camera profile</span></label>
    <p className="minimalSettingsHint">Profiles can be shown independently. Hiding a camera profile stops its preview; hiding the assistant releases its avatar.</p>
  </>;
}

function AppearanceSettings(props: OperationsPanelProps) {
  const id = useId();
  const eros = props.activeFrame === 'eros';
  const workspace = eros ? props.workspace : undefined;
  const frameChoice = isVigilFrameChoice(props.frameChoice) ? props.frameChoice : 'auto';
  return <><SettingsSection title="Appearance">
    <p className="minimalSettingsIntro">{eros ? 'A conversation workspace with paired assistant and camera profiles.' : 'A quiet space for your conversation.'}</p>
    <label className="minimalSettingsField" htmlFor="minimal-settings-style"><span>Style</span>
      <select id="minimal-settings-style" value={frameChoice} onChange={(event) => {
        const choice = event.target.value;
        if (isVigilFrameChoice(choice)) props.onChooseFrame(choice);
      }}>
        <option value="auto">Auto</option>
        <option value="eros">Eros</option>
        <option value="minimal">Minimal</option>
        <optgroup label="Other styles">
          {VIGIL_FRAMES.filter((frame) => frame.id !== 'eros' && frame.id !== 'minimal').map((frame) => <option key={frame.id} value={frame.id}>{cleanText(frame.label)}</option>)}
        </optgroup>
      </select>
    </label>
    <p className="minimalSettingsHint">Auto uses Eros on every screen. Your choice is remembered in this browser.</p>
    <p className="minimalSettingsHint">{eros ? 'Eros keeps the conversation central, with optional avatar, camera and visual response panels.' : 'Minimal keeps the focus on text and voice, without portraits or visual effects. Other styles keep their own appearance settings.'}</p>
    {workspace && <WorkspaceAppearanceFields id={id} workspace={workspace} />}
  </SettingsSection>
  {workspace && <>
    <SettingsSection title="Assistant profile">{workspace.profiles.assistant}</SettingsSection>
    <SettingsSection title="Your camera profile">{workspace.profiles.user}</SettingsSection>
  </>}
  </>;
}

function MicrophoneChoices({ session, readOnly }: { session: VigilSession; readOnly: boolean }) {
  const choice = session.micChoice;
  const choiceLabel = cleanText(choice.deviceLabel);
  const known = choice.deviceId !== '' && canConfirmDeviceChoice(session.micDevices, 'audioinput', choice.deviceId);
  const lifecycle = deviceChoiceLifecycle({
    devices: session.micDevices,
    kind: 'audioinput',
    selectedDeviceId: choice.deviceId,
  });
  const level = clampLevelPercent(session.inputLevel);
  const channelValue = clampInputChannel(choice.inputChannel, MAX_INPUT_CHANNEL);
  const deviceOptions = listMicDeviceOptions(session.micDevices, 'Input');
  return <>
    <div className="minimalSettingsMeter" role="meter" aria-label="Microphone input level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={level}><span style={{ width: `${level}%` }} /></div>
    <fieldset className="minimalSettingsFields" disabled={readOnly} aria-label="Microphone input" data-device-lifecycle={lifecycle.phase}>
      <label className="minimalSettingsField" htmlFor="vigil-mic-device"><span>Input device</span>
        <select id="vigil-mic-device" value={known ? choice.deviceId : ''} onFocus={() => { if (!readOnly) void session.refreshMicDevices(); }} onChange={(event) => {
          if (readOnly) return;
          const picked = resolveSelectableChoice(session.micDevices, 'audioinput', event.target.value);
          if (picked) session.chooseMic({ ...choice, ...picked });
        }}>
          <option value="">{formatDefaultMicOption(known, choiceLabel, 'System default')}</option>
          {deviceOptions.map((option) => <option key={option.id} value={option.id} disabled={option.disabled}>{option.label}</option>)}
        </select>
      </label>
      <label className="minimalSettingsField" htmlFor="vigil-mic-channel"><span>Input channel</span>
        <input id="vigil-mic-channel" type="number" min={1} max={MAX_INPUT_CHANNEL} step={1} value={channelValue} onChange={(event) => {
          if (readOnly) return;
          const channel = parseInputChannel(event.target.value, MAX_INPUT_CHANNEL);
          if (channel !== null) session.chooseMic({ ...choice, inputChannel: channel });
        }} />
      </label>
      <label className="minimalSettingsCheck"><input id="vigil-mic-raw" type="checkbox" checked={choice.rawCapture} onChange={(event) => { if (!readOnly) session.chooseMic({ ...choice, rawCapture: event.target.checked }); }} /><span>Raw capture<small>No echo cancellation, noise suppression or automatic gain.</small></span></label>
    </fieldset>
    <p className="minimalSettingsHint">Device choices stay in this browser. When listening, the level above should move as you speak.</p>
  </>;
}

function canOpenMicAction(
  kind: MicActionKind,
  gate: { pending: boolean; readOnly: boolean; connected: boolean; blocked: string; retry: boolean },
): boolean {
  if (gate.pending || gate.readOnly || !gate.connected) return false;
  return kind === 'talk' ? !gate.blocked : gate.retry;
}

function invokeMicAction(kind: MicActionKind, session: Pick<VigilSession, 'startPushToTalk' | 'retryMicrophone'>): Promise<void> {
  return kind === 'retry' ? session.retryMicrophone() : session.startPushToTalk();
}

function formatMicError(failure: unknown): string {
  return cleanText(failure instanceof Error ? failure.message : String(failure));
}

/** Permission requests can outlive a press. Coalesce them here; capture and cancellation remain session-owned. */
function useMicrophoneActions(session: VigilSession, chrome: VoiceChrome, readOnly: boolean) {
  const pending = useRef(false);
  const mounted = useRef(true);
  const [opening, setOpening] = useState<MicActionKind | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const gate = vigilMicGate(session, chrome, { readOnlyReason: readOnly ? READ_ONLY : undefined });
  const blocked = cleanText(gate.blocked);
  const wireReason = cleanText(gate.wireReason);
  const retry = gate.retry;
  const open = async (kind: MicActionKind) => {
    if (!canOpenMicAction(kind, { pending: pending.current, readOnly, connected: session.connected, blocked, retry })) return;
    pending.current = true;
    setOpening(kind);
    setError('');
    try {
      await invokeMicAction(kind, session);
    } catch (failure) {
      if (mounted.current) setError(formatMicError(failure));
    } finally {
      pending.current = false;
      if (mounted.current) setOpening(null);
    }
  };
  return { blocked, wireReason, opening, error, retry, open };
}

type MicrophoneCaptureState = ReturnType<typeof useMicrophoneActions>;

function talkButtonLabel(opening: MicActionKind | null, pttActive: boolean): string {
  if (opening === 'talk') return 'Opening microphone…';
  return pttActive ? 'Recording' : 'Push to talk';
}

function MicrophoneCaptureActions({
  session,
  capture,
  readOnly,
}: {
  session: VigilSession;
  capture: MicrophoneCaptureState;
  readOnly: boolean;
}) {
  const isBlocked = Boolean(capture.blocked);
  const reason = capture.blocked ? { title: capture.blocked, 'aria-describedby': 'ops-talk-blocked' } : {};
  return <div className="minimalSettingsActions" data-voice-capture>
    <button type="button" data-recording={session.pttActive || undefined} disabled={isBlocked || capture.opening !== null} {...reason} onClick={() => void capture.open('talk')}>{talkButtonLabel(capture.opening, session.pttActive)}</button>
    <button type="button" disabled={isBlocked} {...reason} onClick={() => { if (!capture.blocked) session.stopTalking(); }}>Send speech</button>
    {capture.opening && <button type="button" disabled={readOnly} onClick={() => { if (!readOnly) session.stopTalking(); }}>Cancel microphone request</button>}
  </div>;
}

function MicrophoneCaptureStatus({
  session,
  capture,
  openSession,
}: {
  session: VigilSession;
  capture: MicrophoneCaptureState;
  openSession: () => void;
}) {
  const showWireReason = Boolean(capture.wireReason) && capture.wireReason !== capture.blocked;
  return <>
    {capture.blocked && <p className="minimalSettingsHint" id="ops-talk-blocked" data-tone="blocked">{capture.blocked}</p>}
    {!session.connected && <button type="button" className="minimalSettingsTextButton" aria-controls="ops-pane-session" onClick={openSession}>Open Session settings</button>}
    {capture.retry && <button type="button" disabled={capture.opening !== null} onClick={() => void capture.open('retry')}>{capture.opening === 'retry' ? 'Checking microphone…' : 'Try microphone again'}</button>}
    <p className="minimalSettingsHint" role="status" data-line="mic-status">{cleanText(session.sttStatus)}</p>
    {capture.error && <p className="minimalSettingsError" role="alert">{capture.error}</p>}
    {showWireReason && <p className="minimalSettingsHint" data-tone="blocked">{capture.wireReason}</p>}
  </>;
}

function MicrophoneSessionActions({
  session,
  capture,
  readOnly,
}: {
  session: VigilSession;
  capture: MicrophoneCaptureState;
  readOnly: boolean;
}) {
  const enableBlocked = Boolean(capture.blocked) || capture.opening !== null;
  const autoBlocked = readOnly || (!session.autoMicEnabled && enableBlocked);
  const sessionBlocked = readOnly || !session.connected;
  return <>
    <label className="minimalSettingsCheck"><input id="minimal-settings-auto-mic" type="checkbox" checked={session.autoMicEnabled} disabled={autoBlocked} onChange={() => { if (!autoBlocked) session.toggleAutoMic(); }} /><span>Automatic microphone<small>Listen automatically while this session is connected.</small></span></label>
    <div className="minimalSettingsActions" data-voice-session>
      <button type="button" disabled={sessionBlocked} onClick={() => { if (!sessionBlocked) session.interrupt(); }}>Interrupt</button>
      <button type="button" disabled={sessionBlocked} onClick={() => { if (!sessionBlocked) session.testCall(); }}>Test call</button>
    </div>
  </>;
}

function MicrophoneSettings({ session, chrome, readOnly, openSession }: { session: VigilSession; chrome: VoiceChrome; readOnly: boolean; openSession: () => void }) {
  const capture = useMicrophoneActions(session, chrome, readOnly);
  return <SettingsSection title="Microphone">
    <MicrophoneCaptureActions session={session} capture={capture} readOnly={readOnly} />
    <MicrophoneCaptureStatus session={session} capture={capture} openSession={openSession} />
    <MicrophoneChoices session={session} readOnly={readOnly} />
    <MicrophoneSessionActions session={session} capture={capture} readOnly={readOnly} />
  </SettingsSection>;
}

function VoiceSettings({ session, chrome, readOnly, openSession }: { session: VigilSession; chrome: VoiceChrome; readOnly: boolean; openSession: () => void }) {
  return <>
    <MicrophoneSettings session={session} chrome={chrome} readOnly={readOnly} openSession={openSession} />
    <SettingsSection title="Persona and voice">
      <p className="minimalSettingsIntro">{personaWord(session)}</p>
      <fieldset className="minimalSettingsFields" disabled={readOnly} title={readOnly ? READ_ONLY : undefined}>
        <legend className="minimalSettingsVisuallyHidden">Voice selection</legend>
        <VoicePicker session={{ connected: session.connected, voiceProfiles: session.voiceProfiles, switchVoice: (voice) => !readOnly && session.switchVoice(voice) }} />
      </fieldset>
    </SettingsSection>
  </>;
}

function MinimalPluginCard({ id, plugins }: { id: VoicePluginId; plugins: PluginReadings }) {
  const reading = ownPluginReading(plugins, id);
  if (!reading) return null;
  return <section className="minimalSettingsSection" data-plugin-card={id}>
    <h3>{cleanText(reading.panel.title)}</h3><p className="minimalSettingsHint">{cleanText(reading.panel.summary)}</p>
    {reading.items.length ? <ul className="minimalSettingsActivity">{reading.items.map((item) => {
      const note = cleanText(item.note);
      return <li key={item.key} data-tone={safePluginTone(item.tone)}><b>{cleanText(item.title)}</b><span>{cleanText(item.detail)}{note ? ` · ${note}` : ''}</span><time>{formatClock(item.atMs)}</time></li>;
    })}</ul> : <p className="minimalSettingsHint">{cleanText(reading.panel.empty)}</p>}
    <p className="minimalSettingsHint">{cleanText(reading.panel.caption)}</p>
  </section>;
}

function SessionModelFieldset({ session, readOnly }: { session: VigilSession; readOnly: boolean }) {
  const pendingModel = cleanText(session.pendingModel);
  const title = readOnly ? READ_ONLY : !session.connected ? 'Connect before changing models.' : undefined;
  return <>
    <fieldset className="minimalSettingsFields" disabled={readOnly || !session.connected} title={title}>
      <legend>Model</legend>
      <ModelDropdown value={session.llmModel || ''} models={session.availableModels} onChange={(model) => { if (!readOnly && session.connected) session.switchModel(model); }} />
    </fieldset>
    {pendingModel && <p className="minimalSettingsHint" role="status">Requested {pendingModel}; waiting for gateway confirmation.</p>}
  </>;
}

function SessionSettings(props: OperationsPanelProps & { readOnly: boolean }) {
  const { session, readOnly } = props;
  return <>
    <SettingsSection title="Session">
      <p className="minimalSettingsHint">{cleanText(session.linkRow)} · Session {cleanText(session.sessionId) || 'pending'}</p>
      <div className="minimalSettingsActions">
        <button type="button" disabled={readOnly} title={readOnly ? READ_ONLY : undefined} onClick={() => { if (!readOnly) session.newCall(); }}>New session</button>
        <button type="button" onClick={session.reconnect} title="Reconnect to the gateway with this page’s existing settings">Reconnect</button>
        <button type="button" onClick={props.onCopyTranscript}>Copy transcript</button>
      </div>
      <SessionModelFieldset session={session} readOnly={readOnly} />
    </SettingsSection>
    {props.options && <SessionOptions options={props.options} session={session} onShown={props.onClose} />}
    {props.hardpointTransition && <HardpointTransitionSection {...props.hardpointTransition} />}
    <details className="minimalSettingsDisclosure"><summary>Activity and plugins</summary>
      {VOICE_PLUGIN_IDS.map((id) => <MinimalPluginCard key={id} id={id} plugins={props.plugins} />)}
    </details>
  </>;
}

function RuntimeSettings({ session, chrome, runtime }: OperationsPanelProps) {
  const rows = [
    ['Link', cleanText(session.linkRow)], ['Phase', cleanText(chrome.session)], ['Session', cleanText(session.sessionId) || 'pending'], ['Model', modelWord(session.llmModel)],
    ['Agent', cleanText(runtime.agent)], ['Persona', personaWord(session)], ['Gateway', cleanText(runtime.gatewayUrl)],
    // None configured is sent empty, so the gateway's [frontend] default_workspace binds.
    ['Workspace', cleanText(runtime.workspace) || 'gateway default'], ['Loadout', cleanText(runtime.loadout)],
    ['Barge-in floor', formatBargeInLevel(runtime.bargeInMinimumLevel)], ['Gateway traces', runtime.debugTraces ? 'requested' : 'off'],
  ] as const;
  const error = cleanText(session.error);
  return <SettingsSection title="Runtime">
    <dl className="minimalSettingsValues">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd title={value}>{value}</dd></div>)}</dl>
    {error && <p className="minimalSettingsError" role="status">{error}</p>}
    <details className="minimalSettingsDisclosure"><summary>Connection details</summary>
      <dl className="minimalSettingsValues">{describeVoiceChrome(chrome).map((row) => {
        const label = cleanText(row.label);
        const value = cleanText(row.value) || 'none';
        return <div key={row.id}><dt>{label}</dt><dd title={value}>{value}</dd></div>;
      })}</dl>
    </details>
    <p className="minimalSettingsHint">These are this page’s current runtime and connection values. Startup configuration is read only here.</p>
  </SettingsSection>;
}

function AdvancedSettings(props: OperationsPanelProps) {
  const diagnostics = sanitizeDiagnostics(props.session.diagnostics);
  return <>
    <RuntimeSettings {...props} />
    <SettingsSection title="Summary">
      <EffectUiMount
        component={DiagnosticsSummaryCard}
        props={{
          connected: props.session.connected,
          linkRow: cleanText(props.session.linkRow),
          phase: cleanText(props.chrome.session),
          eventCount: props.session.diagnostics.length,
        }}
        options={{
          onEmit: (event) => {
            if (event._tag === 'RequestedCopySummary') props.onCopyDiagnostics();
          },
        }}
      />
    </SettingsSection>
    {props.options && <details className="minimalSettingsDisclosure"><summary>Presentation details</summary><DiagnosticsOptions options={props.options} session={props.session} /></details>}
    <SettingsSection title="Diagnostic log">
      <div className="minimalSettingsActions"><button type="button" onClick={props.onCopyDiagnostics}>Copy JSON</button><button type="button" onClick={props.session.clearDiagnostics}>Clear log</button></div>
      <div className="minimalSettingsLog" role="log" aria-label="Diagnostic events" aria-live="polite">
        <DiagnosticEntryRows entries={diagnostics} formatTime={formatClock} />
        {!props.session.diagnostics.length && <p className="minimalSettingsHint">No diagnostic events yet.</p>}
      </div>
    </SettingsSection>
  </>;
}

function revealSelectedTab(dialog: HTMLElement | null, tab: OperationsTab): void {
  const selected = dialog?.querySelector<HTMLElement>(`#ops-tab-${tab}`);
  const nav = selected?.parentElement;
  if (!selected || !nav) return;
  const control = selected.getBoundingClientRect();
  const viewport = nav.getBoundingClientRect();
  // Reveal only this navigation strip, never horizontally pan the whole dialog.
  if (control.left < viewport.left) nav.scrollLeft += control.left - viewport.left - 8;
  else if (control.right > viewport.right) nav.scrollLeft += control.right - viewport.right + 8;
}

/** Neutral Settings for Eros and explicit Minimal. All panes stay mounted to retain drafts. */
export function MinimalSettingsPanel(props: OperationsPanelProps) {
  const [tab, setTab] = useState<OperationsTab>(() => resolveInitialTab(props.initialTab));
  const dialogRef = useModalScope(props.onClose);
  const bodyRef = useRef<HTMLDivElement>(null);
  const observer = observingLine(props.session);
  const readOnly = observer !== '';
  useLayoutEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    revealSelectedTab(dialogRef.current, tab);
  }, [tab, dialogRef]);
  const focusTab = (target: OperationsTab) => {
    setTab(target);
    dialogRef.current?.querySelector<HTMLButtonElement>(`#ops-tab-${target}`)?.focus();
  };
  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>, current: OperationsTab) => {
    const target = nextTabForKey(current, event.key);
    if (!target) return;
    event.preventDefault();
    focusTab(target);
  };
  const pane = (id: OperationsTab, children: ReactNode) => <div role="tabpanel" id={`ops-pane-${id}`} aria-labelledby={`ops-tab-${id}`} tabIndex={0} hidden={tab !== id}>{children}</div>;
  return <section className="minimalSettingsOverlay" ref={dialogRef} role="dialog" aria-modal="true" aria-label="Settings">
    <div className="minimalSettings">
      <header className="minimalSettingsHeader"><h2>Settings</h2><button type="button" onClick={props.onClose}>Close</button></header>
      <nav className="minimalSettingsTabs" role="tablist" aria-label="Settings sections">
        {OPERATIONS_TABS.map((id) => <button key={id} type="button" id={`ops-tab-${id}`} role="tab" aria-label={TAB_LABELS[id]} aria-selected={tab === id} aria-controls={`ops-pane-${id}`} tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)} onKeyDown={(event) => onTabKey(event, id)}>{TAB_LABELS[id]}</button>)}
      </nav>
      <div className="minimalSettingsBody" ref={bodyRef}>
        {readOnly && <p className="minimalSettingsReadOnly" role="status">{observer}. {READ_ONLY}</p>}
        {pane('look', <AppearanceSettings {...props} />)}
        {pane('voice', <VoiceSettings session={props.session} chrome={props.chrome} readOnly={readOnly} openSession={() => focusTab('session')} />)}
        {pane('session', <SessionSettings {...props} readOnly={readOnly} />)}
        {pane('diagnostics', <AdvancedSettings {...props} />)}
      </div>
    </div>
  </section>;
}
