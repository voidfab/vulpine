// Vigil — a conversation-first web frontend on the Client Core, with selectable frames,
// optional portraits and a transcript drawer. `bun run dev` serves it with Vite.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { basePaletteForMood, effectiveMood, isMood, readPlugins } from '@voidfab/vulpine-voice-client/presentation';
import './styles.css';
import './frames.css';
import './frame/erosFonts.css';
import { vigilRuntimeConfig } from './services/gatewayClient';
import { sfx } from './services/sfx';
import { HerdrFocusConfirmationDialog } from './HerdrFocusConfirmationDialog';
import { HerdrCommandConfirmationDialog } from './HerdrCommandConfirmationDialog';
import { vigilPortraitActivity, vigilVoiceChrome } from './voiceChrome';
import { useVigilSession } from './session/useVigilSession';
import { displaySpeakerName, operatorFace, supportFaceFor } from './portrait/faces';
import { characterFor } from './portrait/faceFrames';
import { PortraitScreen } from './portrait/PortraitScreen';
import { frameFor, initialFramePreference, resolveFrame, type VigilFrameChoice } from './frame/registry';
import type { VigilDevice, VigilFrameId, VigilFrameProps, PortraitReading, WorkspaceControls } from './frame/types';
import { noticeLine, toolTint } from './frame/parts';
import { safeMonoNowMs } from './safeClock';
import { VigilReadingPosition, VigilSttFaultBanner } from './VigilKitChrome';
import { VigilCueIndicator } from './VigilCueIndicator';
import { VigilUpdateNeededNotice } from './VigilUpdateNeededNotice';
import { VigilBrowserStt } from './VigilBrowserStt';
import { useBrowserStt } from './session/useBrowserStt';
import { MemoryPicker } from './memory/MemoryPicker';
import { TranscriptDrawer } from './TranscriptDrawer';
import type { OperationsPanelProps, OperationsTab } from './operations/OperationsPanel';
import { SettingsLoading } from './operations/SettingsLoading';
import { panelSlot } from './render/panelHome';
import type { VigilOptions } from './operations/vigilOptions';
import { WorkspaceProfileControls } from './operations/WorkspaceProfileControls';
// One throwing overlay no longer blanks the live page.
import { ErrorBoundary } from './ErrorBoundary';
import { cleanDisplayText } from './displaySanitize';
import { CameraOnBadge } from './effects/CameraOnBadge';
import { ChipTapKey } from './effects/ChipTapKey';
import { useCopyNotice, useSceneTick, useVigilClipboard, useVigilOverlays, useVigilWorkspace } from './vigilAppHooks';


const FRAME_KEY = 'codec.frame';
const OperationsPanel = lazy(() => import('./operations/OperationsPanel').then((module) => ({ default: module.OperationsPanel })));
const MOOD_KEY = 'codec.mood';
const TUNE_MS = 700;


function readStored(key: string): string {
  try { return window.localStorage.getItem(key) ?? ''; } catch { /* REASON: restricted localStorage access defaults to empty preference */ return ''; }
}
function writeStored(key: string, value: string) {
  try { window.localStorage.setItem(key, value); } catch { /* REASON: private window blocks localStorage write; choice lasts this page */ }
}

/** `?frame=` wins for this page load, then the stored pick, then auto. */
function initialFrameChoice(): VigilFrameChoice {
  return initialFramePreference(window.location.search, readStored(FRAME_KEY));
}

function safeMatchMedia(query: string): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  try {
    return window.matchMedia(query);
  } catch {
    // REASON: restricted environments may reject matchMedia queries
    return null;
  }
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => safeMatchMedia(query)?.matches ?? false);
  useEffect(() => {
    const media = safeMatchMedia(query);
    if (!media) { setMatches(false); return; }
    const sync = () => setMatches(media.matches);
    sync();
    if (typeof media.addEventListener !== 'function') return;
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, [query]);
  return matches;
}

export function resolveStationFrequency(raw: unknown): string {
  return typeof raw === 'string' ? cleanDisplayText(raw) || '140.85' : '140.85';
}

export function tuneStepValue(
  from: number,
  to: number,
  elapsedMs: number,
  durationMs: number,
  targetLabel: string,
): { text: string; done: boolean } {
  if (!Number.isFinite(from) || !Number.isFinite(to) || !Number.isFinite(durationMs) || durationMs <= 0 || !Number.isFinite(elapsedMs)) {
    return { text: targetLabel, done: true };
  }
  const k = Math.max(0, Math.min(1, elapsedMs / durationMs));
  if (k >= 1) return { text: targetLabel, done: true };
  return { text: (from + (to - from) * k).toFixed(2), done: false };
}

/** The frequency rolls from the old station to the new one while the portrait shows static. */
function useTuning(frequency: string, stationId: string, reducedMotion: boolean) {
  const [shown, setShown] = useState(frequency);
  const [tuning, setTuning] = useState(false);
  const previous = useRef({ frequency, stationId });
  useEffect(() => {
    const from = Number.parseFloat(previous.current.frequency);
    const changedStation = previous.current.stationId !== stationId;
    previous.current = { frequency, stationId };
    const to = Number.parseFloat(frequency);
    const canAnimate = changedStation && !reducedMotion && Number.isFinite(from) && Number.isFinite(to) && typeof window.requestAnimationFrame === 'function';
    if (!canAnimate) {
      setShown(frequency);
      setTuning(false);
      return;
    }
    let cancelled = false;
    setTuning(true);
    const start = safeMonoNowMs();
    let raf = 0;
    const step = (now: number) => {
      if (cancelled) return;
      const next = tuneStepValue(from, to, now - start, TUNE_MS, frequency);
      setShown(next.text);
      if (next.done) setTuning(false);
      else raf = window.requestAnimationFrame(step);
    };
    raf = window.requestAnimationFrame(step);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf);
    };
  }, [frequency, stationId, reducedMotion]);
  return { shown, tuning };
}

export function framePresentation(activeFrame: VigilFrameId): Pick<VigilPresentationProps, 'isWorkspace' | 'presentation' | 'settingsTitle'> {
  const isWorkspace = activeFrame === 'eros';
  const presentation = isWorkspace || activeFrame === 'minimal' ? 'minimal' : 'legacy';
  const settingsTitle = presentation === 'minimal' ? 'Settings' : 'Operations';
  return { isWorkspace, presentation, settingsTitle };
}

function playSfxSafe(name: Parameters<typeof sfx.play>[0]): void {
  try {
    void Promise.resolve(sfx.play(name)).catch(() => {
      // REASON: optional UI SFX playback failure must not surface unhandled rejections
    });
  } catch {
    // REASON: optional UI SFX playback failure must not crash frame updates
  }
}

function useHerdrRing(presentation: VigilPresentationProps['presentation'], count: number): void {
  const ringCount = useRef(count);
  useEffect(() => {
    if (presentation === 'legacy' && count > ringCount.current) playSfxSafe('vigil_call');
    ringCount.current = count;
  }, [count, presentation]);
}

function portraitFrameState(error: string | null, base: PortraitReading['state']): PortraitReading['state'] {
  return error ? 'error' : base;
}

export function buildSupportReading({ vigil, options, chrome, portraits, tuning }: {
  vigil: VigilFrameProps['session'];
  options: VigilOptions;
  chrome: VigilFrameProps['chrome'];
  portraits: ReturnType<typeof vigilPortraitActivity>;
  tuning: boolean;
}): PortraitReading {
  const baseState = portraitFrameState(vigil.error, chrome.presentation);
  return {
    set: supportFaceFor(vigil.supportCharacter, vigil.characters),
    name: displaySpeakerName(vigil.supportCharacter, vigil.characters),
    level: chrome.outputLevel,
    mouth: chrome.reducedMotionActive ? undefined : vigil.outputMouth,
    tool: toolTint(vigil),
    // The activity a whole-body rig reads; the rig the `portrait` setting names (absent: the faces)
    activity: vigil.toolActivity.activity,
    ...(options.supportRig ? { rig: options.supportRig } : {}),
    ...(options.supportEffect ? { effect: options.supportEffect } : {}),
    // The routed avatar action's clip (drawn by a clip rig).
    avatar: vigil.avatarRequest,
    // The rig's kind, manifest, state and decode reach the Admin's rig row.
    onRig: options.reportRig,
    active: portraits.support || chrome.presentation === 'thinking',
    state: tuning ? 'tuning' : baseState,
  };
}

export function buildOperatorReading({ vigil, options, chrome, portraits }: {
  vigil: VigilFrameProps['session'];
  options: VigilOptions;
  chrome: VigilFrameProps['chrome'];
  portraits: ReturnType<typeof vigilPortraitActivity>;
}): PortraitReading {
  return {
    set: operatorFace,
    name: 'You',
    level: chrome.inputLevel,
    active: portraits.operator,
    state: portraitFrameState(vigil.error, chrome.presentation),
    // Look → Camera puts the camera in the You position (the effect follows it)
    ...options.operatorFeed,
  };
}

function useFrameReadings({ vigil, options, pinnedMood, prefersReducedMotion, isWorkspace, portraitSceneRequested, presentation }: {
  vigil: VigilFrameProps['session'];
  options: VigilOptions;
  pinnedMood: string;
  prefersReducedMotion: boolean;
  isWorkspace: boolean;
  portraitSceneRequested: boolean;
  presentation: VigilPresentationProps['presentation'];
}) {
  const chrome = vigilVoiceChrome({
    session: vigil.phase,
    inputLevel: vigil.inputLevel,
    outputLevel: vigil.outputLevel,
    error: vigil.error ? { message: vigil.error } : null,
    prefersReducedMotion,
  });
  const plugins = useMemo(() => readPlugins(vigil.pluginStates), [vigil.pluginStates]);
  const moodName = effectiveMood(pinnedMood, vigil.gatewayMood);
  const mood = useMemo(() => ({ name: moodName, palette: basePaletteForMood(moodName) }), [moodName]);
  const portraits = vigilPortraitActivity(chrome.presentation);
  const character = characterFor(vigil.supportCharacter, vigil.characters);
  const staticTuning = chrome.reducedMotionActive || isWorkspace || !portraitSceneRequested;
  const { shown: frequency, tuning } = useTuning(resolveStationFrequency(character?.frequency), vigil.supportCharacter, staticTuning);

  // A blocked pane rings the call once each time the count rises.
  useHerdrRing(presentation, plugins.herdr.count);

  const support = buildSupportReading({ vigil, options, chrome, portraits, tuning });
  const operator = buildOperatorReading({ vigil, options, chrome, portraits });
  return { chrome, plugins, moodName, mood, frequency, support, operator };
}

function lastSystemTranscriptText(transcript: VigilFrameProps['session']['transcript']): string | null {
  for (let i = transcript.length - 1; i >= 0; i -= 1) {
    const line = transcript[i];
    if (typeof line?.speaker === 'string' && line.speaker.toLowerCase() === 'system' && typeof line.text === 'string') {
      return line.text;
    }
  }
  return null;
}

export function resolveSystemNotice({ copyNotice, vigil, presentation }: {
  copyNotice: string;
  vigil: Pick<VigilFrameProps['session'], 'error' | 'notice' | 'toolActivity' | 'wire' | 'transcript' | 'sttStatus'>;
  presentation: VigilPresentationProps['presentation'];
}): string {
  if (copyNotice) return copyNotice;
  const live = noticeLine({ error: vigil.error, notice: vigil.notice, toolActivity: vigil.toolActivity, wire: vigil.wire });
  if (live) return live;
  // Technical bind/startup transcript rows belong in diagnostics, not the default conversation's voice dock.
  if (presentation === 'minimal') return '';
  return lastSystemTranscriptText(vigil.transcript) ?? vigil.sttStatus;
}

function useConversationReadings(vigil: VigilFrameProps['session'], copyNotice: string, presentation: VigilPresentationProps['presentation']) {
  const dialogLines = useMemo(
    () => vigil.transcript.filter((line) => typeof line?.speaker === 'string' && line.speaker.toLowerCase() !== 'system'),
    [vigil.transcript],
  );
  const systemNotice = useMemo(
    () => resolveSystemNotice({ copyNotice, vigil, presentation }),
    [vigil, copyNotice, presentation],
  );
  const { supportCharacter, characters } = vigil;
  // stable, so a streaming reply redraws its own turn and not the whole log
  const speakerName = useCallback((speaker: string | null) => displaySpeakerName(speaker || supportCharacter, characters), [supportCharacter, characters]);
  return { dialogLines, systemNotice, speakerName };
}

type VigilPresentationProps = {
  activeFrame: VigilFrameId;
  isWorkspace: boolean;
  presentation: 'minimal' | 'legacy';
  settingsTitle: string;
  frameProps: VigilFrameProps;
  slot: ReturnType<typeof panelSlot>;
  browserStt: ReturnType<typeof useBrowserStt>;
  copyNotice: string;
  options: VigilOptions;
  workspaceControls: Omit<WorkspaceControls, 'profiles'>;
  profileActions: {
    loadAvatar: () => void;
    unloadAvatar: () => void;
    startVisibleCamera: VigilOptions['camera']['start'];
  };
  transcript: { open: boolean; close: () => void; speakerName: (speaker: string | null) => string };
  memory: { open: boolean; close: () => void; select: (id: string) => void };
  operations: OperationsTab | null;
  settings: Pick<OperationsPanelProps, 'frameChoice' | 'onChooseFrame' | 'pinnedMood' | 'shownMood' | 'onPinMood' | 'onCopyDiagnostics' | 'onClose'>;
};

function buildWorkspaceControls(
  workspaceControls: VigilPresentationProps['workspaceControls'],
  profileActions: VigilPresentationProps['profileActions'],
  options: VigilOptions,
  vigil: VigilFrameProps['session'],
  openMemory: () => void,
): WorkspaceControls {
  const avatar = { enabled: workspaceControls.avatarEnabled, load: profileActions.loadAvatar, unload: profileActions.unloadAvatar };
  const profileOptions = { ...options, camera: { ...options.camera, start: profileActions.startVisibleCamera } };
  return {
    ...workspaceControls,
    profiles: {
      assistant: <WorkspaceProfileControls party="assistant" options={profileOptions} session={vigil} avatar={avatar} openMemory={openMemory} mode={workspaceControls.mode} />,
      user: <WorkspaceProfileControls party="user" options={profileOptions} session={vigil} avatar={avatar} openMemory={openMemory} mode={workspaceControls.mode} />,
    },
  };
}

function renderHerdrChallenges(vigil: VigilFrameProps['session']) {
  return <>
    {/* a confirmation that cannot draw is denied (fail closed): its button says so */}
    {vigil.herdrFocusChallenge && <ErrorBoundary name="Herdr focus confirmation" overlay closeLabel="deny" onClose={() => vigil.decideHerdrFocus(false)}>
      <HerdrFocusConfirmationDialog
        challenge={vigil.herdrFocusChallenge}
        onDecision={vigil.decideHerdrFocus}
      />
    </ErrorBoundary>}
    {vigil.herdrCommandChallenge && <ErrorBoundary name="Herdr command confirmation" overlay closeLabel="deny" onClose={() => vigil.decideHerdrCommand(false)}>
      <HerdrCommandConfirmationDialog
        challenge={vigil.herdrCommandChallenge}
        onDecision={vigil.decideHerdrCommand}
      />
    </ErrorBoundary>}
  </>;
}

function renderOperationsOverlay({ operations, settingsTitle, presentation, vigil, chrome, baseFrameProps, support, operator, tick, settings, options, activeFrame, isWorkspace, workspace }: {
  operations: OperationsTab | null;
  settingsTitle: string;
  presentation: 'minimal' | 'legacy';
  vigil: VigilFrameProps['session'];
  chrome: VigilFrameProps['chrome'];
  baseFrameProps: VigilFrameProps;
  support: PortraitReading;
  operator: PortraitReading;
  tick: number;
  settings: VigilPresentationProps['settings'];
  options: VigilOptions;
  activeFrame: VigilFrameId;
  isWorkspace: boolean;
  workspace: WorkspaceControls;
}) {
  if (!operations) return null;
  const mirror = presentation === 'legacy' ? <>
    <PortraitScreen reading={support} role="support" tick={tick} reducedMotion={chrome.reducedMotionActive} className="mirrorFace" secondary />
    <PortraitScreen reading={operator} role="operator" tick={tick} reducedMotion={chrome.reducedMotionActive} className="mirrorFace" />
  </> : null;
  return <ErrorBoundary name={settingsTitle} overlay onClose={settings.onClose}><Suspense fallback={<SettingsLoading presentation={presentation} onClose={settings.onClose} />}><OperationsPanel
    session={vigil}
    runtime={vigilRuntimeConfig}
    chrome={chrome}
    plugins={baseFrameProps.plugins}
    initialTab={operations}
    mirror={mirror}
    frameChoice={settings.frameChoice}
    activeFrame={activeFrame}
    onChooseFrame={settings.onChooseFrame}
    pinnedMood={settings.pinnedMood}
    shownMood={settings.shownMood}
    onPinMood={settings.onPinMood}
    onCopyTranscript={baseFrameProps.copyTranscript}
    onCopyDiagnostics={settings.onCopyDiagnostics}
    onClose={settings.onClose}
    options={options}
    {...(isWorkspace ? { workspace } : {})}
  /></Suspense></ErrorBoundary>;
}

function renderModalOverlays(props: VigilPresentationProps, workspace: WorkspaceControls) {
  const { activeFrame, isWorkspace, presentation, settingsTitle, frameProps: baseFrameProps, options, transcript, memory, operations, settings } = props;
  const { session: vigil, chrome, support, operator, tick, dialogLines, copyTranscript } = baseFrameProps;
  const panels = options.settings.panels;
  return <>
    {transcript.open && <ErrorBoundary name="Transcript" overlay onClose={transcript.close}>
      <TranscriptDrawer presentation={presentation} lines={dialogLines} liveCaption={vigil.liveCaption} onCopy={copyTranscript} onClose={transcript.close} observing={vigil.observing} log={vigil.turnLog} placement={panels.placement} speakerName={transcript.speakerName} onAnswer={vigil.sendTypedText} />
    </ErrorBoundary>}
    {memory.open && <ErrorBoundary name="Memory" overlay onClose={memory.close}>
      <MemoryPicker
        presentation={presentation}
        characters={vigil.characters}
        current={vigil.supportCharacter}
        faceOf={(id) => supportFaceFor(id, vigil.characters)}
        onCursor={() => { if (presentation === 'legacy') playSfxSafe('radio_cursor'); }}
        onSelect={memory.select}
        onClose={memory.close}
      />
    </ErrorBoundary>}
    {renderOperationsOverlay({ operations, settingsTitle, presentation, vigil, chrome, baseFrameProps, support, operator, tick, settings, options, activeFrame, isWorkspace, workspace })}
  </>;
}

/** Pure slot/overlay assembly: called directly, with no extra React wrappers or state owners. */
export function renderVigilPresentation(props: VigilPresentationProps) {
  const { activeFrame, isWorkspace, presentation, frameProps: baseFrameProps, slot, browserStt, copyNotice, options, workspaceControls, profileActions } = props;
  const { session: vigil, openMemory } = baseFrameProps;
  const panels = options.settings.panels;
  const workspace = buildWorkspaceControls(workspaceControls, profileActions, options, vigil, openMemory);
  const inlinePanel = slot.inline ? <ErrorBoundary name="Render panel" onClose={vigil.dismissRender}>{slot.inline}</ErrorBoundary> : undefined;
  const frameProps: VigilFrameProps = {
    ...baseFrameProps,
    ...(inlinePanel ? { panel: inlinePanel } : {}),
    ...(isWorkspace ? { workspace } : {}),
  };

  return <main className={`shell frame-${activeFrame}`} data-frame={activeFrame} data-mode={isWorkspace ? workspaceControls.mode : undefined} data-panel-look={panels.look}>
    {frameFor(activeFrame).render(frameProps)}
    <VigilUpdateNeededNotice update={vigil.updateNeeded} onRetry={vigil.retryAfterUpdate} />
    <VigilSttFaultBanner wire={vigil.wire} />
    <VigilBrowserStt
      offer={vigil.browserSttOffer}
      loader={browserStt.state}
      device={browserStt.device}
      recording={browserStt.recording}
      onEnable={browserStt.enable}
      onDictate={browserStt.dictate}
    />
    <VigilReadingPosition wire={vigil.wire} />
    <VigilCueIndicator notice={vigil.cueNotice} />
    <ErrorBoundary name="Render panel" onClose={vigil.dismissRender}>
      {slot.floating}
    </ErrorBoundary>
    {copyNotice && presentation === 'legacy' && <p className="vigilToast" role="status">{copyNotice}</p>}
    <CameraOnBadge state={options.camera.state} onStop={options.camera.stop} />
    <ChipTapKey notice={vigil.notice} onTap={() => { vigil.tapNotice(); }} />
    {renderHerdrChallenges(vigil)}
    {renderModalOverlays(props, workspace)}
  </main>;
}

export function App() {
  const vigil = useVigilSession();
  const prefersReducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const phone = useMediaQuery('(max-width: 640px) and (orientation: portrait)');
  const [frameChoice, setFrameChoice] = useState<VigilFrameChoice>(initialFrameChoice);
  const [pinnedMood, setPinnedMood] = useState(() => { const stored = readStored(MOOD_KEY); return isMood(stored) ? stored : ''; });
  const device: VigilDevice = phone ? 'phone' : 'desk';
  const activeFrame = resolveFrame(frameChoice, device);
  const { isWorkspace, presentation, settingsTitle } = framePresentation(activeFrame);

  const { copyNotice, setCopyNotice } = useCopyNotice(vigil.actionNotice);
  const { options, scene, portraitSceneRequested, workspaceControls, profileActions } = useVigilWorkspace({
    vigil, activeFrame, isWorkspace, setCopyNotice,
  });
  const browserStt = useBrowserStt(vigil.sendBrowserDictation, setCopyNotice);
  const sceneClockRequested = isWorkspace ? scene.assistant && options.settings.portrait.kind === 'portrait' : portraitSceneRequested;
  const tick = useSceneTick(prefersReducedMotion, sceneClockRequested);

  const { chrome, plugins, moodName, mood, frequency, support, operator } = useFrameReadings({
    vigil, options, pinnedMood, prefersReducedMotion, isWorkspace, portraitSceneRequested, presentation,
  });
  const { dialogLines, systemNotice, speakerName } = useConversationReadings(vigil, copyNotice, presentation);
  const { copyTranscript, copyDiagnostics } = useVigilClipboard(vigil, dialogLines, setCopyNotice);
  const panels = options.settings.panels;
  const overlays = useVigilOverlays({
    vigil, presentation, herdrCount: plugins.herdr.count, openOnShow: options.settings.openOnShow, placement: panels.placement,
  });

  const chooseFrame = (choice: VigilFrameChoice) => {
    setFrameChoice(choice);
    writeStored(FRAME_KEY, choice);
  };
  const pinMood = (next: string) => {
    const normalized = isMood(next) ? next : '';
    setPinnedMood(normalized);
    writeStored(MOOD_KEY, normalized);
  };

  const slot = panelSlot({
    frame: activeFrame, device, render: vigil.render, pending: vigil.pendingPanel,
    placement: isWorkspace ? 'both' : panels.placement, onDismiss: vigil.dismissRender,
  });
  const frameProps: VigilFrameProps = {
    session: vigil,
    chrome,
    support,
    operator,
    frequency,
    dialogLines,
    systemNotice,
    plugins,
    mood,
    tick,
    reducedMotion: chrome.reducedMotionActive,
    openMemory: overlays.openMemory,
    openOperations: () => overlays.openOperations(),
    copyTranscript,
    openTranscript: overlays.openTranscript,
    openVoice: () => overlays.openOperations('voice'),
  };

  return renderVigilPresentation({
    activeFrame, isWorkspace, presentation, settingsTitle, frameProps, slot, browserStt, copyNotice, options,
    workspaceControls,
    profileActions,
    transcript: { open: overlays.transcriptOpen, close: overlays.closeTranscript, speakerName },
    memory: { open: overlays.memoryOpen, close: overlays.closeMemory, select: overlays.selectMemory },
    operations: overlays.operations,
    settings: {
      frameChoice, onChooseFrame: chooseFrame, pinnedMood, shownMood: moodName, onPinMood: pinMood,
      onCopyDiagnostics: copyDiagnostics, onClose: overlays.closeOperations,
    },
  });
}

const rootElement = typeof document !== 'undefined' ? document.getElementById('root') : null;
if (rootElement) createRoot(rootElement).render(<App />);
