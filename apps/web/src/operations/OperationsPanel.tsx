import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import './operations.css';
import { useModalScope } from '../useModalScope';
import { DiagnosticEntryRows } from '@voidfab/vulpine-voice-ui';
import { MOODS, VOICE_PLUGIN_IDS, type PluginReadings } from '@voidfab/vulpine-voice-client/presentation';
import { deviceChoiceLifecycle, isSelectableDevice, resolveSelectableChoice } from '../deviceSelection';
import { VigilChromeDescribe, VigilOperationsStatus, wideValue } from '../VigilKitChrome';
import { ModelDropdown, modelWord } from '../ModelDropdown';
import type { vigilRuntimeConfig } from '../services/gatewayClient';
import type { VigilSession } from '../session/useVigilSession';
import { VIGIL_FRAMES, type VigilFrameChoice } from '../frame/registry';
import type { VigilFrameId, WorkspaceControls } from '../frame/types';
import { vigilMicGate, type VoiceChrome } from '../voiceChrome';
import { MAX_INPUT_CHANNEL } from '../session/micChoice';
// The microphone tried again in place of a reload, and INTERRUPT's linked echo.
import { MIC_RETRY } from '../session/actionGate';
import { EchoButton } from '../frame/parts';
import type { VigilOptions } from './vigilOptions';
import { LookOptions } from './sections/LookOptions';
import { SessionOptions } from './sections/SessionOptions';
import { DiagnosticsOptions } from './sections/DiagnosticsOptions';
import { HardpointTransitionSection, type HardpointTransitionSectionProps } from './sections/HardpointTransitionSection';
import { VoicePicker } from './sections/ParityOptions';
import { MoreOptions } from './MoreOptions';
import { MinimalSettingsPanel } from './MinimalSettingsPanel';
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

export { OPERATIONS_TABS, personaWord, type OperationsTab };

function MicDeviceSelect({ vigil, known, choiceLabel }: { vigil: VigilSession; known: boolean; choiceLabel: string }) {
  const choice = vigil.micChoice;
  const deviceOptions = listMicDeviceOptions(vigil.micDevices, 'input');
  return <label className="opsModel"><span>Input device</span>
    <select id="vigil-mic-device" value={known ? choice.deviceId : ''} onFocus={() => void vigil.refreshMicDevices()} onChange={(event) => {
      const picked = resolveSelectableChoice(vigil.micDevices, 'audioinput', event.target.value);
      if (picked) vigil.chooseMic({ ...choice, ...picked });
    }}>
      <option value="">{formatDefaultMicOption(known, choiceLabel, 'system default')}</option>
      {deviceOptions.map((option) => <option key={option.id} value={option.id} disabled={option.disabled}>{option.label}</option>)}
    </select>
  </label>;
}

/** Input device, physical channel and raw capture, with the live level so a silent pick shows. */
function MicChoiceControls({ vigil }: { vigil: VigilSession }) {
  const choice = vigil.micChoice;
  const choiceLabel = cleanText(choice.deviceLabel);
  const levelPercent = clampLevelPercent(vigil.inputLevel);
  const channelValue = clampInputChannel(choice.inputChannel, MAX_INPUT_CHANNEL);
  const known = vigil.micDevices.some(
    (device) => device.deviceId === choice.deviceId && isSelectableDevice(device, 'audioinput'),
  );
  const lifecycle = deviceChoiceLifecycle({
    devices: vigil.micDevices,
    kind: 'audioinput',
    selectedDeviceId: choice.deviceId,
  });
  return <div className="micChoice" data-device-lifecycle={lifecycle.phase}>
    <div className="micLevel" role="meter" aria-label="Microphone input level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={levelPercent}>
      <span style={{ width: `${levelPercent}%` }} />
    </div>
    <MoreOptions id="ops-more-mic" holds="input device, channel, raw capture">
    <MicDeviceSelect vigil={vigil} known={known} choiceLabel={choiceLabel} />
    <label className="opsModel"><span>Input channel</span>
      <input id="vigil-mic-channel" type="number" min={1} max={MAX_INPUT_CHANNEL} step={1} value={channelValue} onChange={(event) => {
        const channel = parseInputChannel(event.target.value, MAX_INPUT_CHANNEL);
        if (channel !== null) vigil.chooseMic({ ...choice, inputChannel: channel });
      }} />
    </label>
    <label className="opsToggle"><input id="vigil-mic-raw" type="checkbox" checked={choice.rawCapture} onChange={(event) => vigil.chooseMic({ ...choice, rawCapture: event.target.checked })} /> raw capture (no echo cancel, noise suppression or auto gain)</label>
    <p className="operationsHint">Speak: the bar should move. If it stays flat, pick another device or channel (a mixer's first microphone is usually channel 1). Saved in this browser.</p>
    </MoreOptions>
  </div>;
}

function MicBlockedHelp({ blocked, connected, onOpenSession }: { blocked: string; connected: boolean; onOpenSession: () => void }) {
  if (!blocked) return null;
  return <div className="operationsActions opsLinkHelp">
    <p className="operationsHint" id="ops-talk-blocked" data-tone="blocked">{blocked}</p>
    {!connected && <button type="button" aria-controls="ops-pane-session" onClick={onOpenSession}>open Session controls</button>}
  </div>;
}

function MicRetryAction({ retry, fault, onRetry }: { retry: boolean; fault: string; onRetry: () => void }) {
  if (!retry) return null;
  return <div className="operationsActions micRetry"><button type="button" onClick={onRetry} title={fault}>{MIC_RETRY}</button></div>;
}

/**
 * The Voice tab's microphone actions: PUSH TO TALK and SEND SPEECH are disabled while there is no link or
 * no microphone, the reason on a line of its own beside them; the status line under it is the session's sttStatus,
 * so a microphone error stays readable until a working start or `stt_recovered` replaces it.
 */
function MicrophoneSection({ vigil, chrome, onOpenSession }: { vigil: VigilSession; chrome: VoiceChrome; onOpenSession: () => void }) {
  const cleanMicFault = cleanText(vigil.micFault);
  // While a start's fault holds (a denial, a missing or gone input), "try the microphone again" runs
  // the capture start once; Safari fires no permission change, so this replaces the reload
  const gate = vigilMicGate(vigil, chrome, { allowOfflineRetry: true });
  const blocked = cleanText(gate.blocked);
  const reason = blocked ? { disabled: true, title: blocked, 'aria-describedby': 'ops-talk-blocked' } : {};
  return <section className="operationsSection" data-primary="true">
    <h3>Microphone</h3>
    <div className="operationsActions" data-voice-capture>
      <button className={vigil.pttActive ? 'armed' : ''} onClick={vigil.startPushToTalk} {...reason}>{vigil.pttActive ? 'recording' : 'push to talk'}</button>
      <button onClick={vigil.stopTalking} {...reason}>send speech</button>
    </div>
    <MicBlockedHelp blocked={blocked} connected={vigil.connected} onOpenSession={onOpenSession} />
    <MicRetryAction retry={gate.retry} fault={cleanMicFault} onRetry={() => void vigil.retryMicrophone()} />
    <p className="operationsHint" data-line="mic-status">{cleanText(vigil.sttStatus)}</p>
    <MicChoiceControls vigil={vigil} />
    <div className="operationsActions" data-voice-session>
      <button className={vigil.autoMicEnabled ? 'armed' : ''} onClick={vigil.toggleAutoMic}>auto mic {vigil.autoMicEnabled ? 'on' : 'off'}</button>
      <EchoButton echo={vigil.connected} onClick={vigil.interrupt}>interrupt</EchoButton>
      <button onClick={vigil.testCall}>test call</button>
    </div>
  </section>;
}

/** One runtime value with its full text as the title; a long one takes the grid's whole row and wraps. */
function RuntimeRow({ label, value }: { label: string; value: string }) {
  const cleanLabel = cleanText(label);
  const cleanValue = cleanText(value);
  return <div data-wide={wideValue(cleanValue) ? 'true' : undefined}><dt>{cleanLabel}</dt><dd title={cleanValue}>{cleanValue}</dd></div>;
}

/** Diagnostics → Runtime: the link, the session and the startup settings; the model reads as Session's. */
function RuntimeGrid({ vigil, chrome, runtime }: { vigil: VigilSession; chrome: VoiceChrome; runtime: typeof vigilRuntimeConfig }) {
  return <dl className="operationsGrid">
    <RuntimeRow label="Link" value={vigil.linkRow} />
    <RuntimeRow label="Phase" value={chrome.session} />
    <RuntimeRow label="Session" value={cleanText(vigil.sessionId) || 'pending'} />
    <RuntimeRow label="Model" value={modelWord(vigil.llmModel)} />
    <RuntimeRow label="Agent" value={runtime.agent} />
    <RuntimeRow label="Persona" value={personaWord(vigil)} />
    <RuntimeRow label="Gateway" value={runtime.gatewayUrl} />
    <RuntimeRow label="Workspace" value={cleanText(runtime.workspace) || 'gateway default'} />
    <RuntimeRow label="Loadout" value={runtime.loadout} />
    <RuntimeRow label="Barge-in floor" value={formatBargeInLevel(runtime.bargeInMinimumLevel)} />
    <RuntimeRow label="Gateway traces" value={runtime.debugTraces ? 'requested' : 'off'} />
  </dl>;
}

const TAB_LABELS: Record<OperationsTab, string> = { look: 'Look', voice: 'Voice', session: 'Session', diagnostics: 'Diagnostics' };
const TAB_TASKS: Record<OperationsTab, string> = { look: 'Frame & presence', voice: 'Microphone & persona', session: 'Brain, panels & activity', diagnostics: 'Runtime & event log' };
const TAB_HINTS: Record<OperationsTab, string> = {
  look: 'Choose the frame, then tune the portrait and its effects. Your look is remembered in this browser.',
  voice: 'Check input and control the call here. Device choices stay in this browser; voices come from the gateway.',
  session: 'Manage the link and brain, choose where panels appear, and inspect ongoing work.',
  diagnostics: 'Inspect what this page is actually using. Copy the event log when troubleshooting the link.',
};

/** Hidden: no frame draws mood.palette (see the Look pane). Flip when one does. */
const SHOW_MOOD_COLOR = false;

function resolveFrameLabel(activeFrame: VigilFrameId): string {
  return cleanText(VIGIL_FRAMES.find((frame) => frame.id === activeFrame)?.label ?? activeFrame);
}

/**
 * Configure/operate workbench: persistent task navigation and current-look context,
 * with one scrolling task surface. Keep every pane mounted so draft inputs and
 * More disclosures survive task changes; a new task starts at its top.
 */
export type OperationsPanelProps = {
  session: VigilSession;
  runtime: typeof vigilRuntimeConfig;
  chrome: VoiceChrome;
  plugins: PluginReadings;
  mirror: ReactNode;
  frameChoice: VigilFrameChoice;
  activeFrame: VigilFrameId;
  onChooseFrame: (choice: VigilFrameChoice) => void;
  pinnedMood: string;
  shownMood: string;
  onPinMood: (mood: string) => void;
  initialTab?: OperationsTab;
  onCopyTranscript: () => void;
  onCopyDiagnostics: () => void;
  onClose: () => void;
  /** The options drawer's state (the live page passes it; the showcase draws without). */
  options?: VigilOptions;
  /** Frontend presentation only; primary profiles keep their existing session/media authorities. */
  workspace?: WorkspaceControls;
  /** Optional hardpoint transition / onboarding section; omitted on default baseline renders. */
  hardpointTransition?: HardpointTransitionSectionProps;
};

export function OperationsPanel(props: OperationsPanelProps) {
  const { workspace, ...legacyProps } = props;
  return props.activeFrame === 'minimal' || props.activeFrame === 'eros' ? <MinimalSettingsPanel {...legacyProps} workspace={workspace} /> : <LegacyOperationsPanel {...legacyProps} />;
}

function OperationsMirror({
  mirror,
  frameLabel,
  frameChoice,
  shownMood,
  pinnedMood,
  connected,
  optionsCaption,
}: {
  mirror: ReactNode;
  frameLabel: string;
  frameChoice: VigilFrameChoice;
  shownMood: string;
  pinnedMood: string;
  connected: boolean;
  optionsCaption: string;
}) {
  const moodTag = pinnedMood ? ' (pinned)' : '';
  const linkTag = connected ? 'linked' : 'offline';
  const captionSuffix = optionsCaption ? ` · ${optionsCaption}` : '';
  return <div className="opsMirror" aria-label="Current look">
    <div className="opsMirrorFaces">{mirror}</div>
    <p className="opsMirrorCaption"><b>{frameLabel}</b>{frameChoice === 'auto' ? ' (auto)' : ''}<span>mood {shownMood}{moodTag} · {linkTag}{captionSuffix}</span></p>
  </div>;
}

function OperationsSidebar({
  mirror,
  frameLabel,
  frameChoice,
  shownMood,
  pinnedMood,
  connected,
  optionsCaption,
  tab,
  onSelectTab,
  onTabKeyDown,
}: {
  mirror: ReactNode;
  frameLabel: string;
  frameChoice: VigilFrameChoice;
  shownMood: string;
  pinnedMood: string;
  connected: boolean;
  optionsCaption: string;
  tab: OperationsTab;
  onSelectTab: (next: OperationsTab) => void;
  onTabKeyDown: (event: KeyboardEvent<HTMLButtonElement>, id: OperationsTab) => void;
}) {
  return <aside className="opsSidebar" aria-label="Operations context">
    <OperationsMirror
      mirror={mirror}
      frameLabel={frameLabel}
      frameChoice={frameChoice}
      shownMood={shownMood}
      pinnedMood={pinnedMood}
      connected={connected}
      optionsCaption={optionsCaption}
    />
    <nav className="opsTabs" role="tablist" aria-label="Operations sections">
      {OPERATIONS_TABS.map((id, index) => <button key={id} id={`ops-tab-${id}`} role="tab" aria-label={TAB_LABELS[id]} aria-selected={tab === id} aria-controls={`ops-pane-${id}`} tabIndex={tab === id ? 0 : -1} className={tab === id ? 'selected' : ''} onClick={() => onSelectTab(id)} onKeyDown={(event) => onTabKeyDown(event, id)}><span className="opsTabIndex" aria-hidden="true">0{index + 1}</span><span>{TAB_LABELS[id]}<small>{TAB_TASKS[id]}</small></span></button>)}
    </nav>
    <p className="opsLinkState" data-linked={connected}>{connected ? 'Linked to gateway' : 'Offline · local settings available'}</p>
  </aside>;
}

function FrameChoiceSection({ frameChoice, onChooseFrame }: { frameChoice: VigilFrameChoice; onChooseFrame: (choice: VigilFrameChoice) => void }) {
  return <section className="operationsSection" data-primary="true">
    <h3>Frame</h3>
    <div className="frameTiles" role="radiogroup" aria-label="Vigil frame">
      <button role="radio" aria-checked={frameChoice === 'auto'} className={frameChoice === 'auto' ? 'armed' : ''} onClick={() => onChooseFrame('auto')}>
        <b>Auto</b><span>Eros on every screen. The other frames stay available below.</span>
      </button>
      {VIGIL_FRAMES.map((frame) => <button key={frame.id} role="radio" aria-checked={frameChoice === frame.id} className={frameChoice === frame.id ? 'armed' : ''} onClick={() => onChooseFrame(frame.id)}>
        <b>{frame.label}</b><span>{frame.tagline}</span>
      </button>)}
    </div>
  </section>;
}

function MoodColorSection({ pinnedMood, onPinMood }: { pinnedMood: string; onPinMood: (mood: string) => void }) {
  return <section className="operationsSection">
    <h3>Mood color</h3>
    <div className="moodChips" role="radiogroup" aria-label="Mood color">
      <button role="radio" aria-checked={!pinnedMood} className={!pinnedMood ? 'armed' : ''} onClick={() => onPinMood('')}>follow vulpine</button>
      {MOODS.map((mood) => <button key={mood} role="radio" aria-checked={pinnedMood === mood} className={pinnedMood === mood ? 'armed' : ''} onClick={() => onPinMood(mood)}>{mood}</button>)}
    </div>
    <p className="operationsHint">A pin wins over the mood vulpine reports.</p>
  </section>;
}

function LookPane({
  active,
  frameChoice,
  onChooseFrame,
  pinnedMood,
  onPinMood,
  options,
  vigil,
}: {
  active: boolean;
  frameChoice: VigilFrameChoice;
  onChooseFrame: (choice: VigilFrameChoice) => void;
  pinnedMood: string;
  onPinMood: (mood: string) => void;
  options?: VigilOptions;
  vigil: VigilSession;
}) {
  return <div className="opsPane" role="tabpanel" id="ops-pane-look" aria-labelledby="ops-tab-look" tabIndex={0} hidden={!active}>
    <FrameChoiceSection frameChoice={frameChoice} onChooseFrame={onChooseFrame} />
    {SHOW_MOOD_COLOR && <MoodColorSection pinnedMood={pinnedMood} onPinMood={onPinMood} />}
    {options && <LookOptions options={options} vigil={vigil} />}
  </div>;
}

function VoicePane({ active, vigil, chrome, onOpenSession }: { active: boolean; vigil: VigilSession; chrome: VoiceChrome; onOpenSession: () => void }) {
  return <div className="opsPane" role="tabpanel" id="ops-pane-voice" aria-labelledby="ops-tab-voice" tabIndex={0} hidden={!active}>
    <MicrophoneSection vigil={vigil} chrome={chrome} onOpenSession={onOpenSession} />
    <section className="operationsSection">
      <h3>Persona</h3>
      <dl className="operationsGrid">
        <div><dt>Persona</dt><dd>{personaWord(vigil)}</dd></div>
      </dl>
      <VoicePicker session={vigil} />
    </section>
  </div>;
}

function PluginReadingCard({ id, plugins }: { id: (typeof VOICE_PLUGIN_IDS)[number]; plugins: PluginReadings }) {
  const reading = ownPluginReading(plugins, id);
  if (!reading) return null;
  return <section className="operationsSection" data-plugin-card={id}>
    <h3>{cleanText(reading.panel.title)} <span className="opsSummary">{cleanText(reading.panel.summary)}</span></h3>
    {reading.items.length
      ? <ul className="pluginRows">{reading.items.map((item) => {
        const note = cleanText(item.note);
        return <li key={item.key} data-tone={safePluginTone(item.tone)}><b>{cleanText(item.title)}</b> {cleanText(item.detail)}{note ? <small> · {note}</small> : null} <time>{formatClock(item.atMs)}</time></li>;
      })}</ul>
      : <p className="operationsHint">{cleanText(reading.panel.empty)}</p>}
    <p className="operationsHint">{cleanText(reading.panel.caption)}</p>
  </section>;
}

function SessionPane({
  active,
  vigil,
  plugins,
  options,
  hardpointTransition,
  onCopyTranscript,
  onClose,
}: {
  active: boolean;
  vigil: VigilSession;
  plugins: PluginReadings;
  options?: VigilOptions;
  hardpointTransition?: HardpointTransitionSectionProps;
  onCopyTranscript: () => void;
  onClose: () => void;
}) {
  const pendingModel = cleanText(vigil.pendingModel);
  return <div className="opsPane" role="tabpanel" id="ops-pane-session" aria-labelledby="ops-tab-session" tabIndex={0} hidden={!active}>
    <section className="operationsSection" data-primary="true">
      <h3>Session</h3>
      <div className="operationsActions">
        <button onClick={vigil.newCall}>new session</button>
        <button onClick={vigil.reconnect} title="A new link to the gateway with the same hello (no reload)">reconnect</button>
        <button onClick={onCopyTranscript}>copy transcript verbatim</button>
      </div>
      <label className="opsModel"><span>Model</span><ModelDropdown value={vigil.llmModel || ''} models={vigil.availableModels} onChange={vigil.switchModel} /></label>
      {pendingModel && <p className="operationsHint">Requested {pendingModel}; waiting for Gateway confirmation.</p>}
    </section>
    {options && <SessionOptions options={options} session={vigil} onShown={onClose} />}
    {hardpointTransition && <HardpointTransitionSection {...hardpointTransition} />}
    {VOICE_PLUGIN_IDS.map((id) => <PluginReadingCard key={id} id={id} plugins={plugins} />)}
  </div>;
}

function DiagnosticsPane({
  active,
  vigil,
  chrome,
  runtime,
  options,
  onCopyDiagnostics,
}: {
  active: boolean;
  vigil: VigilSession;
  chrome: VoiceChrome;
  runtime: typeof vigilRuntimeConfig;
  options?: VigilOptions;
  onCopyDiagnostics: () => void;
}) {
  const diagnostics = sanitizeDiagnostics(vigil.diagnostics);
  return <div className="opsPane" role="tabpanel" id="ops-pane-diagnostics" aria-labelledby="ops-tab-diagnostics" tabIndex={0} hidden={!active}>
    <section className="operationsSection" data-primary="true">
      <h3>Runtime</h3>
      <RuntimeGrid vigil={vigil} chrome={chrome} runtime={runtime} />
      <VigilChromeDescribe chrome={chrome} />
      <VigilOperationsStatus chrome={chrome} connected={vigil.connected} />
      <p className="operationsHint">Startup identity and transport values come from the documented <code>VITE_VULPINE_GATEWAY_*</code> and <code>VITE_VULPINE_VIGIL_*</code> settings (an older spelling is read for one release); this panel does not imply live authority over them.</p>
    </section>
    {options && <DiagnosticsOptions options={options} session={vigil} />}
    <section className="operationsSection diagnosticsSection">
      <header><h3>Recent diagnostics</h3><div><button onClick={onCopyDiagnostics}>copy JSON</button><button onClick={vigil.clearDiagnostics}>clear</button></div></header>
      <div className="diagnosticsLog" role="log" aria-live="polite">
        <DiagnosticEntryRows entries={diagnostics} formatTime={formatClock} />
        {!vigil.diagnostics.length && <p>No diagnostic events yet.</p>}
      </div>
    </section>
  </div>;
}

function LegacyOperationsPanel(props: Omit<OperationsPanelProps, 'workspace'>) {
  const { session: vigil, chrome, plugins, runtime } = props;
  const [tab, setTab] = useState<OperationsTab>(() => resolveInitialTab(props.initialTab));
  const dialogRef = useModalScope(props.onClose);
  const panesRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (panesRef.current) panesRef.current.scrollTop = 0; }, [tab]);
  const frameLabel = resolveFrameLabel(props.activeFrame);
  const shownMood = cleanText(props.shownMood) || 'steady';
  const pinnedMood = cleanText(props.pinnedMood);
  const optionsCaption = cleanText(props.options?.caption);
  const focusTab = (target: OperationsTab) => {
    setTab(target);
    dialogRef.current?.querySelector<HTMLButtonElement>(`#ops-tab-${target}`)?.focus();
  };
  const changeTab = (event: KeyboardEvent<HTMLButtonElement>, id: OperationsTab) => {
    const next = nextTabForKey(id, event.key);
    if (!next) return;
    event.preventDefault();
    focusTab(next);
  };

  return <section ref={dialogRef} className="operationsOverlay" role="dialog" aria-modal="true" aria-label="Vigil operations and diagnostics">
    <div className="operationsModal dressingRoom opsWorkbench">
      <header>
        <div><p className="operationsEyebrow">VULPINE / VIGIL</p><h2>Operations</h2></div>
        <button onClick={props.onClose}>close</button>
      </header>
      <div className="opsWorkspace">
        <OperationsSidebar
          mirror={props.mirror}
          frameLabel={frameLabel}
          frameChoice={props.frameChoice}
          shownMood={shownMood}
          pinnedMood={pinnedMood}
          connected={vigil.connected}
          optionsCaption={optionsCaption}
          tab={tab}
          onSelectTab={setTab}
          onTabKeyDown={changeTab}
        />
        <div className="opsTask">
          <div className="opsTaskHead"><h3>{TAB_TASKS[tab]}</h3><p>{TAB_HINTS[tab]}</p></div>
          <div className="operationsBody opsPanes" ref={panesRef}>
            <LookPane active={tab === 'look'} frameChoice={props.frameChoice} onChooseFrame={props.onChooseFrame} pinnedMood={props.pinnedMood} onPinMood={props.onPinMood} options={props.options} vigil={vigil} />
            <VoicePane active={tab === 'voice'} vigil={vigil} chrome={chrome} onOpenSession={() => focusTab('session')} />
            <SessionPane active={tab === 'session'} vigil={vigil} plugins={plugins} options={props.options} hardpointTransition={props.hardpointTransition} onCopyTranscript={props.onCopyTranscript} onClose={props.onClose} />
            <DiagnosticsPane active={tab === 'diagnostics'} vigil={vigil} chrome={chrome} runtime={runtime} options={props.options} onCopyDiagnostics={props.onCopyDiagnostics} />
          </div>
        </div>
      </div>
    </div>
  </section>;
}
