import { useCallback, useEffect, useRef } from 'react';
import { appendVoiceDiagnostic, linkFailureLine, linkWord, sanitizeVoiceDiagnosticUrl } from '@voidfab/vulpine-voice-client';
import { readPanelPending, readToolActivity, type TurnLog } from '@voidfab/vulpine-voice-client/presentation';
import { vigilRuntimeConfig, RustVoiceGatewayClient, StreamingAudioPlayer, type BridgeEvent } from '../services/gatewayClient';
import { sfx } from '../services/sfx';
import { bindVigilPhysicalPlayback } from '../vigilPlaybackAuthority';
import { fallbackCharacter } from '../portrait/faces';
import type { CueNotice } from './cueNotices';
import type { PanelRequest } from './panelRequest';
import { safeWallNowMs } from '../safeClock';
import { vigilWireReading } from './gatewaySignals';
import { useSessionWakeLock } from './useSessionWakeLock';
import { registerVigilWebMcpTools } from '../webmcp/vigilTools';
import { dispatchVigilBridgeEvent } from './vigilSessionEvents';
import { useVigilMicLifecycle } from './vigilMicLifecycle';
import { createVigilSessionActions } from './vigilSessionActions';
import {
  createSessionRefBag,
  now,
  usePlaybackLevelSampler,
  useVigilAvatarRig,
  useVigilBindSettings,
  useVigilConversationState,
  useVigilGatewayMetadataState,
  useVigilVisualOverlays,
  type SessionRefBag,
} from './vigilSessionState';

export type { TranscriptLine } from './vigilSessionState';

/** The Vigil session: Client Core wiring, transcript, mood and plugin state. Frames only read it. */
export function useVigilSession() {
  const refsBox = useRef<SessionRefBag | null>(null);
  const refs = (refsBox.current ??= createSessionRefBag());
  const { bridge, player } = refs;
  const settings = useVigilBindSettings(refs);
  const { observeSwitch, room, bindGeneration, replyNoticeOn, replyNoticeState } = settings;
  const convo = useVigilConversationState(settings.initialAutoMicEnabled, refs);
  const { playbackLive } = convo;
  const meta = useVigilGatewayMetadataState(refs);
  const { connected, sessionId, error, link, linkClockMs } = meta;
  const overlays = useVigilVisualOverlays(connected, refs);
  const { wireNotices, toolActivityState, panelPending, pendingNow } = overlays;
  const avatar = useVigilAvatarRig(bridge);
  const mic = useVigilMicLifecycle({
    initialAutoMicEnabled: settings.initialAutoMicEnabled,
    bridge,
    player,
    phaseRef: refs.phaseRef,
    wireNoticesRef: refs.wireNoticesRef,
    connectedRef: refs.connectedRef,
    now,
    setTranscript: convo.setTranscript,
    answer: meta.answer,
    sfx,
  });
  const { micLive, pttActive, micCaptureError } = mic;

  const actions = createVigilSessionActions({
    connected,
    micFault: mic.micFault,
    pttActive,
    sessionId,
    observeSwitch,
    room,
    replyNoticeOn,
    notice: overlays.notice,
    voiceProfiles: meta.voiceProfiles,
    herdrFocusChallenge: overlays.herdrFocusChallenge,
    herdrCommandChallenge: overlays.herdrCommandChallenge,
    clientStt: settings.clientStt,
    bridge,
    player,
    gatewayMic: mic.gatewayMic,
    phaseRef: refs.phaseRef,
    supportCharacterRef: refs.supportCharacterRef,
    charactersRef: refs.charactersRef,
    assistantText: refs.assistantText,
    assistantLineIndex: refs.assistantLineIndex,
    activeTurnId: refs.activeTurnId,
    sessionConfirmed: refs.sessionConfirmed,
    typedSeq: refs.typedSeq,
    motionPlan: refs.motionPlan,
    wireNoticesRef: refs.wireNoticesRef,
    listeningActive: mic.listeningActive,
    microphoneStarts: mic.microphoneStarts,
    microphoneTimers: mic.microphoneTimers,
    microphoneResumeNotBefore: mic.microphoneResumeNotBefore,
    microphoneHeldByRefusal: mic.microphoneHeldByRefusal,
    autoMicEnabledRef: mic.autoMicEnabledRef,
    autoResumeListeningAfterSwitch: mic.autoResumeListeningAfterSwitch,
    captureGeneration: mic.captureGeneration,
    avatarSendController: avatar.avatarSendController,
    now,
    answer: meta.answer,
    sfx,
    logTurn: convo.logTurn,
    ensureReplyNoticeCoordinator: settings.ensureReplyNoticeCoordinator,
    startListening: mic.startListening,
    autoStartListening: mic.autoStartListening,
    setListening: mic.setListening,
    setPttActive: mic.setPttActive,
    setSttStatus: mic.setSttStatus,
    setPhase: convo.setPhase,
    setLiveCaption: convo.setLiveCaption,
    setSessionId: meta.setSessionId,
    setAssistantResponse: convo.setAssistantResponse,
    setGatewayMood: overlays.setGatewayMood,
    setToolActivityState: overlays.setToolActivityState,
    setConnected: meta.setConnected,
    setObserving: meta.setObserving,
    setLiveSessions: meta.setLiveSessions,
    setNotice: overlays.setNotice,
    setCueNotice: overlays.setCueNotice,
    setPanelPending: overlays.setPanelPending,
    setError: meta.setError,
    setUpdateNeeded: meta.setUpdateNeeded,
    setLink: meta.setLink,
    setHerdrFocusChallenge: overlays.setHerdrFocusChallenge,
    setHerdrCommandChallenge: overlays.setHerdrCommandChallenge,
    setModelSelection: meta.setModelSelection,
    setVoiceProfiles: meta.setVoiceProfiles,
    setTranscript: convo.setTranscript,
    setAutoMicEnabled: mic.setAutoMicEnabled,
    setObserveSwitch: settings.setObserveSwitch,
    setRoom: settings.setRoom,
    setReplyNoticeState: settings.setReplyNoticeState,
    setReplyNoticeOn: settings.setReplyNoticeOn,
    setBindGeneration: settings.setBindGeneration,
    setShowStatus: meta.setShowStatus,
  });

  useEffect(() => {
    player.current = new StreamingAudioPlayer();
    const client = new RustVoiceGatewayClient((event, data) => {
      meta.setDiagnostics((entries) => appendVoiceDiagnostic(entries, 'client', event, data));
    }, observeSwitch, room, replyNoticeOn);
    bridge.current = client;
    const unregisterWebMcp = registerVigilWebMcpTools(client);
    client.setMotionPlan(refs.motionPlan.current);
    if (avatar.rigReport.current) bridge.current.reportRig(avatar.rigReport.current);
    if (avatar.rigVocabulary.current) bridge.current.redeclareAvatarVocabulary(avatar.rigVocabulary.current);
    bridge.current.setAvatarRigPresent(avatar.rigPresent.current);
    const unbindPlayback = bindVigilPhysicalPlayback(player.current, {
      finishAudioPlayback: (turnId, playbackId, playout) => {
        bridge.current?.finishAudioPlayback(turnId, playbackId, playout);
      },
      noteOutputStalled: (lease, stall) => {
        meta.setDiagnostics((entries) => appendVoiceDiagnostic(entries, 'client', 'playback_output_stalled_reported', {
          turnId: lease.turnId,
          edge: stall.edge,
          lagMs: stall.lag_ms,
          contextState: stall.context_state,
        }));
      },
      notePlaying: () => {
        convo.setPlaybackLive(true);
        bridge.current?.trace('playback_playing');
      },
      noteStopped: () => {
        convo.setPlaybackLive(false);
        bridge.current?.trace('playback_stopped');
      },
    });
    player.current.onDebug = (event, data) => bridge.current?.trace(event, data);
    const eventState = { admittedSessionId: '', observedFrom: '' };
    const eventContext = {
      client,
      bridge,
      player,
      gatewayMic: mic.gatewayMic,
      observeSwitch,
      state: eventState,
      now,
      logTurn: convo.logTurn,
      setVoiceProfiles: meta.setVoiceProfiles,
      setPanelPending: overlays.setPanelPending,
      setPanelRequest: overlays.setPanelRequest,
      setDiagnostics: meta.setDiagnostics,
      setCueNotice: overlays.setCueNotice,
      setPluginStates: overlays.setPluginStates,
      setGatewayMood: overlays.setGatewayMood,
      setRender: overlays.setRender,
      setAvatarRequest: avatar.setAvatarRequest,
      avatarSendController: avatar.avatarSendController,
      avatarNames: avatar.avatarNames,
      avatarActionListeners: avatar.avatarActionListeners,
      setNotice: overlays.setNotice,
      setToolActivityState: overlays.setToolActivityState,
      setSupportCharacter: convo.setSupportCharacter,
      setCharacters: convo.setCharacters,
      charactersRef: refs.charactersRef,
      supportCharacterRef: refs.supportCharacterRef,
      fallbackCharacter,
      workspaceOverride: vigilRuntimeConfig.workspace,
      sfx,
      setModelSelection: meta.setModelSelection,
      setAvailableModels: meta.setAvailableModels,
      setError: meta.setError,
      setUpdateNeeded: meta.setUpdateNeeded,
      setConnected: meta.setConnected,
      connectedRef: refs.connectedRef,
      setTranscript: convo.setTranscript,
      assistantText: refs.assistantText,
      assistantLineIndex: refs.assistantLineIndex,
      setAssistantResponse: convo.setAssistantResponse,
      setLiveCaption: convo.setLiveCaption,
      autoMicEnabledRef: mic.autoMicEnabledRef,
      autoResumeListeningAfterSwitch: mic.autoResumeListeningAfterSwitch,
      setHerdrFocusChallenge: overlays.setHerdrFocusChallenge,
      setHerdrCommandChallenge: overlays.setHerdrCommandChallenge,
      phaseRef: refs.phaseRef,
      setPhase: convo.setPhase,
      wireNoticesRef: refs.wireNoticesRef,
      setWireNotices: overlays.setWireNotices,
      setBrowserSttOffer: overlays.setBrowserSttOffer,
      stopCaptureForGate: mic.stopCaptureForGate,
      setSttStatus: mic.setSttStatus,
      micFaultRef: mic.micFaultRef,
      listeningActive: mic.listeningActive,
      microphoneStarts: mic.microphoneStarts,
      microphoneTimers: mic.microphoneTimers,
      activeTurnId: refs.activeTurnId,
      setListening: mic.setListening,
      setPttActive: mic.setPttActive,
      captureGeneration: mic.captureGeneration,
      microphoneResumeNotBefore: mic.microphoneResumeNotBefore,
      autoStartListening: mic.autoStartListening,
      holdMicrophone: mic.holdMicrophone,
      retirePendingAvatarSend: actions.retirePendingAvatarSend,
      setSessionId: meta.setSessionId,
      sessionConfirmed: refs.sessionConfirmed,
      microphoneHeldByRefusal: mic.microphoneHeldByRefusal,
      setLiveSessions: meta.setLiveSessions,
      setDirectVerbs: meta.setDirectVerbs,
      ensureReplyNoticeCoordinator: settings.ensureReplyNoticeCoordinator,
      setBrainContext: meta.setBrainContext,
      setObserving: meta.setObserving,
      retireLivePresentation: actions.retireLivePresentation,
      setPlaybackLive: convo.setPlaybackLive,
      setLink: meta.setLink,
      setLinkClockMs: meta.setLinkClockMs,
    };
    const off = bridge.current.onEvent(async (event: BridgeEvent) => {
      await dispatchVigilBridgeEvent(event, eventContext);
    });
    client.connect();
    const mountSuccessorEpoch = mic.microphoneStarts.current.epoch;
    mic.microphoneTimers.current?.scheduleMount(() => {
      if (!mic.microphoneStarts.current.isSuccessorCurrent(mountSuccessorEpoch)) return;
      mic.autoStartListening('mount');
    });
    return () => {
      off();
      unregisterWebMcp();
      mic.microphoneTimers.current?.cancelAll();
      mic.microphoneHeldByRefusal.current = false;
      mic.autoResumeListeningAfterSwitch.current = false;
      mic.captureGeneration.current += 1;
      mic.gatewayMic.current?.stop();
      player.current?.close();
      unbindPlayback();
      convo.setPlaybackLive(false);
      mic.microphoneStarts.current.cancelSuccessor();
      actions.retirePendingAvatarSend();
      overlays.setHerdrFocusChallenge(null);
      overlays.setHerdrCommandChallenge(null);
      client.dispose();
    };
  }, [observeSwitch, room, bindGeneration, replyNoticeOn]);

  usePlaybackLevelSampler(
    playbackLive,
    player,
    observeSwitch,
    room,
    bindGeneration,
    convo.setOutputLevel,
    convo.setOutputMouth,
  );

  const linkError = linkFailureLine(link, sanitizeVoiceDiagnosticUrl(vigilRuntimeConfig.gatewayUrl), linkClockMs);

  useSessionWakeLock(
    connected && sessionId !== '' && (micLive || pttActive || playbackLive),
    (event, data) => bridge.current?.trace(event, data),
  );

  const listSessions = useCallback(() => bridge.current?.listSessions() ?? false, [bridge]);
  const offersControl = useCallback((type: string) => bridge.current?.offersControl(type) ?? false, [bridge]);
  const activeBrowserSttOffer = settings.clientStt && observeSwitch === null
    ? { offered: true, reason: 'client_speech_slots', sessionId: sessionId || null }
    : overlays.browserSttOffer;
  const renderNowMs = safeWallNowMs();

  return {
    turnLog: convo.turnLog,
    observing: meta.observing,
    avatarRequest: avatar.avatarRequest,
    onAvatarAction: avatar.onAvatarAction,
    reportRig: avatar.reportRig,
    redeclareAvatar: avatar.redeclareAvatar,
    setAvatarRigPresent: avatar.setAvatarRigPresent,
    render: overlays.render,
    dismissRender: overlays.dismissRender,
    pendingPanel: readPanelPending(panelPending, pendingNow),
    browserSttOffer: activeBrowserSttOffer,
    sendBrowserDictation: actions.sendBrowserDictation,
    sendTypedText: actions.sendTypedText,
    phase: convo.phase,
    gatewayMood: overlays.gatewayMood,
    notice: overlays.notice,
    cueNotice: overlays.cueNotice,
    panelRequest: overlays.panelRequest,
    toolActivity: readToolActivity(toolActivityState, renderNowMs),
    wire: vigilWireReading(wireNotices, toolActivityState, renderNowMs),
    pluginStates: overlays.pluginStates,
    transcript: convo.transcript,
    assistantResponse: convo.assistantResponse,
    supportCharacter: convo.supportCharacter,
    characters: convo.characters,
    inputLevel: mic.inputLevel,
    outputLevel: convo.outputLevel,
    outputMouth: convo.outputMouth,
    error: linkError ?? error ?? micCaptureError,
    connected,
    liveCaption: convo.liveCaption,
    sttStatus: mic.sttStatus,
    llmModel: meta.modelSelection.confirmed,
    pendingModel: meta.modelSelection.pending,
    availableModels: meta.availableModels,
    pttActive,
    showStatus: meta.showStatus,
    autoMicEnabled: mic.autoMicEnabled,
    sessionId,
    diagnostics: meta.diagnostics,
    herdrFocusChallenge: overlays.herdrFocusChallenge,
    herdrCommandChallenge: overlays.herdrCommandChallenge,
    decideHerdrFocus: actions.decideHerdrFocus,
    decideHerdrCommand: actions.decideHerdrCommand,
    placeCall: actions.placeCall,
    startPushToTalk: actions.startPushToTalk,
    stopTalking: actions.stopTalking,
    interrupt: actions.interrupt,
    newCall: actions.newCall,
    testCall: actions.testCall,
    toggleStatus: actions.toggleStatus,
    toggleAutoMic: mic.toggleAutoMic,
    micChoice: mic.micChoice,
    micDevices: mic.micDevices,
    chooseMic: mic.chooseMic,
    refreshMicDevices: mic.refreshMicDevices,
    switchCharacter: actions.switchCharacter,
    switchModel: actions.switchModel,
    clearDiagnostics: () => meta.setDiagnostics([]),
    micFault: mic.micFault,
    actionNotice: meta.actionNotice,
    requestAvatar: avatar.requestAvatar,
    showRender: overlays.showRender,
    liveSessions: meta.liveSessions,
    listSessions,
    offersControl,
    observeSwitch,
    link,
    linkRow: linkWord(link, linkClockMs),
    retryMicrophone: mic.retryMicrophone,
    sendAvatar: actions.sendAvatar,
    avatarSend: avatar.avatarSend,
    applyObserveSwitch: actions.applyObserveSwitch,
    room,
    applyRoom: actions.applyRoom,
    reconnect: actions.reconnect,
    setMotionPlan: actions.setMotionPlan,
    voiceProfiles: meta.voiceProfiles,
    switchVoice: actions.switchVoice,
    directVerbs: meta.directVerbs,
    brainContext: meta.brainContext,
    tapNotice: actions.tapNotice,
    replyNotice: { on: replyNoticeOn, state: replyNoticeState },
    setReplyNotice: actions.setReplyNotice,
    updateNeeded: meta.updateNeeded,
    retryAfterUpdate: actions.retryAfterUpdate,
  };
}

/** The conversation log is optional here, so a stand-in session (the showcase's scripted call) needs none; the
 * drawer then draws the transcript lines as turns. */
export type VigilSession = Omit<ReturnType<typeof useVigilSession>, 'turnLog' | 'cueNotice' | 'panelRequest'> & { turnLog?: TurnLog; cueNotice?: CueNotice | null; panelRequest?: PanelRequest | null };
