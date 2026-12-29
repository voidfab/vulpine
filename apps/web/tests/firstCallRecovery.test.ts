import { describe, expect, test } from 'bun:test';
import {
  INITIAL_LINK_STATE,
  initialModelSelection,
  type VoiceClientEvent,
} from '@voidfab/vulpine-voice-client';
import {
  initialPanelPending,
  initialToolActivity,
  initialTurnLog,
  reduceTurnLog,
  type TurnLogInput,
} from '@voidfab/vulpine-voice-client/presentation';
import { initialWireNotices } from '@voidfab/vulpine-voice-ui-state';
import { MicrophoneStartCoordinator } from '../src/microphoneStartCoordinator';
import type {
  BridgeEvent,
  MicrophonePcmStreamer,
  RustVoiceGatewayClient,
  VigilPhase,
} from '../src/services/gatewayClient';
import { MIC_READY } from '../src/session/actionGate';
import type { VigilNotice } from '../src/session/gatewaySignals';
import type { ReplyNoticeCoordinator } from '../src/session/replyNoticeRound2';
import { NO_VOICE_PROFILES } from '../src/session/sessionChoices';
import type { TranscriptLine } from '../src/session/useVigilSession';
import { createVigilMicController } from '../src/session/vigilMicLifecycle';
import { createVigilSessionActions } from '../src/session/vigilSessionActions';
import { dispatchVigilBridgeEvent } from '../src/session/vigilSessionEvents';
import type { VigilMicrophoneStartOutcome } from '../src/vigilCaptureStart';
import { testDouble } from './dom/harness';
import {
  applyStateAction,
  createTestMicFault,
  createVigilActionsContext,
  createVigilBridgeEventContext,
  createVigilClientDouble,
  createVigilMicContext,
} from './dom/sessionHarness';

function hookSeam() {
  const state: {
    phase: VigilPhase;
    error: string | null;
    micCaptureError: string | null;
    connected: boolean;
    sessionId: string;
    liveCaption: string;
    transcript: TranscriptLine[];
    assistantResponse: string;
    turnLog: typeof initialTurnLog;
    micFault: string;
    sttStatus: string;
    listening: boolean;
    pttActive: boolean;
    answer: string | undefined;
    toolActivityState: typeof initialToolActivity;
    link: typeof INITIAL_LINK_STATE;
    voiceProfiles: typeof NO_VOICE_PROFILES;
    notice: VigilNotice | null;
    modelSelection: typeof initialModelSelection;
  } = {
    phase: 'idle',
    error: null,
    micCaptureError: null,
    connected: false,
    sessionId: '',
    liveCaption: '',
    transcript: [],
    assistantResponse: '',
    turnLog: initialTurnLog,
    micFault: '',
    sttStatus: '',
    listening: false,
    pttActive: false,
    answer: undefined,
    toolActivityState: initialToolActivity,
    link: INITIAL_LINK_STATE,
    voiceProfiles: NO_VOICE_PROFILES,
    notice: null,
    modelSelection: initialModelSelection,
  };
  const sent: { text: string; utteranceId: string }[] = [];
  let accepts = true;
  let customStartCapture = async (_manualMode: boolean) => true;
  let customAutoStart = (_reason: string) => {};

  const phaseRef: { current: VigilPhase } = { current: 'idle' };
  const activeTurnId: { current: string | null } = { current: null };
  const assistantText = { current: '' };
  const assistantLineIndex: { current: number | null } = { current: null };
  const listeningActive = { current: false };
  const captureGeneration = { current: 0 };
  const microphoneStarts = { current: new MicrophoneStartCoordinator() };
  const microphoneTimers = { current: null };
  const autoResumeListeningAfterSwitch = { current: false };
  const sessionConfirmed = { current: false };
  const microphoneHeldByRefusal = { current: false };
  const autoMicEnabledRef = { current: true };
  const wireNoticesRef = { current: initialWireNotices };
  const micPermissionRef = { current: '' };
  const micFaultRef = { current: '' };
  const micStartFaultRef = { current: '' };
  const connectedRef = { current: false };
  const pttActiveRef = { current: false };
  const supportCharacterRef = { current: 'Operator' };
  const charactersRef = { current: [] };
  const typedSeq = { current: 0 };
  const motionPlan = { current: false };
  const microphoneResumeNotBefore = { current: 0 };
  const gatewayMic = { current: testDouble<MicrophonePcmStreamer>({ stop() {} }) };
  const bridgeClient = createVigilClientDouble({
    sendUtterance(text: string, { utteranceId }: { utteranceId: string }) {
      if (!accepts) return false;
      sent.push({ text, utteranceId });
      return true;
    },
  });
  const bridge: { current: RustVoiceGatewayClient | undefined } = { current: bridgeClient };
  const player = { current: undefined };
  const noop = () => {};

  const setPhase = applyStateAction(() => state.phase, (v) => { state.phase = v; phaseRef.current = v; });
  const setConnected = applyStateAction(() => state.connected, (v) => { state.connected = v; connectedRef.current = v; });
  const setPttActive = applyStateAction(() => state.pttActive, (v) => { state.pttActive = v; pttActiveRef.current = v; });
  const setListening = (v: boolean) => { state.listening = v; listeningActive.current = v; };
  const setMicFault = createTestMicFault(micFaultRef, (v) => { state.micFault = v; micStartFaultRef.current = v; });
  const setTranscript = applyStateAction(() => state.transcript, (v) => { state.transcript = v; });
  const setSttStatus = applyStateAction(() => state.sttStatus, (v) => { state.sttStatus = v; });
  const logTurn = (input: TurnLogInput) => { state.turnLog = reduceTurnLog(state.turnLog, input, Date.now()); };
  const answer = (text: string) => { state.answer = text; };
  const replyCoordinator = testDouble<ReplyNoticeCoordinator>({
    onGatewayConnected: noop,
    onWebPushKey: async () => ({ on: false, state: 'off', capability: { status: 'off' } }),
    onSessionStarted: noop,
    onPlaybackResumeStarted: async () => {},
  });

  const mic = createVigilMicController(
    createVigilMicContext({
      deps: { bridge, player, phaseRef, wireNoticesRef, connectedRef, setTranscript, answer },
      autoMicEnabledRef,
      pttActiveRef,
      listeningActive,
      gatewayMic,
      microphoneResumeNotBefore,
      autoResumeListeningAfterSwitch,
      microphoneHeldByRefusal,
      microphoneStarts,
      captureGeneration,
      micStartFaultRef,
      micFaultRef,
      micPermissionRef,
      microphoneTimers,
      setMicCaptureError: applyStateAction(() => state.micCaptureError, (v) => { state.micCaptureError = v; }),
      setSttStatus,
      setPttActive,
      setListening,
      setMicFault,
      startCapture: (manualMode) => customStartCapture(manualMode),
      enumerateDevices: async () => [],
    }),
  );

  const actionsCtx = createVigilActionsContext({
    get connected() { return state.connected; },
    get micFault() { return state.micFault; },
    get pttActive() { return state.pttActive; },
    get sessionId() { return state.sessionId; },
    get voiceProfiles() { return state.voiceProfiles; },
    bridge,
    player,
    gatewayMic,
    phaseRef,
    supportCharacterRef,
    charactersRef,
    assistantText,
    assistantLineIndex,
    activeTurnId,
    sessionConfirmed,
    typedSeq,
    motionPlan,
    wireNoticesRef,
    listeningActive,
    microphoneStarts,
    microphoneTimers,
    microphoneResumeNotBefore,
    microphoneHeldByRefusal,
    autoMicEnabledRef,
    autoResumeListeningAfterSwitch,
    captureGeneration,
    answer,
    logTurn,
    ensureReplyNoticeCoordinator: () => replyCoordinator,
    autoStartListening: (reason) => customAutoStart(reason),
    setListening,
    setPttActive,
    setSttStatus,
    setPhase,
    setLiveCaption: applyStateAction(() => state.liveCaption, (v) => { state.liveCaption = v; }),
    setSessionId: applyStateAction(() => state.sessionId, (v) => { state.sessionId = v; }),
    setAssistantResponse: applyStateAction(() => state.assistantResponse, (v) => { state.assistantResponse = v; }),
    setToolActivityState: applyStateAction(() => state.toolActivityState, (v) => { state.toolActivityState = v; }),
    setConnected,
    setNotice: applyStateAction(() => state.notice, (v) => { state.notice = v; }),
    setPanelPending: () => initialPanelPending,
    setError: applyStateAction(() => state.error, (v) => { state.error = v; }),
    setLink: applyStateAction(() => state.link, (v) => { state.link = v; }),
    setModelSelection: applyStateAction(() => state.modelSelection, (v) => { state.modelSelection = v; }),
    setVoiceProfiles: applyStateAction(() => state.voiceProfiles, (v) => { state.voiceProfiles = v; }),
    setTranscript,
  });
  const sessionActions = createVigilSessionActions(actionsCtx);

  const eventCtx = createVigilBridgeEventContext({
    client: bridgeClient,
    bridge,
    player,
    gatewayMic,
    logTurn,
    setVoiceProfiles: actionsCtx.setVoiceProfiles,
    setNotice: actionsCtx.setNotice,
    setToolActivityState: actionsCtx.setToolActivityState,
    charactersRef,
    supportCharacterRef,
    fallbackCharacter: 'Operator',
    workspaceOverride: '',
    setModelSelection: actionsCtx.setModelSelection,
    setError: actionsCtx.setError,
    setConnected,
    connectedRef,
    setTranscript,
    assistantText,
    assistantLineIndex,
    setAssistantResponse: actionsCtx.setAssistantResponse,
    setLiveCaption: actionsCtx.setLiveCaption,
    autoMicEnabledRef,
    autoResumeListeningAfterSwitch,
    phaseRef,
    setPhase,
    wireNoticesRef,
    setSttStatus,
    micFaultRef,
    listeningActive,
    microphoneStarts,
    microphoneTimers,
    activeTurnId,
    setListening,
    setPttActive,
    captureGeneration,
    microphoneResumeNotBefore,
    autoStartListening: (reason) => customAutoStart(reason),
    retirePendingAvatarSend: sessionActions.retirePendingAvatarSend,
    setSessionId: actionsCtx.setSessionId,
    sessionConfirmed,
    microphoneHeldByRefusal,
    ensureReplyNoticeCoordinator: () => replyCoordinator,
    retireLivePresentation: sessionActions.retireLivePresentation,
    setLink: actionsCtx.setLink,
  });

  const scope = {
    phaseRef,
    assistantLineIndex,
    assistantText,
    captureGeneration,
    microphoneStarts,
    autoMicEnabledRef,
    sessionConfirmed,
    gatewayMic,
    setStartCapture: (fn: (manualMode: boolean) => Promise<boolean>) => { customStartCapture = fn; },
    setAutoStartListening: (fn: (reason: string) => void) => { customAutoStart = fn; },
    set connected(v: boolean) { state.connected = v; connectedRef.current = v; },
    get connected() { return state.connected; },
  };

  const actions = {
    settleListeningStart: (outcome: VigilMicrophoneStartOutcome & { successorReason?: string; successorEpoch?: number }, manual: boolean, generation: number) =>
      mic.settleListeningStart(outcome, manual, generation),
    retryMicrophone: () => mic.retryMicrophone(),
    retireBind: () => sessionActions.retireBind(),
    sendTypedText: (text: string) => sessionActions.sendTypedText(text),
    handle: (event: VoiceClientEvent) =>
      dispatchVigilBridgeEvent( event as BridgeEvent, eventCtx),
  };
  return { state, scope, actions, sent, refuse: () => { accepts = false; } };
}

const denied = { kind: 'failed', error: 'Permission denied', name: 'NotAllowedError' } as const;
const admitted = (sessionId: string): VoiceClientEvent => ({ type: 'session', sessionId, model: null });

describe('first-call mic recovery in actual hook settlement', () => {
  test('denial stays mic-local; current-generation success removes it without authoring a Gateway phase', () => {
    const { state, scope, actions } = hookSeam();
    scope.phaseRef.current = state.phase = 'armed';
    actions.settleListeningStart(denied, false, 0);
    expect(state.micFault).toContain('Microphone blocked');
    expect(state.error).toBeNull();
    expect(state.micCaptureError).toBe('Permission denied');
    expect(state.phase).toBe('armed');
    actions.settleListeningStart({ kind: 'started' }, false, 0);
    expect(state.micCaptureError).toBeNull();
    expect(state.micFault).toBe('');
    expect(state.listening).toBe(true);
    expect(state.phase).toBe('armed');
  });

  test('a Gateway error during retry survives mic success, even when its words equal the capture error', async () => {
    const { state, actions } = hookSeam();
    actions.settleListeningStart(denied, false, 0);
    await actions.handle({ type: 'error', message: 'Permission denied' });
    actions.settleListeningStart({ kind: 'started' }, false, 0);
    expect(state.error).toBe('Permission denied');
    expect(state.micCaptureError).toBeNull();
    expect(state.phase).toBe('error');
  });

  test('a success retired between coordinator resolution and hook settlement cannot clear the successor fault', () => {
    const { state, scope, actions } = hookSeam();
    actions.settleListeningStart(denied, false, 0);
    scope.captureGeneration.current = 1;
    actions.settleListeningStart({ kind: 'started' }, false, 0);
    expect(state.micFault).toContain('Microphone blocked');
    expect(state.listening).toBe(false);
    expect(state.micCaptureError).toBe('Permission denied');
  });

  test('manual proof-only retry clears the same local failure, closes its capture and does not rotate the session', async () => {
    const { state, scope, actions } = hookSeam();
    actions.settleListeningStart(denied, true, 0);
    state.sessionId = 'same-session';
    scope.autoMicEnabledRef.current = false;
    await actions.retryMicrophone();
    expect(state.micFault).toBe('');
    expect(state.micCaptureError).toBeNull();
    expect(state.sttStatus).toBe(MIC_READY);
    expect(state.listening).toBe(false);
    expect(state.sessionId).toBe('same-session');
  });

  test('a retired proof retry neither clears the successor fault nor consumes its queued restart', async () => {
    const { state, scope, actions } = hookSeam();
    actions.settleListeningStart(denied, false, 0);
    let stopped = 0;
    scope.gatewayMic.current.stop = () => { stopped += 1; };
    scope.setStartCapture(async () => {
      scope.captureGeneration.current += 1;
      scope.microphoneStarts.current.requestSuccessor('new_device');
      return true;
    });
    const pendingBefore = scope.microphoneStarts.current.epoch;
    await actions.retryMicrophone();
    await Promise.resolve();
    expect(state.micFault).toContain('Microphone blocked');
    expect(state.micCaptureError).toBe('Permission denied');
    expect(stopped).toBe(0);
    expect(scope.microphoneStarts.current.epoch).toBeGreaterThanOrEqual(pendingBefore);
  });
});

describe('generation-bound quiet reconnect in actual hook event branches', () => {
  for (const oldPhase of ['speaking', 'thinking'] as const) {
    test(`${oldPhase} and old partial retire on loss; quiet successor needs no synthetic Phase`, async () => {
      const { state, scope, actions } = hookSeam();
      await actions.handle(admitted('old-session'));
      await actions.handle({ type: 'user_transcript', text: 'completed request', final: true });
      await actions.handle({ type: 'turn_started', turnId: 'completed-turn', character: 'Operator' });
      await actions.handle({ type: 'assistant_delta', turnId: 'completed-turn', delta: 'Completed answer.' });
      await actions.handle({ type: 'turn_completed', turnId: 'completed-turn' });
      await actions.handle({ type: 'phase', phase: oldPhase });
      await actions.handle({ type: 'user_transcript', text: 'old partial', final: false });
      await actions.handle({ type: 'disconnected' });
      expect(state.phase).toBe('idle');
      expect(state.sessionId).toBe('');
      expect(state.liveCaption).toBe('');
      expect(scope.assistantLineIndex.current).toBeNull();
      expect(scope.assistantText.current).toBe('');
      expect(state.turnLog.turns.some((turn) => turn.reply === 'Completed answer.' && turn.replyDone)).toBe(true);
      expect(state.transcript.some((line) => line.text === 'Completed answer.')).toBe(true);
      await actions.handle({ type: 'ready', character: 'Operator', characters: [], model: null });
      await actions.handle(admitted('successor-session'));
      expect(state.connected).toBe(true);
      expect(state.sessionId).toBe('successor-session');
      expect(state.phase).toBe('idle');
      expect(state.liveCaption).toBe('');
    });
  }

  test('validated new phase before ready/admission wins; repeated metadata cannot erase it or a Gateway error', async () => {
    const { state, actions } = hookSeam();
    await actions.handle(admitted('old-session'));
    await actions.handle({ type: 'phase', phase: 'speaking' });
    await actions.handle({ type: 'disconnected' });
    await actions.handle({ type: 'phase', phase: 'armed' });
    await actions.handle({ type: 'ready', character: 'Operator', characters: [], model: null });
    await actions.handle(admitted('successor-session'));
    expect(state.phase).toBe('armed');
    state.error = 'Gateway rejected request';
    await actions.handle(admitted('successor-session'));
    expect(state.error).toBe('Gateway rejected request');
    expect(state.phase).toBe('armed');
  });

  test('explicit rebind retires the same live display without clearing completed history', async () => {
    const { state, actions } = hookSeam();
    await actions.handle(admitted('old-session'));
    await actions.handle({ type: 'phase', phase: 'thinking' });
    await actions.handle({ type: 'user_transcript', text: 'old partial', final: false });
    actions.retireBind();
    expect(state.phase).toBe('idle');
    expect(state.liveCaption).toBe('');
    expect(state.sessionId).toBe('');
    expect(state.turnLog.partial).toBeNull();
  });
});

describe('ordinary typed fallback uses existing sendUtterance and local echo reducer', () => {
  test('exports a real action, refuses blanks/offline, and settles by utterance id rather than matching words', async () => {
    const { state, scope, actions, sent, refuse } = hookSeam();
    expect(typeof actions.sendTypedText).toBe('function');
    expect(actions.sendTypedText('offline draft')).toBe(false);
    scope.connected = true;
    scope.sessionConfirmed.current = true;
    expect(actions.sendTypedText('   ')).toBe(false);
    expect(actions.sendTypedText('  a custom typed request  ')).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toBe('a custom typed request');
    expect(sent[0]!.utteranceId).toMatch(/^[A-Za-z0-9._:-]{1,64}$/);
    expect(state.turnLog.turns.filter((turn) => turn.user)).toHaveLength(1);
    expect(state.turnLog.turns[0]!.user?.pending).toBe(true);
    await actions.handle({ type: 'user_transcript', text: 'Gateway-normalized request', final: true, utteranceId: sent[0]!.utteranceId });
    expect(state.turnLog.turns.filter((turn) => turn.user)).toHaveLength(1);
    expect(state.turnLog.turns[0]!.user).toMatchObject({ lines: ['Gateway-normalized request'], typed: true, pending: false });
    refuse();
    expect(actions.sendTypedText('refused draft')).toBe(false);
    expect(sent).toHaveLength(1);
    expect(state.turnLog.turns.filter((turn) => turn.user)).toHaveLength(1);
  });
});
