import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { cleanDisplayText } from '../displaySanitize';
import { PortraitScreen } from '../portrait/PortraitScreen';
import { MinimalConversation, MinimalDock } from './MinimalFrame';
import { PresencePlaceholder } from './PresencePlaceholder';
import { observingLine } from './parts';
import type { VigilFrameProps, ParticipantParty, ParticipantVisibility, PortraitReading, WorkspaceMode } from './types';
import './ErosFrame.css';

const PHASE_WORDS: ReadonlyMap<string, string> = new Map<VigilFrameProps['chrome']['presentation'], string>([
  ['idle', 'Ready'],
  ['listening', 'Listening'],
  ['thinking', 'Thinking'],
  ['speaking', 'Speaking'],
  ['asleep', 'Standby'],
]);

function safeDisplayLabel(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? cleanDisplayText(value) || fallback : fallback;
}

function safeFocus(element: HTMLElement | null | undefined): void {
  try {
    element?.focus({ preventScroll: true });
  } catch {
    // REASON: detached or restricted DOM nodes may reject focus({ preventScroll })
  }
}

export function normalizeWorkspaceMode(mode: unknown): WorkspaceMode {
  return mode === 'plate' ? 'plate' : 'screen';
}

export function erosConnectionState(
  connected: boolean,
  phase: unknown,
  error: unknown,
  presentation: unknown,
): string {
  if (!connected) return 'Offline';
  if (phase === 'error' || Boolean(error)) return 'Needs attention';
  return typeof presentation === 'string' ? PHASE_WORDS.get(presentation) ?? 'Ready' : 'Ready';
}

function normalizePanels(
  panels: ParticipantVisibility | undefined,
  fallback: ParticipantVisibility,
): ParticipantVisibility {
  if (!panels) return fallback;
  return { assistant: Boolean(panels.assistant), user: Boolean(panels.user) };
}

function PresencePanel({ party, reading, visibleAvatar, status, profile, onHide, tick, reducedMotion }: {
  party: ParticipantParty;
  reading: PortraitReading;
  visibleAvatar: boolean;
  status: string;
  profile: ReactNode;
  onHide: () => void;
  tick: number;
  reducedMotion: boolean;
}) {
  const title = useId();
  const assistant = party === 'assistant';
  const safeStatus = safeDisplayLabel(status, 'Ready');
  const displayName = safeDisplayLabel(reading.name);
  return <section className="erosParty" data-party={party} aria-labelledby={title}>
    <header className="erosPartyHeading">
      <div><p className="erosPartyRole">{assistant ? 'Assistant' : 'Your side'}</p><h2 id={title}>{displayName}</h2></div>
      <button type="button" className="erosPartyHide" aria-label={assistant ? 'Hide assistant panel' : 'Hide your panel'} onClick={onHide}>Hide<span aria-hidden="true"> −</span></button>
    </header>
    <div className="erosPresence">
      {visibleAvatar
        ? <PortraitScreen reading={reading} role={assistant ? 'support' : 'operator'} tick={tick} reducedMotion={reducedMotion} className="erosPortrait" />
        : <div className="erosPresenceEmpty"><PresencePlaceholder party={party} /><p>{assistant ? 'Avatar not loaded' : 'Camera off'}</p></div>}
    </div>
    <p className="erosPartyState" data-presence-state={safeStatus.toLowerCase()}><span aria-hidden="true">·</span>{safeStatus}</p>
    <div className="erosPartyProfile">{profile}</div>
  </section>;
}

function PresencePartySlot({ party, visible, reading, visibleAvatar, status, profile, fallback, onHide, tick, reducedMotion }: {
  party: ParticipantParty;
  visible: boolean;
  reading: PortraitReading;
  visibleAvatar: boolean;
  status: string;
  profile: ReactNode | undefined;
  fallback: ReactNode;
  onHide: (party: ParticipantParty) => void;
  tick: number;
  reducedMotion: boolean;
}) {
  if (!visible) return null;
  return <PresencePanel
    party={party}
    reading={reading}
    visibleAvatar={visibleAvatar}
    status={status}
    profile={profile ?? fallback}
    onHide={() => onHide(party)}
    tick={tick}
    reducedMotion={reducedMotion}
  />;
}

function stagePartyMeta(
  panels: ParticipantVisibility,
  workspace: VigilFrameProps['workspace'],
  operator: PortraitReading,
) {
  const hasFeed = Boolean(operator.feed);
  const profiles = workspace?.profiles;
  return {
    parties: panels.assistant && panels.user ? 'both' : 'single',
    assistantAvatar: workspace?.avatarEnabled === true,
    assistantProfile: profiles?.assistant,
    userAvatar: hasFeed,
    userStatus: hasFeed ? 'Camera on' : 'Camera off',
    userProfile: profiles?.user,
  };
}

function PresenceStage({ panels, support, operator, workspace, openOperations, tick, reducedMotion, state, onHide }: Pick<VigilFrameProps, 'support' | 'operator' | 'workspace' | 'openOperations' | 'tick' | 'reducedMotion'> & {
  panels: ParticipantVisibility;
  state: string;
  onHide: (party: ParticipantParty) => void;
}) {
  if (!panels.assistant && !panels.user) return null;
  const profileFallback = <button type="button" className="erosProfileFallback" onClick={openOperations}>Profile settings <span aria-hidden="true">↗</span></button>;
  const meta = stagePartyMeta(panels, workspace, operator);
  return <aside className="erosStage" aria-label="Chat parties" data-parties={meta.parties}>
    <header className="erosStageHeading"><span>Chat parties</span><span>Profiles &amp; presence</span></header>
    <PresencePartySlot
      party="assistant"
      visible={panels.assistant}
      reading={support}
      visibleAvatar={meta.assistantAvatar}
      status={state}
      profile={meta.assistantProfile}
      fallback={profileFallback}
      onHide={onHide}
      tick={tick}
      reducedMotion={reducedMotion}
    />
    <PresencePartySlot
      party="user"
      visible={panels.user}
      reading={operator}
      visibleAvatar={meta.userAvatar}
      status={meta.userStatus}
      profile={meta.userProfile}
      fallback={profileFallback}
      onHide={onHide}
      tick={tick}
      reducedMotion={reducedMotion}
    />
  </aside>;
}

function PanelsControl({ panels, setPanel, setBoth, panelsButton }: {
  panels: ParticipantVisibility;
  setPanel: (party: ParticipantParty, visible: boolean) => void;
  setBoth: (visible: boolean) => void;
  panelsButton: RefObject<HTMLButtonElement | null>;
}) {
  const [panelsOpen, setPanelsOpen] = useState(false);
  const panelsControl = useRef<HTMLDivElement | null>(null);
  const panelsId = useId();
  const closePanels = () => {
    setPanelsOpen(false);
    safeFocus(panelsButton.current);
  };
  const panelsKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || !panelsOpen || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    closePanels();
  };
  useEffect(() => {
    if (!panelsOpen) return;
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || !panelsControl.current?.contains(event.target)) setPanelsOpen(false);
    };
    // macOS pointer activation need not focus a button: Escape must also work from the still-focused composer.
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      closePanels();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [panelsOpen]);

  return <div className="erosPanelsControl" ref={panelsControl} onKeyDown={panelsKeyDown} onBlur={(event) => {
    if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setPanelsOpen(false);
  }}>
    <button ref={panelsButton} type="button" aria-label="Panels" aria-expanded={panelsOpen} aria-controls={panelsId} onClick={() => setPanelsOpen((open) => !open)}>Panels <span aria-hidden="true">{panelsOpen ? '▴' : '▾'}</span></button>
    {panelsOpen && <div id={panelsId} className="erosPanelsMenu" role="group" aria-label="Visible panels">
      <p>Chat parties</p>
      <button type="button" aria-label="Assistant" aria-pressed={panels.assistant} onClick={() => setPanel('assistant', !panels.assistant)}><span aria-hidden="true">{panels.assistant ? '■' : '□'}</span>Assistant</button>
      <button type="button" aria-label="Your side" aria-pressed={panels.user} onClick={() => setPanel('user', !panels.user)}><span aria-hidden="true">{panels.user ? '■' : '□'}</span>Your side</button>
      <div className="erosPanelBatch"><button type="button" onClick={() => setBoth(true)}>Show both</button><button type="button" onClick={() => setBoth(false)}>Hide both</button></div>
    </div>}
  </div>;
}

function useErosWorkspaceState(workspace: VigilFrameProps['workspace']) {
  const [localPanels, setLocalPanels] = useState<ParticipantVisibility>({ assistant: true, user: true });
  const [localMode, setLocalMode] = useState<WorkspaceMode>('screen');
  const panels = normalizePanels(workspace?.panels, localPanels);
  const mode = normalizeWorkspaceMode(workspace ? workspace.mode : localMode);
  const setPanel = (party: ParticipantParty, visible: boolean) => {
    if (workspace) workspace.setPanelVisible(party, visible);
    else setLocalPanels((old) => ({ ...old, [party]: visible }));
  };
  const setBoth = (visible: boolean) => {
    if (workspace) {
      workspace.setPanelVisible('assistant', visible);
      workspace.setPanelVisible('user', visible);
    } else setLocalPanels({ assistant: visible, user: visible });
  };
  const toggleMode = () => {
    const next: WorkspaceMode = mode === 'screen' ? 'plate' : 'screen';
    if (workspace) workspace.setMode(next);
    else setLocalMode(next);
  };
  return { panels, mode, setPanel, setBoth, toggleMode };
}

function ErosHeader({ supportName, connected, state, mode, toggleMode, panels, setPanel, setBoth, panelsButton }: {
  supportName: string;
  connected: boolean;
  state: string;
  mode: WorkspaceMode;
  toggleMode: () => void;
  panels: ParticipantVisibility;
  setPanel: (party: ParticipantParty, visible: boolean) => void;
  setBoth: (visible: boolean) => void;
  panelsButton: RefObject<HTMLButtonElement | null>;
}) {
  const nextMode = mode === 'screen' ? 'plate' : 'screen';
  return <header className="erosHeader">
    <div className="erosIdentity"><span className="erosBrand">Vigil</span><span className="erosPersona">{supportName}</span></div>
    <div className="erosConnection" role="status" data-connected={connected ? 'true' : 'false'}>{state}</div>
    <div className="erosHeaderActions">
      <button type="button" className="erosMode" aria-label={`Switch to ${nextMode} mode`} onClick={toggleMode}>
        {mode === 'screen' ? 'Plate' : 'Screen'}
      </button>
      <PanelsControl panels={panels} setPanel={setPanel} setBoth={setBoth} panelsButton={panelsButton} />
    </div>
  </header>;
}

function ErosNav({ supportName, focusConversation, openMemory, openTranscript, openOperations }: {
  supportName: string;
  focusConversation: () => void;
  openMemory: () => void;
  openTranscript: () => void;
  openOperations: () => void;
}) {
  return <nav className="erosNav" aria-label="Workspace">
    <button type="button" aria-label="Conversation" aria-current="page" onClick={focusConversation}><span aria-hidden="true">⦿</span>Conversation</button>
    <button type="button" aria-label="Memory" onClick={openMemory}><span aria-hidden="true">◈</span>Memory</button>
    <button type="button" aria-label="Full log" onClick={openTranscript}><span aria-hidden="true">▤</span>Full log</button>
    <button type="button" aria-label="Settings" onClick={openOperations}><span aria-hidden="true">⚙</span>Settings</button>
    <div className="erosWorkingProfile"><span>Working profile</span><button type="button" onClick={openMemory}>{supportName}<span aria-hidden="true">↗</span></button></div>
  </nav>;
}

/** A real session, with two optional presence views. Mounting never enables a model, camera or microphone. */
export function ErosFrame(props: VigilFrameProps) {
  const { session, support, workspace } = props;
  const { panels, mode, setPanel, setBoth, toggleMode } = useErosWorkspaceState(workspace);
  const frame = useRef<HTMLElement | null>(null);
  const panelsButton = useRef<HTMLButtonElement | null>(null);
  const readOnly = observingLine(session) !== '';
  const state = erosConnectionState(session.connected, session.phase, session.error, props.chrome.presentation);
  const hidePanel = (party: ParticipantParty) => {
    // Move focus before unmounting the opener and any media/profile beneath it.
    safeFocus(panelsButton.current);
    setPanel(party, false);
  };
  const supportName = safeDisplayLabel(support.name);
  const focusConversation = () => safeFocus(frame.current?.querySelector<HTMLElement>('[aria-label="Conversation turns"]'));
  return <section ref={frame} className="erosFrame" aria-label="Vigil, Eros frame" data-mode={mode} data-presentation={props.chrome.presentation} data-read-only={readOnly ? 'true' : undefined}>
    <ErosHeader
      supportName={supportName}
      connected={session.connected}
      state={state}
      mode={mode}
      toggleMode={toggleMode}
      panels={panels}
      setPanel={setPanel}
      setBoth={setBoth}
      panelsButton={panelsButton}
    />
    <ErosNav
      supportName={supportName}
      focusConversation={focusConversation}
      openMemory={props.openMemory}
      openTranscript={props.openTranscript}
      openOperations={props.openOperations}
    />
    <div className="erosWorkspace">
      <PresenceStage panels={panels} support={support} operator={props.operator} workspace={workspace} openOperations={props.openOperations} tick={props.tick} reducedMotion={props.reducedMotion} state={state} onHide={hidePanel} />
      <MinimalConversation {...props} />
      <MinimalDock {...props} />
    </div>
  </section>;
}
