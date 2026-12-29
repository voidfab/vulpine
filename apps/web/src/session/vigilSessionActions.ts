import type { JsonValue } from '@voidfab/vulpine-protocol';
import {
  INITIAL_LINK_STATE,
  rejectModelSelection,
  requestModelSelection,
  type BrowserDictationSend,
  type HerdrCommandChallenge,
  type HerdrPaneFocusChallenge,
  type LinkState,
  type LiveSessionsEvent,
  type ModelSelectionState,
  type UpdateNeeded,
} from '@voidfab/vulpine-voice-client';
import {
  initialPanelPending,
  initialToolActivity,
  type PanelPendingState,
  type ToolActivityState,
  type TurnLogInput,
} from '@voidfab/vulpine-voice-client/presentation';
import type { WireNotices } from '@voidfab/vulpine-voice-ui-state';
import type { MicrophoneStartCoordinator } from '../microphoneStartCoordinator';
import type { AvatarActionPayload } from '../portrait/avatarRequest';
import { displaySpeakerName } from '../portrait/faceFrames';
import type {
  MicrophonePcmStreamer,
  RustVoiceGatewayClient,
  StreamingAudioPlayer,
  VigilCharacterInfo,
  VigilPhase,
} from '../services/gatewayClient';
import { vigilEnv } from '../vigilEnv';
import { noLinkLine, NOTHING_TO_SEND, REDIAL, talkBlocked } from './actionGate';
import { avatarSendName, avatarUnofferedStatus, avatarUnsentStatus } from './avatarSend';
import type { CueNotice } from './cueNotices';
import {
  noticeAfterTap,
  type AvatarSendController,
  type MicrophoneTimerController,
  type VigilNotice,
} from './gatewaySignals';
import { observeApplyLine } from './observeSession';
import type { ReplyNoticeState } from './replyNotice';
import type { ReplyNoticeCoordinator } from './replyNoticeRound2';
import { NO_VOICE_PROFILES, type VoiceProfiles } from './sessionChoices';
import type { TranscriptLine } from './useVigilSession';
import { sttFaultBlockLine } from './vigilMicLifecycle';
import { haltActiveAudioForCooldown } from './vigilSessionEvents';

type RefBox<T> = { current: T };
type StateSetter<T> = (value: T | ((prev: T) => T)) => void;

export type VigilSessionActionsContext = {
  connected: boolean;
  micFault: string;
  pttActive: boolean;
  sessionId: string;
  observeSwitch: string | true | null;
  room: string;
  replyNoticeOn: boolean;
  notice: VigilNotice | null;
  voiceProfiles: VoiceProfiles;
  herdrFocusChallenge: HerdrPaneFocusChallenge | null;
  herdrCommandChallenge: HerdrCommandChallenge | null;
  clientStt: boolean;
  bridge: RefBox<RustVoiceGatewayClient | undefined>;
  player: RefBox<StreamingAudioPlayer | undefined>;
  gatewayMic: RefBox<MicrophonePcmStreamer | undefined>;
  phaseRef: RefBox<VigilPhase>;
  supportCharacterRef: RefBox<string>;
  charactersRef: RefBox<VigilCharacterInfo[]>;
  assistantText: RefBox<string>;
  assistantLineIndex: RefBox<number | null>;
  activeTurnId: RefBox<string | null>;
  sessionConfirmed: RefBox<boolean>;
  typedSeq: RefBox<number>;
  motionPlan: RefBox<boolean>;
  wireNoticesRef: RefBox<WireNotices>;
  listeningActive: RefBox<boolean>;
  microphoneStarts: RefBox<MicrophoneStartCoordinator>;
  microphoneTimers: RefBox<MicrophoneTimerController | null>;
  microphoneResumeNotBefore: RefBox<number>;
  microphoneHeldByRefusal: RefBox<boolean>;
  autoMicEnabledRef: RefBox<boolean>;
  autoResumeListeningAfterSwitch: RefBox<boolean>;
  captureGeneration: RefBox<number>;
  avatarSendController: RefBox<AvatarSendController | null>;
  now: () => string;
  answer: (text: string) => void;
  sfx: { play: (name: 'radio_cancel') => Promise<void> };
  logTurn: (input: TurnLogInput) => void;
  ensureReplyNoticeCoordinator: () => ReplyNoticeCoordinator;
  startListening: (manualMode?: boolean) => Promise<void>;
  autoStartListening: (reason: string) => void;
  setListening: (live: boolean) => void;
  setPttActive: StateSetter<boolean>;
  setSttStatus: StateSetter<string>;
  setPhase: StateSetter<VigilPhase>;
  setLiveCaption: StateSetter<string>;
  setSessionId: StateSetter<string>;
  setAssistantResponse: StateSetter<string>;
  setGatewayMood: StateSetter<string>;
  setToolActivityState: StateSetter<ToolActivityState>;
  setConnected: StateSetter<boolean>;
  setObserving: StateSetter<string | null>;
  setLiveSessions: StateSetter<LiveSessionsEvent | null>;
  setNotice: StateSetter<VigilNotice | null>;
  setCueNotice: StateSetter<CueNotice | null>;
  setPanelPending: StateSetter<PanelPendingState>;
  setError: StateSetter<string | null>;
  setUpdateNeeded: StateSetter<UpdateNeeded | null>;
  setLink: StateSetter<LinkState>;
  setHerdrFocusChallenge: StateSetter<HerdrPaneFocusChallenge | null>;
  setHerdrCommandChallenge: StateSetter<HerdrCommandChallenge | null>;
  setModelSelection: StateSetter<ModelSelectionState>;
  setVoiceProfiles: StateSetter<VoiceProfiles>;
  setTranscript: StateSetter<TranscriptLine[]>;
  setAutoMicEnabled: StateSetter<boolean>;
  setObserveSwitch: StateSetter<string | true | null>;
  setRoom: StateSetter<string>;
  setReplyNoticeState: StateSetter<ReplyNoticeState>;
  setReplyNoticeOn: StateSetter<boolean>;
  setBindGeneration: StateSetter<number>;
  setShowStatus: StateSetter<boolean>;
};

function retirePendingAvatarSend(ctx: VigilSessionActionsContext): void {
  ctx.avatarSendController.current?.retirePending();
}

function retireLivePresentation(ctx: VigilSessionActionsContext): void {
  ctx.setPhase('idle');
  ctx.setLiveCaption('');
  ctx.setSessionId('');
  ctx.assistantText.current = '';
  ctx.assistantLineIndex.current = null;
  ctx.setAssistantResponse('');
  ctx.setGatewayMood('');
  ctx.setToolActivityState(initialToolActivity);
  retirePendingAvatarSend(ctx);
}

function retireBind(ctx: VigilSessionActionsContext): void {
  retireLivePresentation(ctx);
  ctx.logTurn({ type: 'disconnected' });
  ctx.sessionConfirmed.current = false;
  ctx.microphoneHeldByRefusal.current = false;
  ctx.autoResumeListeningAfterSwitch.current = false;
  ctx.microphoneStarts.current.cancelSuccessor();
  ctx.microphoneTimers.current?.cancelAll();
  ctx.activeTurnId.current = null;
  ctx.setListening(false);
  ctx.setPttActive(false);
  ctx.captureGeneration.current += 1;
  ctx.gatewayMic.current?.stop();
  ctx.setConnected(false);
  ctx.setSessionId('');
  ctx.setObserving(null);
  ctx.setLiveSessions(null);
  ctx.setNotice(null);
  ctx.setCueNotice(null);
  ctx.setPanelPending(initialPanelPending);
  ctx.setError(null);
  ctx.setUpdateNeeded(null);
  ctx.setLink(INITIAL_LINK_STATE);
  ctx.setHerdrFocusChallenge(null);
  ctx.setHerdrCommandChallenge(null);
  ctx.setModelSelection(rejectModelSelection);
  ctx.setVoiceProfiles(NO_VOICE_PROFILES);
}

function placeCall(ctx: VigilSessionActionsContext): Promise<void> {
  if (!ctx.connected) {
    ctx.answer(noLinkLine('call'));
    return Promise.resolve();
  }
  ctx.bridge.current?.call();
  return ctx.startListening(false);
}

function startPushToTalk(ctx: VigilSessionActionsContext): Promise<void> {
  const blocked = talkBlocked(ctx.connected, ctx.micFault) || sttFaultBlockLine(ctx.wireNoticesRef.current.sttFault);
  if (blocked) {
    ctx.answer(blocked);
    return Promise.resolve();
  }
  return ctx.startListening(true);
}

function stopTalking(ctx: VigilSessionActionsContext): void {
  if (!ctx.pttActive && !ctx.listeningActive.current && !ctx.microphoneStarts.current.inFlight) {
    ctx.answer(talkBlocked(ctx.connected, ctx.micFault) || sttFaultBlockLine(ctx.wireNoticesRef.current.sttFault) || NOTHING_TO_SEND);
    return;
  }
  ctx.microphoneStarts.current.cancelSuccessor();
  ctx.microphoneTimers.current?.cancelAll();
  ctx.setPttActive(false);
  ctx.bridge.current?.trace('stt_stop_manual');
  ctx.setListening(false);
  ctx.captureGeneration.current += 1;
  ctx.gatewayMic.current?.stop();
  ctx.setSttStatus('PTT released; finalizing transcript');
}

function interrupt(ctx: VigilSessionActionsContext): void {
  ctx.microphoneStarts.current.cancelSuccessor();
  ctx.microphoneTimers.current?.cancelAll();
  ctx.bridge.current?.trace('ui_interrupt');
  void ctx.sfx.play('radio_cancel');
  ctx.activeTurnId.current = null;
  if (ctx.connected) ctx.bridge.current?.interrupt();
  else ctx.answer(noLinkLine('interrupt'));
  if (ctx.connected) ctx.logTurn({ type: 'interrupt_sent' });
  ctx.player.current?.stop();
  ctx.captureGeneration.current += 1;
  ctx.gatewayMic.current?.stop();
  ctx.setListening(false);
  ctx.setPttActive(false);
}

function newCall(ctx: VigilSessionActionsContext): void {
  ctx.bridge.current?.trace('ui_new_call');
  if (!ctx.connected) ctx.answer(REDIAL);
  ctx.bridge.current?.interrupt();
  ctx.autoResumeListeningAfterSwitch.current = false;
  ctx.microphoneStarts.current.cancelSuccessor();
  ctx.microphoneTimers.current?.cancelAll();
  ctx.setLiveCaption('');
  ctx.setPttActive(false);
  ctx.bridge.current?.trace('stt_stop_new_call');
  haltActiveAudioForCooldown(ctx);
  ctx.bridge.current?.newSession();
  ctx.assistantText.current = '';
  ctx.assistantLineIndex.current = null;
  ctx.setAssistantResponse(ctx.autoMicEnabledRef.current ? 'Mic auto-starting...' : 'Awaiting frequency activation.');
  ctx.setTranscript([{ speaker: 'System', text: `Fresh ${displaySpeakerName(ctx.supportCharacterRef.current, ctx.charactersRef.current)} session requested.`, at: ctx.now() }]);
  if (ctx.autoMicEnabledRef.current) ctx.autoStartListening('new_call');
}

function sendTypedText(ctx: VigilSessionActionsContext, text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || !ctx.connected || !ctx.sessionConfirmed.current) return false;
  const utteranceId = `vigil-${++ctx.typedSeq.current}`;
  if (!ctx.bridge.current?.sendUtterance(trimmed, { utteranceId })) return false;
  ctx.logTurn({ type: 'typed_line', text: trimmed, utteranceId });
  return true;
}

function testCall(ctx: VigilSessionActionsContext): void {
  const text = `${displaySpeakerName(ctx.supportCharacterRef.current, ctx.charactersRef.current)}, can you hear me?`;
  ctx.bridge.current?.trace('ui_test_call', { text });
  if (!sendTypedText(ctx, text)) ctx.answer(noLinkLine('test call'));
}

function sendAvatar(ctx: VigilSessionActionsContext, action: AvatarActionPayload): boolean {
  const name = avatarSendName(action);
  // SAFETY: avatar action payloads are JSON-serializable objects matching JsonValue
  const sent = ctx.bridge.current?.sendAvatarAction(action as JsonValue, ctx.sessionId || null) ?? false;
  ctx.bridge.current?.trace('ui_avatar_send', { name, sent });
  if (!sent) {
    ctx.avatarSendController.current?.settle(
      ctx.connected && !ctx.bridge.current?.offersControl('avatar_action')
        ? avatarUnofferedStatus(name)
        : avatarUnsentStatus(name),
    );
    return false;
  }
  ctx.avatarSendController.current?.begin(name);
  return true;
}

function applyObserveSwitch(ctx: VigilSessionActionsContext, next: string | true | null): boolean {
  if (next === ctx.observeSwitch) return false;
  ctx.bridge.current?.trace('ui_observe_applied', { observe: next === null ? 'off' : next === true ? 'gateway_pick' : 'session' });
  retireBind(ctx);
  const autoMic = next === null && vigilEnv(import.meta.env, 'AUTO_MIC') !== 'false';
  ctx.setAutoMicEnabled(autoMic);
  ctx.setTranscript((t) => [...t, { speaker: 'System', text: observeApplyLine(next), at: ctx.now() }]);
  ctx.setObserveSwitch(next);
  return true;
}

function applyRoom(ctx: VigilSessionActionsContext, next: string): boolean {
  if (next === ctx.room) return false;
  ctx.bridge.current?.trace('ui_room_applied', { room: next || 'gateway_default' });
  retireBind(ctx);
  ctx.setTranscript((t) => [
    ...t,
    { speaker: 'System', text: next ? `Room set to ${next}; binding again.` : "Room cleared (the gateway's default); binding again.", at: ctx.now() },
  ]);
  ctx.setRoom(next);
  return true;
}

async function setReplyNotice(ctx: VigilSessionActionsContext, on: boolean): Promise<void> {
  if (on === ctx.replyNoticeOn) return;
  const snapshot = await ctx.ensureReplyNoticeCoordinator().setEnabled(on);
  ctx.setReplyNoticeState(snapshot.state);
  if (on && !snapshot.on) return;
  retireBind(ctx);
  ctx.setReplyNoticeOn(on);
}

function reconnect(ctx: VigilSessionActionsContext): void {
  ctx.bridge.current?.trace('ui_reconnect_requested');
  retireBind(ctx);
  ctx.setTranscript((t) => [...t, { speaker: 'System', text: 'Reconnecting to the gateway.', at: ctx.now() }]);
  ctx.setBindGeneration((generation) => generation + 1);
}

function retryAfterUpdate(ctx: VigilSessionActionsContext): void {
  ctx.bridge.current?.trace('ui_retry_after_update');
  ctx.setUpdateNeeded(null);
  ctx.setError(null);
  ctx.setLink(INITIAL_LINK_STATE);
  ctx.bridge.current?.retryAfterUpdate();
}

function tapNotice(ctx: VigilSessionActionsContext): boolean {
  const action = ctx.notice?.action;
  if (!ctx.notice || !action) return false;
  const tappedId = ctx.notice.id;
  const sent = ctx.bridge.current?.tapChip(tappedId, action) ?? false;
  ctx.bridge.current?.trace('ui_chip_tapped', { action, sent });
  if (sent) ctx.setNotice((current) => noticeAfterTap(current, tappedId));
  return sent;
}

function setMotionPlan(ctx: VigilSessionActionsContext, on: boolean): void {
  ctx.motionPlan.current = on;
  ctx.bridge.current?.setMotionPlan(on);
}

function switchVoice(ctx: VigilSessionActionsContext, voice: string): boolean {
  const persona = ctx.voiceProfiles.currentPersona;
  if (!persona || !voice || voice === ctx.voiceProfiles.currentVoice) return false;
  ctx.bridge.current?.trace('stt_stop_switch_voice', { voice });
  ctx.bridge.current?.interrupt();
  ctx.setLiveCaption('');
  ctx.setPttActive(false);
  haltActiveAudioForCooldown(ctx);
  const sent = ctx.bridge.current?.switchPersonaVoice(persona, voice) ?? false;
  if (sent && ctx.autoMicEnabledRef.current) ctx.autoStartListening('switch_voice');
  return sent;
}

function switchModel(ctx: VigilSessionActionsContext, model: string): void {
  const switched = ctx.bridge.current?.switchModel(model) ?? false;
  if (!switched) {
    ctx.setTranscript((t) => [...t, { speaker: 'System', text: 'Gateway is not connected; model switch was not sent.', at: ctx.now() }]);
    return;
  }
  const resumeListening = ctx.listeningActive.current || ctx.microphoneStarts.current.inFlight;
  ctx.microphoneStarts.current.cancelSuccessor();
  ctx.microphoneTimers.current?.cancelAll();
  ctx.setPttActive(false);
  haltActiveAudioForCooldown(ctx);
  ctx.assistantText.current = '';
  ctx.assistantLineIndex.current = null;
  ctx.setAssistantResponse('Switching model...');
  ctx.setLiveCaption('');
  ctx.setModelSelection((state) => requestModelSelection(state, model, switched));
  ctx.setTranscript((t) => [...t, { speaker: 'System', text: `Requested Pi model ${model}; waiting for Gateway confirmation.`, at: ctx.now() }]);
  if (resumeListening) ctx.autoStartListening('switch_model');
}

function switchCharacter(ctx: VigilSessionActionsContext, character: string): void {
  const wasListening = ctx.phaseRef.current === 'listening';
  ctx.autoResumeListeningAfterSwitch.current = wasListening || ctx.autoMicEnabledRef.current;
  ctx.bridge.current?.trace('stt_stop_switch_character', { character, wasListening });
  ctx.bridge.current?.interrupt();
  ctx.microphoneStarts.current.cancelSuccessor();
  ctx.microphoneTimers.current?.cancelAll();
  ctx.setPttActive(false);
  ctx.setLiveCaption('');
  haltActiveAudioForCooldown(ctx);
  ctx.bridge.current?.switchCharacter(character);
}

function decideHerdrFocus(ctx: VigilSessionActionsContext, approved: boolean): void {
  const challenge = ctx.herdrFocusChallenge;
  if (!challenge) return;
  if (ctx.bridge.current?.confirmHerdrPaneFocus(challenge, approved)) {
    ctx.setHerdrFocusChallenge(null);
  }
}

function decideHerdrCommand(ctx: VigilSessionActionsContext, approved: boolean): void {
  const challenge = ctx.herdrCommandChallenge;
  if (!challenge) return;
  if (ctx.bridge.current?.confirmHerdrCommand(challenge, approved)) {
    ctx.setHerdrCommandChallenge(null);
  }
}

function sendBrowserDictation(ctx: VigilSessionActionsContext, text: string): BrowserDictationSend {
  const client = ctx.bridge.current;
  if (!client) return 'refused';
  if (ctx.clientStt && ctx.observeSwitch === null) {
    return client.sendClientStt(text, { isFinal: true }) ? 'sent' : 'refused';
  }
  return client.sendBrowserDictation(text);
}

export function createVigilSessionActions(ctx: VigilSessionActionsContext) {
  return {
    retireLivePresentation: () => retireLivePresentation(ctx),
    retirePendingAvatarSend: () => retirePendingAvatarSend(ctx),
    retireBind: () => retireBind(ctx),
    placeCall: () => placeCall(ctx),
    startPushToTalk: () => startPushToTalk(ctx),
    stopTalking: () => stopTalking(ctx),
    interrupt: () => interrupt(ctx),
    newCall: () => newCall(ctx),
    sendTypedText: (text: string) => sendTypedText(ctx, text),
    testCall: () => testCall(ctx),
    toggleStatus: () => ctx.setShowStatus((x) => !x),
    sendAvatar: (action: AvatarActionPayload) => sendAvatar(ctx, action),
    applyObserveSwitch: (next: string | true | null) => applyObserveSwitch(ctx, next),
    applyRoom: (next: string) => applyRoom(ctx, next),
    setReplyNotice: (on: boolean) => setReplyNotice(ctx, on),
    reconnect: () => reconnect(ctx),
    retryAfterUpdate: () => retryAfterUpdate(ctx),
    tapNotice: () => tapNotice(ctx),
    setMotionPlan: (on: boolean) => setMotionPlan(ctx, on),
    switchVoice: (voice: string) => switchVoice(ctx, voice),
    switchModel: (model: string) => switchModel(ctx, model),
    switchCharacter: (character: string) => switchCharacter(ctx, character),
    decideHerdrFocus: (approved: boolean) => decideHerdrFocus(ctx, approved),
    decideHerdrCommand: (approved: boolean) => decideHerdrCommand(ctx, approved),
    sendBrowserDictation: (text: string) => sendBrowserDictation(ctx, text),
  };
}
