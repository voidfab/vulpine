import { avatarRequestFor, VULPI_AVATAR_CLIPS, type AvatarActionPayload, type AvatarRequest, type VigilAvatarVocabulary } from '../portrait/avatarRequest';
import { useCallback, useEffect, useRef, useState } from 'react';
import { INITIAL_LINK_STATE, initialBrowserSttOffer, initialModelSelection, type BrainContextEvent, type DirectVerbRow, type HerdrCommandChallenge, type HerdrPaneFocusChallenge, type LinkState, type LiveSessionsEvent, type UpdateNeeded, type VoiceDiagnosticEntry } from '@voidfab/vulpine-voice-client';
import { CLOSED_MOUTH, initialPanelPending, initialPluginStates, initialToolActivity, initialTurnLog, reduceTurnLog, type MouthReading, type PanelPendingState, type PluginStates, type RenderFrame, type RigReport, type ToolActivityState, type TurnLog, type TurnLogInput } from '@voidfab/vulpine-voice-client/presentation';
import { initialWireNotices, type WireNotices } from '@voidfab/vulpine-voice-ui-state';
import { conversationSampleWanted, sampleTurnLog } from '../conversationSample';
import { fallbackCharacter } from '../portrait/faces';
import type { RustVoiceGatewayClient, StreamingAudioPlayer, VigilCharacterInfo, VigilPhase } from '../services/gatewayClient';
import { browserStorage, observeSwitchOf, storedMotionPlan, storedObserve, storedRoom } from '../settings';
import { vigilEnv } from '../vigilEnv';
import type { ActionNotice } from './actionGate';
import type { AvatarSendStatus } from './avatarSend';
import type { CueNotice } from './cueNotices';
import { safeMonoNowMs, safeWallNowMs } from '../safeClock';
import { createAvatarSendController, createBoundedDeadlineController, createCueNoticeDecayController, createPanelPendingExpiryController, createPlaybackLevelSamplerController, createWireNoticeExpiryController, effectiveLinkClockMs, initialLinkClockAnchor, reconcileLinkClockAnchor, type AvatarSendController, type BoundedDeadlineController, type CueNoticeDecayController, type LinkClockAnchor, type PanelPendingExpiryController, type PlaybackLevelSamplerController, type VigilNotice, type WireNoticeExpiryController } from './gatewaySignals';
import { pageObserveSwitch } from './observeSession';
import type { PanelRequest } from './panelRequest';
import { storedReplyNotice, type ReplyNoticeState } from './replyNotice';
import { createReplyNoticeCoordinator, createReplyNoticeLifecycleController, type ReplyNoticeCoordinator, type ReplyNoticeLifecycleController } from './replyNoticeRound2';
import { NO_VOICE_PROFILES, pageClientSttSwitch } from './sessionChoices';
import { useDisposableController } from './vigilMicLifecycle';

/** `observed`: a line of the session this page observes (read only); `turnId` keys its reply line. */
export type TranscriptLine = { speaker: string; text: string; at: string; observed?: true; turnId?: string };

export const now = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

function useCueNoticeDecay(cueNotice: CueNotice | null, clear: () => void) {
  const clearRef = useRef(clear);
  clearRef.current = clear;
  const controllerRef = useDisposableController<CueNoticeDecayController>(() =>
    createCueNoticeDecayController(() => clearRef.current()),
  );
  useEffect(() => {
    controllerRef.current?.sync(cueNotice);
  }, [cueNotice]);
}

function usePanelPendingNow(panelPending: PanelPendingState): number {
  const [tick, setTick] = useState(0);
  const renderedAtMs = safeWallNowMs();
  const controllerRef = useDisposableController<PanelPendingExpiryController>(() =>
    createPanelPendingExpiryController(() => setTick((count) => count + 1)),
  );
  useEffect(() => {
    controllerRef.current?.sync(panelPending, renderedAtMs);
  }, [panelPending, tick, renderedAtMs]);
  return renderedAtMs;
}

function useWireNoticeExpiry(
  connected: boolean,
  wireNotices: WireNotices,
  toolActivityState: ToolActivityState,
): void {
  const [tick, setTick] = useState(0);
  const controllerRef = useDisposableController<WireNoticeExpiryController>(() =>
    createWireNoticeExpiryController(() => setTick((count) => count + 1)),
  );
  useEffect(() => {
    controllerRef.current?.sync(connected, wireNotices, toolActivityState);
  }, [connected, wireNotices, toolActivityState, tick]);
}

function useBoundedDeadlineClear<T extends { expiresAtMs: number }>(
  value: T | null,
  clear: () => void,
): void {
  const clearRef = useRef(clear);
  clearRef.current = clear;
  const controllerRef = useDisposableController<BoundedDeadlineController>(() =>
    createBoundedDeadlineController(() => clearRef.current()),
  );
  useEffect(() => {
    controllerRef.current?.sync(value ? value.expiresAtMs : null);
  }, [value]);
}

function useLinkCountdownClock(link: LinkState): [number, (nowMs: number) => void] {
  const [linkClock, setLinkClock] = useState(() => ({ wallMs: safeWallNowMs(), tick: 0 }));
  const anchorRef = useRef<LinkClockAnchor>(initialLinkClockAnchor(safeMonoNowMs()));
  const monoNow = safeMonoNowMs();
  anchorRef.current = reconcileLinkClockAnchor(anchorRef.current, link, linkClock.wallMs, monoNow);
  const reconnectScheduled = !link.linked && link.attempt > 0;
  useEffect(() => {
    if (!reconnectScheduled) return;
    const timer = window.setInterval(() => setLinkClock((prev) => ({ wallMs: safeWallNowMs(), tick: prev.tick + 1 })), 1_000);
    return () => window.clearInterval(timer);
  }, [reconnectScheduled]);
  const noteReconnect = useCallback((wallMs: number) => {
    anchorRef.current = { attempt: -1, delayMs: -1, scheduledAtMs: null, baseMs: null, monoMs: safeMonoNowMs() };
    setLinkClock((prev) => ({ wallMs: safeWallNowMs(wallMs), tick: prev.tick + 1 }));
  }, []);
  const linkClockMs = effectiveLinkClockMs(
    anchorRef.current.baseMs,
    anchorRef.current.monoMs,
    linkClock.wallMs,
    monoNow,
  );
  return [linkClockMs, noteReconnect];
}

function useReplyNoticeLifecycle(
  ensureCoordinator: () => ReplyNoticeCoordinator,
  coordinatorRef: { current: ReplyNoticeCoordinator | null },
): void {
  const ensureRef = useRef(ensureCoordinator);
  ensureRef.current = ensureCoordinator;
  const controllerRef = useDisposableController<ReplyNoticeLifecycleController>(() => {
    const controller = createReplyNoticeLifecycleController(() => ensureRef.current(), coordinatorRef);
    controller.start();
    return controller;
  });
  useEffect(() => {
    controllerRef.current?.start();
  }, [controllerRef, coordinatorRef]);
}

export function usePlaybackLevelSampler(
  playbackLive: boolean,
  player: { current: StreamingAudioPlayer | undefined },
  observeSwitch: string | true | null,
  room: string,
  bindGeneration: number,
  setOutputLevel: (level: number) => void,
  setOutputMouth: (mouth: MouthReading) => void,
): void {
  const setLevelRef = useRef(setOutputLevel);
  const setMouthRef = useRef(setOutputMouth);
  setLevelRef.current = setOutputLevel;
  setMouthRef.current = setOutputMouth;
  const controllerRef = useDisposableController<PlaybackLevelSamplerController>(() =>
    createPlaybackLevelSamplerController(
      (level) => setLevelRef.current(level),
      (mouth) => setMouthRef.current(mouth),
    ),
  );
  useEffect(() => {
    controllerRef.current?.sync(playbackLive, player.current, bindGeneration);
  }, [controllerRef, playbackLive, observeSwitch, room, bindGeneration, player]);
}

export type SessionRefBag = {
  bridge: { current: RustVoiceGatewayClient | undefined };
  player: { current: StreamingAudioPlayer | undefined };
  charactersRef: { current: VigilCharacterInfo[] };
  connectedRef: { current: boolean };
  phaseRef: { current: VigilPhase };
  supportCharacterRef: { current: string };
  assistantText: { current: string };
  assistantLineIndex: { current: number | null };
  activeTurnId: { current: string | null };
  sessionConfirmed: { current: boolean };
  typedSeq: { current: number };
  actionSeq: { current: number };
  wireNoticesRef: { current: WireNotices };
  motionPlan: { current: boolean };
  replyNoticeCoordinator: { current: ReplyNoticeCoordinator | null };
};

export function createSessionRefBag(): SessionRefBag {
  return {
    bridge: { current: undefined },
    player: { current: undefined },
    charactersRef: { current: [] },
    connectedRef: { current: false },
    phaseRef: { current: 'idle' },
    supportCharacterRef: { current: fallbackCharacter },
    assistantText: { current: '' },
    assistantLineIndex: { current: null },
    activeTurnId: { current: null },
    sessionConfirmed: { current: false },
    typedSeq: { current: 0 },
    actionSeq: { current: 0 },
    wireNoticesRef: { current: initialWireNotices },
    motionPlan: { current: storedMotionPlan({ search: window.location.search, storage: browserStorage() }) },
    replyNoticeCoordinator: { current: null },
  };
}

export function useVigilBindSettings(refs: SessionRefBag) {
  const [observeSwitch, setObserveSwitch] = useState(() => pageObserveSwitch() ?? observeSwitchOf(storedObserve(browserStorage())));
  const [clientStt] = useState(() => pageClientSttSwitch());
  const [room, setRoom] = useState(() => storedRoom({ search: window.location.search, storage: browserStorage() }));
  const [bindGeneration, setBindGeneration] = useState(0);
  const [replyNoticeOn, setReplyNoticeOn] = useState(() => storedReplyNotice(browserStorage()));
  const [replyNoticeState, setReplyNoticeState] = useState<ReplyNoticeState>(() => (storedReplyNotice(browserStorage()) ? 'waiting' : 'off'));
  const ensureReplyNoticeCoordinator = () => {
    if (!refs.replyNoticeCoordinator.current) {
      refs.replyNoticeCoordinator.current = createReplyNoticeCoordinator({
        storage: browserStorage(),
        registerWebPush: (endpoint) => refs.bridge.current?.registerWebPush(endpoint) ?? false,
        onResumeReplies: ({ turnId, source }) => {
          refs.bridge.current?.trace('reply_notice_resume_requested', { turnId, source });
          refs.bridge.current?.requestState();
        },
        onStateChange: (snapshot) => {
          setReplyNoticeState(snapshot.state);
        },
      });
    }
    return refs.replyNoticeCoordinator.current;
  };
  useReplyNoticeLifecycle(ensureReplyNoticeCoordinator, refs.replyNoticeCoordinator);
  const initialAutoMicEnabled = observeSwitch === null && !clientStt && vigilEnv(import.meta.env, 'AUTO_MIC') !== 'false';
  return {
    observeSwitch,
    setObserveSwitch,
    clientStt,
    room,
    setRoom,
    bindGeneration,
    setBindGeneration,
    replyNoticeOn,
    setReplyNoticeOn,
    replyNoticeState,
    setReplyNoticeState,
    ensureReplyNoticeCoordinator,
    initialAutoMicEnabled,
  };
}

export function useVigilConversationState(initialAutoMicEnabled: boolean, refs: SessionRefBag) {
  const [phase, setPhaseState] = useState<VigilPhase>('idle');
  const setPhase = useCallback((next: VigilPhase | ((prev: VigilPhase) => VigilPhase)) => {
    const resolved = typeof next === 'function' ? next(refs.phaseRef.current) : next;
    refs.phaseRef.current = resolved;
    setPhaseState(resolved);
  }, [refs]);
  const [transcript, setTranscript] = useState<TranscriptLine[]>([{ speaker: 'System', text: 'Vigil receiver ready. Open Memory to choose support.', at: now() }]);
  const [assistantResponse, setAssistantResponse] = useState(initialAutoMicEnabled ? 'Mic auto-starting...' : 'Awaiting frequency activation.');
  const [supportCharacter, setSupportCharacterState] = useState<string>(fallbackCharacter);
  const setSupportCharacter = useCallback((next: string | ((prev: string) => string)) => {
    const resolved = typeof next === 'function' ? next(refs.supportCharacterRef.current) : next;
    refs.supportCharacterRef.current = resolved;
    setSupportCharacterState(resolved);
  }, [refs]);
  const [characters, setCharactersState] = useState<VigilCharacterInfo[]>([]);
  const setCharacters = useCallback((next: VigilCharacterInfo[] | ((prev: VigilCharacterInfo[]) => VigilCharacterInfo[])) => {
    const resolved = typeof next === 'function' ? next(refs.charactersRef.current) : next;
    refs.charactersRef.current = resolved;
    setCharactersState(resolved);
  }, [refs]);
  const [liveCaption, setLiveCaption] = useState('');
  const [outputLevel, setOutputLevel] = useState(0);
  const [outputMouth, setOutputMouth] = useState<MouthReading>(CLOSED_MOUTH);
  const [playbackLive, setPlaybackLive] = useState(false);
  const [turnLog, setTurnLog] = useState<TurnLog>(() => (conversationSampleWanted(window.location.search) ? sampleTurnLog(safeWallNowMs()) : initialTurnLog));
  const logTurn = useCallback((input: TurnLogInput) => setTurnLog((log) => reduceTurnLog(log, input, safeWallNowMs())), []);
  useEffect(() => { refs.phaseRef.current = phase; }, [phase, refs]);
  useEffect(() => { refs.supportCharacterRef.current = supportCharacter; }, [supportCharacter, refs]);
  useEffect(() => { refs.charactersRef.current = characters; }, [characters, refs]);
  return {
    phase,
    setPhase,
    transcript,
    setTranscript,
    assistantResponse,
    setAssistantResponse,
    supportCharacter,
    setSupportCharacter,
    characters,
    setCharacters,
    liveCaption,
    setLiveCaption,
    outputLevel,
    setOutputLevel,
    outputMouth,
    setOutputMouth,
    playbackLive,
    setPlaybackLive,
    turnLog,
    logTurn,
  };
}

export function useVigilGatewayMetadataState(refs: SessionRefBag) {
  const [voiceProfiles, setVoiceProfiles] = useState(NO_VOICE_PROFILES);
  const [liveSessions, setLiveSessions] = useState<LiveSessionsEvent | null>(null);
  const [directVerbs, setDirectVerbs] = useState<DirectVerbRow[] | null>(null);
  const [brainContext, setBrainContext] = useState<BrainContextEvent | null>(null);
  const [observing, setObserving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updateNeeded, setUpdateNeeded] = useState<UpdateNeeded | null>(null);
  const [connected, setConnectedState] = useState(false);
  const setConnected = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === 'function' ? next(refs.connectedRef.current) : next;
    refs.connectedRef.current = resolved;
    setConnectedState(resolved);
  }, [refs]);
  const [modelSelection, setModelSelection] = useState(initialModelSelection);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [showStatus, setShowStatus] = useState(true);
  const [sessionId, setSessionId] = useState('');
  const [diagnostics, setDiagnostics] = useState<VoiceDiagnosticEntry[]>([]);
  const [link, setLink] = useState(INITIAL_LINK_STATE);
  const [linkClockMs, setLinkClockMs] = useLinkCountdownClock(link);
  const [actionNotice, setActionNotice] = useState<ActionNotice | null>(null);
  const answer = (text: string) => setActionNotice({ text, seq: ++refs.actionSeq.current });
  useEffect(() => { refs.connectedRef.current = connected; }, [connected, refs]);
  return {
    voiceProfiles,
    setVoiceProfiles,
    liveSessions,
    setLiveSessions,
    directVerbs,
    setDirectVerbs,
    brainContext,
    setBrainContext,
    observing,
    setObserving,
    error,
    setError,
    updateNeeded,
    setUpdateNeeded,
    connected,
    setConnected,
    modelSelection,
    setModelSelection,
    availableModels,
    setAvailableModels,
    showStatus,
    setShowStatus,
    sessionId,
    setSessionId,
    diagnostics,
    setDiagnostics,
    link,
    setLink,
    linkClockMs,
    setLinkClockMs,
    actionNotice,
    answer,
  };
}

export function useVigilVisualOverlays(connected: boolean, refs: Pick<SessionRefBag, 'wireNoticesRef'>) {
  const [herdrFocusChallenge, setHerdrFocusChallenge] = useState<HerdrPaneFocusChallenge | null>(null);
  const [herdrCommandChallenge, setHerdrCommandChallenge] = useState<HerdrCommandChallenge | null>(null);
  const clearHerdrFocusChallenge = useCallback(() => setHerdrFocusChallenge(null), []);
  const clearHerdrCommandChallenge = useCallback(() => setHerdrCommandChallenge(null), []);
  useBoundedDeadlineClear(herdrFocusChallenge, clearHerdrFocusChallenge);
  useBoundedDeadlineClear(herdrCommandChallenge, clearHerdrCommandChallenge);
  const [gatewayMood, setGatewayMood] = useState('');
  const [notice, setNotice] = useState<VigilNotice | null>(null);
  const [cueNotice, setCueNotice] = useState<CueNotice | null>(null);
  const clearCueNotice = useCallback(() => setCueNotice(null), []);
  useCueNoticeDecay(cueNotice, clearCueNotice);
  const [panelRequest, setPanelRequest] = useState<PanelRequest | null>(null);
  const [render, setRender] = useState<RenderFrame | null>(null);
  const dismissRender = useCallback(() => setRender(null), []);
  const showRender = useCallback((frame: RenderFrame) => setRender(frame), []);
  const [panelPending, setPanelPending] = useState(initialPanelPending);
  const pendingNow = usePanelPendingNow(panelPending);
  const [toolActivityState, setToolActivityState] = useState(initialToolActivity);
  const [wireNotices, setWireNoticesState] = useState(initialWireNotices);
  const setWireNotices = useCallback((next: WireNotices | ((prev: WireNotices) => WireNotices)) => {
    const resolved = typeof next === 'function' ? next(refs.wireNoticesRef.current) : next;
    refs.wireNoticesRef.current = resolved;
    setWireNoticesState(resolved);
  }, [refs]);
  useEffect(() => { refs.wireNoticesRef.current = wireNotices; }, [wireNotices, refs]);
  useWireNoticeExpiry(connected, wireNotices, toolActivityState);
  const [browserSttOffer, setBrowserSttOffer] = useState(initialBrowserSttOffer);
  const [pluginStates, setPluginStates] = useState<PluginStates>(initialPluginStates);
  return {
    herdrFocusChallenge,
    setHerdrFocusChallenge,
    herdrCommandChallenge,
    setHerdrCommandChallenge,
    gatewayMood,
    setGatewayMood,
    notice,
    setNotice,
    cueNotice,
    setCueNotice,
    panelRequest,
    setPanelRequest,
    render,
    setRender,
    dismissRender,
    showRender,
    panelPending,
    setPanelPending,
    pendingNow,
    toolActivityState,
    setToolActivityState,
    wireNotices,
    setWireNotices,
    browserSttOffer,
    setBrowserSttOffer,
    pluginStates,
    setPluginStates,
  };
}

export function useVigilAvatarRig(bridge: { current: RustVoiceGatewayClient | undefined }) {
  const [avatarRequest, setAvatarRequest] = useState<AvatarRequest | null>(null);
  const [avatarSend, setAvatarSend] = useState<AvatarSendStatus | null>(null);
  const avatarSendController = useDisposableController<AvatarSendController>(() =>
    createAvatarSendController(setAvatarSend),
  );
  const rigRef = useRef<{
    avatarActionListeners: { current: Set<(action: AvatarActionPayload) => void> };
    rigReport: { current: RigReport | null };
    rigVocabulary: { current: VigilAvatarVocabulary | null };
    avatarNames: { current: readonly string[] };
    rigPresent: { current: boolean };
  } | null>(null);
  const rig = (rigRef.current ??= {
    avatarActionListeners: { current: new Set<(action: AvatarActionPayload) => void>() },
    rigReport: { current: null },
    rigVocabulary: { current: null },
    avatarNames: { current: VULPI_AVATAR_CLIPS },
    rigPresent: { current: false },
  });
  const onAvatarAction = useCallback((listener: (action: AvatarActionPayload) => void) => {
    rig.avatarActionListeners.current.add(listener);
    return () => { rig.avatarActionListeners.current.delete(listener); };
  }, [rig]);
  const reportRig = useCallback((report: RigReport) => {
    rig.rigReport.current = report;
    bridge.current?.reportRig(report);
  }, [bridge, rig]);
  const redeclareAvatar = useCallback((vocabulary: VigilAvatarVocabulary) => {
    rig.rigVocabulary.current = vocabulary;
    rig.avatarNames.current = vocabulary.play_animation;
    bridge.current?.redeclareAvatarVocabulary(vocabulary);
  }, [bridge, rig]);
  const setAvatarRigPresent = useCallback((present: boolean) => {
    rig.rigPresent.current = present;
    bridge.current?.setAvatarRigPresent(present);
  }, [bridge, rig]);
  const requestAvatar = useCallback((action: AvatarActionPayload) => {
    const request = avatarRequestFor(action, safeMonoNowMs(), rig.avatarNames.current);
    if (request === 'clear') setAvatarRequest(null);
    else if (request) setAvatarRequest(request);
  }, [rig]);
  return {
    avatarRequest,
    setAvatarRequest,
    avatarSend,
    avatarSendController,
    avatarActionListeners: rig.avatarActionListeners,
    rigReport: rig.rigReport,
    rigVocabulary: rig.rigVocabulary,
    avatarNames: rig.avatarNames,
    rigPresent: rig.rigPresent,
    onAvatarAction,
    reportRig,
    redeclareAvatar,
    setAvatarRigPresent,
    requestAvatar,
  };
}
