import { useCallback, useEffect, useRef, useState } from 'react';
import { serializeVoiceDiagnostics } from '@voidfab/vulpine-voice-client';
import { vigilRuntimeConfig } from './services/gatewayClient';
import { sfx } from './services/sfx';
import { transcriptOpenAfter } from './session/panelRequest';
import { VIGIL_AVATAR_VOCABULARY, vocabularyFor, type VigilAvatarVocabulary } from './portrait/avatarRequest';
import { transcriptMetadataText, transcriptToVerbatimText } from './transcriptText';
import { frameFor } from './frame/registry';
import type { ParticipantParty, VigilFrameId, VigilFrameProps, WorkspaceControls, WorkspaceMode } from './frame/types';
import { readWorkspacePreferences, saveWorkspacePreferences, workspaceSceneDemand } from './frame/workspacePreferences';
import { browserStorage } from './settings';
import { conversationSampleWanted } from './conversationSample';
import type { OperationsTab } from './operations/OperationsPanel';
import { useShowOpens } from './render/openOnShow';
import { useVigilOptions, type VigilOptions } from './operations/vigilOptions';

const READY_RIG_KINDS = new Set(['clip', 'atlas', 'canvas', 'matrix']);

function isAvatarRigReady(supportRig: VigilOptions['supportRig']): boolean {
  if (!supportRig) return false;
  if (READY_RIG_KINDS.has(supportRig.kind)) return true;
  return supportRig.kind === 'live2d' && !!supportRig.plan;
}

function useAvatarVocabularySync(
  vigil: Pick<VigilFrameProps['session'], 'redeclareAvatar' | 'setAvatarRigPresent'>,
  supportRig: VigilOptions['supportRig'],
  assistantVisible: boolean,
) {
  const { redeclareAvatar, setAvatarRigPresent } = vigil;
  const declared = useRef<VigilAvatarVocabulary>(VIGIL_AVATAR_VOCABULARY);
  useEffect(() => {
    setAvatarRigPresent(assistantVisible && isAvatarRigReady(supportRig));
    const vocabulary = vocabularyFor(assistantVisible ? supportRig : undefined);
    if (JSON.stringify(vocabulary) === JSON.stringify(declared.current)) return;
    declared.current = vocabulary;
    redeclareAvatar(vocabulary);
  }, [supportRig, assistantVisible, redeclareAvatar, setAvatarRigPresent]);
}

export function useCopyNotice(actionNotice: VigilFrameProps['session']['actionNotice']) {
  const [copyNotice, setCopyNotice] = useState('');
  useEffect(() => {
    if (!copyNotice) return;
    const t = window.setTimeout(() => setCopyNotice(''), 3500);
    return () => window.clearTimeout(t);
  }, [copyNotice]);
  useEffect(() => {
    if (actionNotice) setCopyNotice(actionNotice.text);
  }, [actionNotice]);
  return { copyNotice, setCopyNotice };
}

export function useSceneTick(prefersReducedMotion: boolean, sceneClockRequested: boolean): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (prefersReducedMotion || !sceneClockRequested) return;
    const t = window.setInterval(() => setTick((x) => x + 1), 50);
    return () => window.clearInterval(t);
  }, [prefersReducedMotion, sceneClockRequested]);
  return tick;
}

export function useVigilWorkspace({ vigil, activeFrame, isWorkspace, setCopyNotice }: {
  vigil: VigilFrameProps['session'];
  activeFrame: VigilFrameId;
  isWorkspace: boolean;
  setCopyNotice: (text: string) => void;
}) {
  const [workspacePreferences, setWorkspacePreferences] = useState(() => readWorkspacePreferences(browserStorage()));
  const [avatarActivation, setAvatarActivation] = useState({ enabled: false, revision: 0 });
  const scene = workspaceSceneDemand({
    portraits: frameFor(activeFrame).portraits !== false,
    workspace: isWorkspace,
    panels: workspacePreferences.panels,
    avatarEnabled: avatarActivation.enabled,
  });
  const portraitSceneRequested = scene.assistant || scene.user;
  useEffect(() => { saveWorkspacePreferences(browserStorage(), workspacePreferences); }, [workspacePreferences]);

  const options = useVigilOptions(vigil, setCopyNotice, scene.assistant, avatarActivation.revision);
  const { start: startCamera, stop: stopCamera, state: cameraState } = options.camera;
  useEffect(() => { if (!scene.user) stopCamera(); }, [scene.user, cameraState, stopCamera]);

  const setPanelVisible = useCallback((party: ParticipantParty, visible: boolean) => {
    if (party === 'user' && !visible) stopCamera();
    if (party === 'assistant' && !visible) setAvatarActivation((previous) => ({ ...previous, enabled: false }));
    setWorkspacePreferences((previous) => (
      previous.panels[party] === visible
        ? previous
        : { ...previous, panels: { ...previous.panels, [party]: visible } }
    ));
  }, [stopCamera]);
  const setWorkspaceMode = useCallback((mode: WorkspaceMode) => {
    setWorkspacePreferences((previous) => (previous.mode === mode ? previous : { ...previous, mode }));
  }, []);
  const loadAvatar = useCallback(() => {
    setPanelVisible('assistant', true);
    setAvatarActivation((previous) => ({ enabled: true, revision: previous.revision + 1 }));
  }, [setPanelVisible]);
  const unloadAvatar = useCallback(() => setAvatarActivation((previous) => ({ ...previous, enabled: false })), []);
  const startVisibleCamera = useCallback(() => {
    setPanelVisible('user', true);
    return startCamera();
  }, [setPanelVisible, startCamera]);

  useAvatarVocabularySync(vigil, options.supportRig, scene.assistant);

  const workspaceControls: Omit<WorkspaceControls, 'profiles'> = {
    panels: workspacePreferences.panels,
    setPanelVisible,
    mode: workspacePreferences.mode,
    setMode: setWorkspaceMode,
    avatarEnabled: avatarActivation.enabled,
  };
  const profileActions = { loadAvatar, unloadAvatar, startVisibleCamera };
  return { options, scene, portraitSceneRequested, workspaceControls, profileActions };
}

async function writeTranscriptToClipboard(
  vigil: VigilFrameProps['session'],
  dialogLines: VigilFrameProps['dialogLines'],
  setCopyNotice: (text: string) => void,
) {
  const transcript = transcriptToVerbatimText(dialogLines);
  const text = [transcriptMetadataText(vigil), transcript].filter(Boolean).join('\n\n');
  if (!transcript) {
    setCopyNotice('No dialogue transcript to copy.');
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    setCopyNotice(`Copied ${dialogLines.length} transcript ${dialogLines.length === 1 ? 'line' : 'lines'} with metadata.`);
  } catch (error) {
    setCopyNotice(`Copy failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function writeDiagnosticsToClipboard(
  vigil: VigilFrameProps['session'],
  setCopyNotice: (text: string) => void,
) {
  const report = serializeVoiceDiagnostics({
    capturedAt: new Date().toISOString(),
    runtime: vigilRuntimeConfig,
    status: {
      connected: vigil.connected,
      phase: vigil.phase,
      sessionId: vigil.sessionId || null,
      character: vigil.supportCharacter,
      model: vigil.llmModel || null,
      autoMic: vigil.autoMicEnabled,
      microphone: vigil.sttStatus,
    },
    events: vigil.diagnostics,
  });
  try {
    await navigator.clipboard.writeText(report);
    setCopyNotice(`Copied ${vigil.diagnostics.length} diagnostic events.`);
  } catch (error) {
    setCopyNotice(`Diagnostics copy failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function useVigilClipboard(
  vigil: VigilFrameProps['session'],
  dialogLines: VigilFrameProps['dialogLines'],
  setCopyNotice: (text: string) => void,
) {
  return {
    copyTranscript: () => writeTranscriptToClipboard(vigil, dialogLines, setCopyNotice),
    copyDiagnostics: () => writeDiagnosticsToClipboard(vigil, setCopyNotice),
  };
}

export function useVigilOverlays({ vigil, presentation, herdrCount, openOnShow, placement }: {
  vigil: VigilFrameProps['session'];
  presentation: 'minimal' | 'legacy';
  herdrCount: number;
  openOnShow: boolean;
  placement: VigilOptions['settings']['panels']['placement'];
}) {
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [operations, setOperations] = useState<OperationsTab | null>(null);
  const [transcriptOpen, setTranscriptOpen] = useState(() => conversationSampleWanted(window.location.search));

  const openMemory = () => {
    if (presentation === 'legacy') {
      sfx.unlock();
      void sfx.play('radio_window_open');
    }
    setOperations(null);
    setMemoryOpen(true);
  };
  const closeMemory = useCallback(() => {
    if (presentation === 'legacy') void sfx.play('radio_window_close');
    setMemoryOpen(false);
  }, [presentation]);
  const selectMemory = (id: string) => {
    if (presentation === 'legacy') void sfx.play('radio_select');
    vigil.switchCharacter(id);
    setMemoryOpen(false);
  };
  const openOperations = (tab: OperationsTab = herdrCount > 0 ? 'session' : 'look') => setOperations(tab);
  const closeOperations = useCallback(() => setOperations(null), []);
  const openTranscript = useCallback(() => setTranscriptOpen(true), []);
  const closeTranscript = useCallback(() => setTranscriptOpen(false), []);

  const panelRequest = vigil.panelRequest;
  useEffect(() => {
    if (panelRequest) setTranscriptOpen(transcriptOpenAfter(panelRequest.op));
  }, [panelRequest]);

  useShowOpens(
    vigil.render?.renderId ?? null,
    { openOnShow, placement, logOpen: transcriptOpen || presentation === 'minimal' },
    openTranscript,
  );

  return {
    memoryOpen,
    operations,
    transcriptOpen,
    openMemory,
    closeMemory,
    selectMemory,
    openOperations,
    closeOperations,
    openTranscript,
    closeTranscript,
  };
}
