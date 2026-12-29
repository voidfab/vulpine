import {
  appendVoiceDiagnostic,
  confirmModelSelection,
  reduceBrowserSttOffer,
  reduceLinkState,
  rejectModelSelection,
  voiceEventDiagnosticData,
  type BrainContextEvent,
  type BrowserSttOffer,
  type DirectVerbRow,
  type HerdrCommandChallenge,
  type HerdrPaneFocusChallenge,
  type LinkState,
  type LiveSessionsEvent,
  type ModelSelectionState,
  type UpdateNeeded,
  type VoiceDiagnosticEntry,
} from '@voidfab/vulpine-voice-client';
import {
  initialPanelPending,
  initialToolActivity,
  reducePanelPending,
  reducePlugins,
  reduceToolActivity,
  type PanelPendingState,
  type PluginStates,
  type RenderFrame,
  type ToolActivityState,
  type TurnLogInput,
} from '@voidfab/vulpine-voice-client/presentation';
import {
  isWireNoticeError,
  reduceWireNotices,
  sttFaultFrom,
  sttFaultMicReason,
  wireErrorCode,
  type WireNotices,
} from '@voidfab/vulpine-voice-ui-state';
import type { MicrophoneStartCoordinator } from '../microphoneStartCoordinator';
import { stripUnsafeEscapesAndInvisibles } from '@voidfab/vulpine-voice-client';
import { avatarRequestFor, type AvatarActionPayload, type AvatarRequest } from '../portrait/avatarRequest';
import { displaySpeakerName } from '../portrait/faceFrames';
import { hasUnsafeControlOrInvisible } from '../portrait/webpSidecar';
import { drawRenderReceipt } from '../render/registry';
import {
  type BridgeEvent,
  type MicrophonePcmStreamer,
  type RustVoiceGatewayClient,
  type StreamingAudioPlayer,
  type VigilCharacterInfo,
  type VigilPhase,
} from '../services/gatewayClient';
import { resetVigilOutputOnDisconnect } from '../vigilPlaybackAuthority';
import { isAvatarAnswerError } from './avatarSend';
import { reduceCueNotice, type CueNotice } from './cueNotices';
import { safeMonoNowMs, safeWallNowMs } from '../safeClock';
import {
  moodFromChip,
  reduceVigilNotice,
  vigilLinkMicLine,
  vigilRefusal,
  type AvatarSendController,
  type MicrophoneTimerController,
  type VigilNotice,
} from './gatewaySignals';
import { observeNotice, observeTarget, reduceObserved } from './observeSession';
import { reducePanelRequest, type PanelRequest } from './panelRequest';
import type { ReplyNoticeCoordinator } from './replyNoticeRound2';
import { reduceVoiceProfiles, type VoiceProfiles } from './sessionChoices';
import type { TranscriptLine } from './useVigilSession';

const COOLDOWN_MS = 500;
const MAX_PCM_SAMPLE_RATE = 384_000;

function nextCooldownDeadlineMs(): number {
  return safeMonoNowMs() + COOLDOWN_MS;
}

function stripUnsafeChars(text: string, allowMultiline: boolean): string {
  return stripUnsafeEscapesAndInvisibles(text, allowMultiline ? 'preserve-whitespace' : 'strip');
}

function sanitizeInlineText(raw: unknown): string {
  return typeof raw === 'string' && raw ? stripUnsafeChars(raw, false) : '';
}

function sanitizeStreamText(raw: unknown): string {
  return typeof raw === 'string' && raw ? stripUnsafeChars(raw, true) : '';
}

function errorMessage(error: unknown): string {
  return sanitizeInlineText(error instanceof Error ? error.message : String(error));
}

function stopSilently(stop: () => void): void {
  try {
    stop();
  } catch {
    // REASON: failing mic or audio teardown must not prevent cooldown or remaining stops
  }
}

function safePlaySfx(sfx: VigilBridgeEventContext['sfx'], name: 'vigil_tune'): void {
  try {
    void Promise.resolve(sfx.play(name)).catch(() => {
      // REASON: chime playback rejection must not disrupt gateway event dispatch
    });
  } catch {
    // REASON: synchronous sfx.play failure must not disrupt gateway event dispatch
  }
}

function isValidTranscriptIndex(idx: number | null, length: number): idx is number {
  return typeof idx === 'number' && Number.isInteger(idx) && idx >= 0 && idx < length;
}

function isStaleTurnId(turnId: unknown, activeTurnId: string | null): boolean {
  return typeof turnId !== 'string' || !turnId || activeTurnId === null || turnId !== activeTurnId;
}

function isValidSampleRate(rate: unknown): rate is number {
  return typeof rate === 'number' && Number.isFinite(rate) && rate > 0 && rate <= MAX_PCM_SAMPLE_RATE;
}

export function haltActiveAudioForCooldown(target: {
  activeTurnId: RefBox<string | null>;
  setListening: (live: boolean) => void;
  captureGeneration: RefBox<number>;
  gatewayMic: RefBox<MicrophonePcmStreamer | undefined>;
  player: RefBox<StreamingAudioPlayer | undefined>;
  microphoneResumeNotBefore: RefBox<number>;
}): void {
  target.activeTurnId.current = null;
  target.setListening(false);
  target.captureGeneration.current = Number.isFinite(target.captureGeneration.current)
    ? target.captureGeneration.current + 1
    : 1;
  stopSilently(() => target.gatewayMic.current?.stop());
  stopSilently(() => target.player.current?.stop());
  target.microphoneResumeNotBefore.current = nextCooldownDeadlineMs();
}

export type VigilDiagnosticData = NonNullable<VoiceDiagnosticEntry['data']>;

type RefBox<T> = { current: T };
type StateSetter<T> = (value: T | ((prev: T) => T)) => void;

type VigilSessionEventState = {
  admittedSessionId: string;
  observedFrom: string;
};

export type VigilBridgeEventContext = {
  client: RustVoiceGatewayClient;
  bridge: RefBox<RustVoiceGatewayClient | undefined>;
  player: RefBox<StreamingAudioPlayer | undefined>;
  gatewayMic: RefBox<MicrophonePcmStreamer | undefined>;
  observeSwitch: string | true | null;
  state: VigilSessionEventState;
  now: () => string;
  logTurn: (input: TurnLogInput) => void;
  setVoiceProfiles: StateSetter<VoiceProfiles>;
  setPanelPending: StateSetter<PanelPendingState>;
  setPanelRequest: StateSetter<PanelRequest | null>;
  setDiagnostics: StateSetter<VoiceDiagnosticEntry[]>;
  setCueNotice: StateSetter<CueNotice | null>;
  setPluginStates: StateSetter<PluginStates>;
  setGatewayMood: StateSetter<string>;
  setRender: StateSetter<RenderFrame | null>;
  setAvatarRequest: StateSetter<AvatarRequest | null>;
  avatarSendController: RefBox<AvatarSendController | null>;
  avatarNames: RefBox<readonly string[]>;
  avatarActionListeners: RefBox<Set<(action: AvatarActionPayload) => void>>;
  setNotice: StateSetter<VigilNotice | null>;
  setToolActivityState: StateSetter<ToolActivityState>;
  setSupportCharacter: StateSetter<string>;
  setCharacters: StateSetter<VigilCharacterInfo[]>;
  charactersRef: RefBox<VigilCharacterInfo[]>;
  supportCharacterRef: RefBox<string>;
  fallbackCharacter: string;
  workspaceOverride: string;
  sfx: { play: (name: 'vigil_tune') => Promise<void> };
  setModelSelection: StateSetter<ModelSelectionState>;
  setAvailableModels: StateSetter<string[]>;
  setError: StateSetter<string | null>;
  setUpdateNeeded: StateSetter<UpdateNeeded | null>;
  setConnected: StateSetter<boolean>;
  connectedRef: RefBox<boolean>;
  setTranscript: StateSetter<TranscriptLine[]>;
  assistantText: RefBox<string>;
  assistantLineIndex: RefBox<number | null>;
  setAssistantResponse: StateSetter<string>;
  setLiveCaption: StateSetter<string>;
  autoMicEnabledRef: RefBox<boolean>;
  autoResumeListeningAfterSwitch: RefBox<boolean>;
  setHerdrFocusChallenge: StateSetter<HerdrPaneFocusChallenge | null>;
  setHerdrCommandChallenge: StateSetter<HerdrCommandChallenge | null>;
  phaseRef: RefBox<VigilPhase>;
  setPhase: StateSetter<VigilPhase>;
  wireNoticesRef: RefBox<WireNotices>;
  setWireNotices: StateSetter<WireNotices>;
  setBrowserSttOffer: StateSetter<BrowserSttOffer>;
  stopCaptureForGate: () => void;
  setSttStatus: StateSetter<string>;
  micFaultRef: RefBox<string>;
  listeningActive: RefBox<boolean>;
  microphoneStarts: RefBox<MicrophoneStartCoordinator>;
  microphoneTimers: RefBox<MicrophoneTimerController | null>;
  activeTurnId: RefBox<string | null>;
  setListening: (live: boolean) => void;
  setPttActive: StateSetter<boolean>;
  captureGeneration: RefBox<number>;
  microphoneResumeNotBefore: RefBox<number>;
  autoStartListening: (reason: string) => void;
  holdMicrophone: (traceEvent: string, data: VigilDiagnosticData, status: string) => void;
  retirePendingAvatarSend: () => void;
  setSessionId: StateSetter<string>;
  sessionConfirmed: RefBox<boolean>;
  microphoneHeldByRefusal: RefBox<boolean>;
  setLiveSessions: StateSetter<LiveSessionsEvent | null>;
  setDirectVerbs: StateSetter<DirectVerbRow[] | null>;
  ensureReplyNoticeCoordinator: () => ReplyNoticeCoordinator;
  setBrainContext: StateSetter<BrainContextEvent | null>;
  setObserving: StateSetter<string | null>;
  retireLivePresentation: () => void;
  setPlaybackLive: StateSetter<boolean>;
  setLink: StateSetter<LinkState>;
  setLinkClockMs: (nowMs: number) => void;
};

function bridgeDiagnosticData(event: BridgeEvent): VigilDiagnosticData {
  if (event.type === 'character_switched') return { character: event.character };
  return voiceEventDiagnosticData(event);
}

function safeSpeakerLabel(characterId: string, list: readonly VigilCharacterInfo[]): string {
  return sanitizeInlineText(displaySpeakerName(characterId, list));
}

function dispatchAvatarAction(action: AvatarActionPayload, ctx: VigilBridgeEventContext): void {
  try {
    ctx.avatarSendController.current?.handleRouted(action);
  } catch {
    // REASON: avatar send bookkeeping errors must not prevent local avatar request dispatch
  }
  const request = avatarRequestFor(action, safeMonoNowMs(), ctx.avatarNames.current);
  if (request === 'clear') ctx.setAvatarRequest(null);
  else if (request) ctx.setAvatarRequest(request);
  for (const listener of Array.from(ctx.avatarActionListeners.current)) {
    try {
      listener(action);
    } catch {
      // REASON: One failing avatar-action subscriber must not abort remaining listeners or gateway dispatch.
    }
  }
}

function applyRenderPresentation(
  event: Extract<BridgeEvent, { type: 'render' }>,
  ctx: VigilBridgeEventContext,
): void {
  ctx.setRender(event.render);
  try {
    const { receipt } = drawRenderReceipt(event.render);
    ctx.bridge.current?.sendRenderReceipt(event.render.renderId, event.render.kind, receipt);
  } catch (error) {
    ctx.bridge.current?.trace('render_receipt_failed', { message: errorMessage(error) });
  }
}

function applyChipOrStatePresentation(
  event: Extract<BridgeEvent, { type: 'chip' | 'chip_cleared' | 'state' }>,
  ctx: VigilBridgeEventContext,
): void {
  if (event.type === 'state' && event.state.mood_current) {
    const mood = sanitizeInlineText(event.state.mood_current);
    if (mood) ctx.setGatewayMood(mood);
  }
  ctx.setNotice((current) => reduceVigilNotice(current, event));
  if (event.type === 'chip') {
    const mood = sanitizeInlineText(moodFromChip(event.chip));
    if (mood) ctx.setGatewayMood(mood);
  }
}

function applyPresencePresentation(
  event: Extract<BridgeEvent, { type: 'presence' }>,
  ctx: VigilBridgeEventContext,
): void {
  if (event.presence.reason === 'brain_tool_started' && !event.presence.brain_tool) {
    ctx.bridge.current?.requestState();
  }
}

function applyPresentationSideEffects(event: BridgeEvent, ctx: VigilBridgeEventContext): void {
  if (event.type === 'mood') ctx.setGatewayMood(sanitizeInlineText(event.mood.mood));
  else if (event.type === 'render') applyRenderPresentation(event, ctx);
  else if (event.type === 'avatar_action') dispatchAvatarAction(event.action, ctx);
  else if (event.type === 'presence') applyPresencePresentation(event, ctx);
  else if (event.type === 'chip' || event.type === 'chip_cleared' || event.type === 'state') {
    applyChipOrStatePresentation(event, ctx);
  }
}

export function applyVigilPresentationEvent(event: BridgeEvent, ctx: VigilBridgeEventContext): void {
  const nowMs = safeWallNowMs();
  ctx.logTurn(event);
  ctx.setVoiceProfiles((profiles) => reduceVoiceProfiles(profiles, event));
  ctx.setPanelPending((state) => reducePanelPending(state, event, nowMs));
  ctx.setPanelRequest((current) => reducePanelRequest(current, event));
  ctx.setDiagnostics((entries) => appendVoiceDiagnostic(entries, 'gateway', event.type, bridgeDiagnosticData(event)));
  ctx.setCueNotice((current) => reduceCueNotice(current, event));
  ctx.setPluginStates((states) => reducePlugins(states, event));
  ctx.setToolActivityState((state) => reduceToolActivity(state, event, nowMs));
  applyPresentationSideEffects(event, ctx);
}

function applyReadyEvent(
  event: Extract<BridgeEvent, { type: 'ready' }>,
  ctx: VigilBridgeEventContext,
): void {
  const character = event.character || ctx.fallbackCharacter;
  const list = event.characters || [];
  ctx.setSupportCharacter(character);
  ctx.setCharacters(list);
  ctx.setModelSelection(confirmModelSelection(event.model || ''));
  ctx.setError(null);
  ctx.setUpdateNeeded(null);
  ctx.setConnected(true);
  ctx.autoResumeListeningAfterSwitch.current = false;
  ctx.bridge.current?.requestState();
  ctx.setTranscript((t) => [...t, { speaker: 'System', text: `${safeSpeakerLabel(character, list)} Rust Voice Gateway online.`, at: ctx.now() }]);
  ctx.autoStartListening('bridge_ready');
}

function applyCharacterSwitchedEvent(
  event: Extract<BridgeEvent, { type: 'character_switched' }>,
  ctx: VigilBridgeEventContext,
): void {
  safePlaySfx(ctx.sfx, 'vigil_tune');
  const character = event.character || ctx.fallbackCharacter;
  const list = event.characters || ctx.charactersRef.current;
  ctx.setSupportCharacter(character);
  ctx.setCharacters(list);
  ctx.assistantText.current = '';
  ctx.assistantLineIndex.current = null;
  ctx.setAssistantResponse(ctx.autoMicEnabledRef.current ? 'Mic auto-starting...' : 'Awaiting frequency activation.');
  ctx.setLiveCaption('');
  ctx.setTranscript([{ speaker: 'System', text: `Memory tuned to ${safeSpeakerLabel(character, list)}. Fresh channel opened.`, at: ctx.now() }]);
  if (ctx.autoResumeListeningAfterSwitch.current) {
    ctx.autoResumeListeningAfterSwitch.current = false;
    ctx.autoStartListening('character_switched');
  }
}

function applyModelAndChallengeEvent(event: BridgeEvent, ctx: VigilBridgeEventContext): void {
  if (event.type === 'models_available') {
    ctx.setAvailableModels(event.models);
    if (event.current) ctx.setModelSelection(confirmModelSelection(event.current));
    return;
  }
  if (event.type === 'model_changed') {
    ctx.setModelSelection(confirmModelSelection(event.model));
    const modelLabel = sanitizeInlineText(event.model);
    ctx.setTranscript((t) => [...t, { speaker: 'System', text: `Pi model switched to ${modelLabel}.`, at: ctx.now() }]);
    return;
  }
  if (event.type === 'herdr_pane_focus_confirmation_requested') {
    ctx.setHerdrFocusChallenge(event.challenge);
    return;
  }
  if (event.type === 'herdr_command_confirmation_requested') {
    ctx.setHerdrCommandChallenge(event.challenge);
  }
}

export function applyVigilConnectionEvent(event: BridgeEvent, ctx: VigilBridgeEventContext): void {
  if (event.type === 'ready') {
    applyReadyEvent(event, ctx);
    return;
  }
  if (event.type === 'character_switched') {
    applyCharacterSwitchedEvent(event, ctx);
    return;
  }
  if (event.type === 'phase') {
    ctx.setPhase(event.phase);
    return;
  }
  applyModelAndChallengeEvent(event, ctx);
}

function applySttErrorEvent(
  event: Extract<BridgeEvent, { type: 'stt_error' }>,
  nowMs: number,
  ctx: VigilBridgeEventContext,
): void {
  ctx.stopCaptureForGate();
  const micReason = sanitizeInlineText(sttFaultMicReason(sttFaultFrom(event.sttError, nowMs)));
  if (micReason) ctx.setSttStatus(micReason);
  ctx.bridge.current?.trace('stt_error_shown', { reason: event.sttError.reason, recoverable: event.sttError.recoverable });
}

function applySttRecoveredEvent(
  prevSttFault: WireNotices['sttFault'],
  nextSttFault: WireNotices['sttFault'],
  ctx: VigilBridgeEventContext,
): void {
  if (nextSttFault !== null) return;
  ctx.setSttStatus('Speech recognition back');
  if (prevSttFault !== null && ctx.connectedRef.current && !ctx.micFaultRef.current) {
    ctx.autoStartListening('stt_recovered');
  }
}

function applyAudioResetEvent(
  event: Extract<BridgeEvent, { type: 'audio_reset' }>,
  ctx: VigilBridgeEventContext,
): void {
  const resumeListening = ctx.listeningActive.current || ctx.microphoneStarts.current.inFlight;
  haltActiveAudioForCooldown(ctx);
  if (resumeListening && !ctx.autoResumeListeningAfterSwitch.current) {
    ctx.autoStartListening('audio_reset');
  }
  ctx.bridge.current?.trace('audio_reset_received', { reason: event.reason });
}

function applyVigilSttAndAudioResetEvent(event: BridgeEvent, ctx: VigilBridgeEventContext): void {
  const nowMs = safeWallNowMs();
  const prevSttFault = ctx.wireNoticesRef.current.sttFault;
  const nextWireNotices = reduceWireNotices(ctx.wireNoticesRef.current, event, nowMs);
  ctx.setWireNotices(nextWireNotices);
  ctx.setBrowserSttOffer((state) => reduceBrowserSttOffer(state, event));
  if (event.type === 'stt_error') applySttErrorEvent(event, nowMs, ctx);
  else if (event.type === 'stt_recovered') applySttRecoveredEvent(prevSttFault, nextWireNotices.sttFault, ctx);
  else if (event.type === 'audio_reset') applyAudioResetEvent(event, ctx);
}

function applyTurnStartedEvent(
  event: { turnId: string; character?: string | null },
  ctx: VigilBridgeEventContext,
): boolean {
  if (!event.turnId || hasUnsafeControlOrInvisible(event.turnId)) return true;
  ctx.activeTurnId.current = event.turnId;
  ctx.assistantText.current = '';
  ctx.setAssistantResponse('...');
  ctx.setTranscript((t) => {
    ctx.assistantLineIndex.current = t.length;
    const character = event.character || ctx.supportCharacterRef.current;
    return [...t, { speaker: safeSpeakerLabel(character, ctx.charactersRef.current), text: '', at: ctx.now() }];
  });
  return false;
}

function applyAssistantDeltaEvent(
  event: Extract<BridgeEvent, { type: 'assistant_delta' }>,
  ctx: VigilBridgeEventContext,
): boolean {
  if (isStaleTurnId(event.turnId, ctx.activeTurnId.current)) return true;
  const delta = sanitizeStreamText(event.delta);
  if (!delta) return true;
  ctx.assistantText.current += delta;
  ctx.setAssistantResponse(ctx.assistantText.current);
  const text = ctx.assistantText.current.trimStart();
  ctx.setTranscript((t) => {
    const idx = ctx.assistantLineIndex.current;
    if (!isValidTranscriptIndex(idx, t.length)) return t;
    const next = [...t];
    next[idx] = { ...next[idx], text };
    return next;
  });
  return false;
}

function applyUserTranscriptEvent(
  event: Extract<BridgeEvent, { type: 'user_transcript' }>,
  ctx: VigilBridgeEventContext,
): boolean {
  const text = sanitizeInlineText(event.text).trim();
  if (!text) return true;
  if (event.final) {
    ctx.setLiveCaption('');
    ctx.setTranscript((t) => [...t, { speaker: 'You', text, at: ctx.now() }]);
  } else {
    ctx.setLiveCaption(text);
  }
  return false;
}

function applyTurnCompletedEvent(
  event: { turnId: string },
  ctx: VigilBridgeEventContext,
): boolean {
  if (isStaleTurnId(event.turnId, ctx.activeTurnId.current)) return true;
  const text = ctx.assistantText.current.trim();
  ctx.setTranscript((t) => {
    const idx = ctx.assistantLineIndex.current;
    ctx.assistantLineIndex.current = null;
    if (!isValidTranscriptIndex(idx, t.length) || !text) return t;
    const next = [...t];
    next[idx] = { ...next[idx], text };
    return next;
  });
  return false;
}

function applyVigilTurnEvent(event: BridgeEvent, ctx: VigilBridgeEventContext): boolean {
  if (event.type === 'turn_started') return applyTurnStartedEvent(event, ctx);
  if (event.type === 'assistant_delta') return applyAssistantDeltaEvent(event, ctx);
  if (event.type === 'user_transcript') return applyUserTranscriptEvent(event, ctx);
  if (event.type === 'turn_completed') return applyTurnCompletedEvent(event, ctx);
  return false;
}

async function enqueueAudioSafely(
  ctx: VigilBridgeEventContext,
  kind: 'audio_chunk' | 'audio_pcm',
  turnId: string,
  index: number,
  run: () => Promise<unknown> | undefined,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    ctx.bridge.current?.trace('audio_enqueue_failed', { kind, turnId, index, message: errorMessage(error) });
  }
}

async function dispatchAudioPayload(
  ctx: VigilBridgeEventContext,
  kind: 'audio_chunk' | 'audio_pcm',
  event: { turnId: string; index: number; chunk: unknown; text: unknown; playbackId: string },
  extraTrace: VigilDiagnosticData,
  enqueue: (chunk: string) => Promise<unknown> | undefined,
): Promise<boolean> {
  const chunk = typeof event.chunk === 'string' ? event.chunk : '';
  const text = typeof event.text === 'string' ? event.text : '';
  ctx.bridge.current?.trace(`${kind}_received`, {
    turnId: event.turnId,
    index: event.index,
    ...extraTrace,
    textChars: text.length,
    base64Chars: chunk.length,
  });
  await enqueueAudioSafely(ctx, kind, event.turnId, event.index, () => enqueue(chunk));
  return false;
}

async function applyAudioChunkEvent(
  event: Extract<BridgeEvent, { type: 'audio_chunk' }>,
  ctx: VigilBridgeEventContext,
): Promise<boolean> {
  if (isStaleTurnId(event.turnId, ctx.activeTurnId.current)) {
    ctx.bridge.current?.trace('audio_chunk_ignored_stale', { turnId: event.turnId, activeTurnId: ctx.activeTurnId.current, index: event.index });
    return true;
  }
  return dispatchAudioPayload(ctx, 'audio_chunk', event, {}, (chunk) =>
    ctx.player.current?.enqueueBase64Wav(chunk, event.turnId, event.playbackId),
  );
}

async function applyAudioPcmEvent(
  event: Extract<BridgeEvent, { type: 'audio_pcm' }>,
  ctx: VigilBridgeEventContext,
): Promise<boolean> {
  if (isStaleTurnId(event.turnId, ctx.activeTurnId.current)) {
    ctx.bridge.current?.trace('audio_pcm_ignored_stale', { turnId: event.turnId, activeTurnId: ctx.activeTurnId.current, index: event.index });
    return true;
  }
  if (!isValidSampleRate(event.sample_rate)) {
    ctx.bridge.current?.trace('audio_pcm_ignored_invalid_sample_rate', { turnId: event.turnId, index: event.index });
    return true;
  }
  return dispatchAudioPayload(ctx, 'audio_pcm', event, { sampleRate: event.sample_rate }, (chunk) =>
    ctx.player.current?.enqueuePcm16(chunk, event.sample_rate, event.turnId, event.playbackId),
  );
}

async function applyVigilAudioEvent(event: BridgeEvent, ctx: VigilBridgeEventContext): Promise<boolean> {
  if (event.type === 'audio_chunk') return applyAudioChunkEvent(event, ctx);
  if (event.type === 'audio_pcm') return applyAudioPcmEvent(event, ctx);
  return false;
}

function resetForChangedSession(sessionId: string, ctx: VigilBridgeEventContext): void {
  ctx.state.admittedSessionId = sessionId;
  ctx.setError(null);
  ctx.setNotice(null);
  ctx.setCueNotice(null);
  ctx.setPanelPending(initialPanelPending);
  ctx.setGatewayMood('');
  ctx.setToolActivityState(initialToolActivity);
  ctx.retirePendingAvatarSend();
  ctx.bridge.current?.requestState();
}

function maybeStartObservedSession(sessionId: string, ctx: VigilBridgeEventContext): void {
  if (ctx.observeSwitch === null || ctx.state.observedFrom === sessionId) return;
  ctx.state.observedFrom = sessionId;
  const sent = ctx.bridge.current?.observeSession(observeTarget(ctx.observeSwitch)) ?? false;
  if (!sent) ctx.setTranscript((t) => [...t, { speaker: 'System', text: 'Observe: not sent (not bound).', at: ctx.now() }]);
}

function isValidSessionId(sessionId: unknown): sessionId is string {
  return typeof sessionId === 'string' && Boolean(sessionId.trim()) && !hasUnsafeControlOrInvisible(sessionId);
}

function resumeHeldMicOnSessionChange(changedSession: boolean, ctx: VigilBridgeEventContext): void {
  if (!changedSession || !ctx.microphoneHeldByRefusal.current) return;
  ctx.microphoneHeldByRefusal.current = false;
  ctx.setError(null);
  ctx.autoStartListening('session_confirmed');
}

export function applyVigilSessionAdmitted(
  event: Extract<BridgeEvent, { type: 'session' }>,
  ctx: VigilBridgeEventContext,
): void {
  if (!isValidSessionId(event.sessionId)) return;
  const changedSession = ctx.state.admittedSessionId !== event.sessionId;
  if (changedSession) resetForChangedSession(event.sessionId, ctx);
  ctx.setHerdrFocusChallenge(null);
  ctx.setHerdrCommandChallenge(null);
  ctx.setUpdateNeeded(null);
  ctx.setSessionId(event.sessionId);
  ctx.setModelSelection(confirmModelSelection(event.model || ''));
  ctx.sessionConfirmed.current = true;
  resumeHeldMicOnSessionChange(changedSession, ctx);
  const sessionLabel = sanitizeInlineText(event.sessionName || event.sessionId);
  ctx.setTranscript((t) => [...t, { speaker: 'System', text: `Pi session ${sessionLabel}`, at: ctx.now() }]);
  maybeStartObservedSession(event.sessionId, ctx);
}

function safeReplyNoticeCoordinator(ctx: VigilBridgeEventContext): ReplyNoticeCoordinator | null {
  try {
    return ctx.ensureReplyNoticeCoordinator();
  } catch (error) {
    ctx.bridge.current?.trace('reply_notice_coordinator_failed', { message: errorMessage(error) });
    return null;
  }
}

function applyWebPushKeyEvent(key: string, ctx: VigilBridgeEventContext): void {
  const coordinator = safeReplyNoticeCoordinator(ctx);
  if (!coordinator) return;
  void Promise.resolve(coordinator.onWebPushKey(key)).then(
    (snapshot) => {
      if (ctx.bridge.current !== ctx.client) return;
      if (snapshot.state === 'failed') ctx.client.trace('reply_notice_not_subscribed', { why: snapshot.capability.status });
    },
    (error: unknown) => {
      if (ctx.bridge.current !== ctx.client) return;
      ctx.client.trace('reply_notice_not_subscribed', { why: errorMessage(error) });
    },
  );
}

function applyPlaybackResumeEvent(
  event: Extract<BridgeEvent, { type: 'playback_resume' }>,
  ctx: VigilBridgeEventContext,
): void {
  if (event.state !== 'started' || !event.turnId || hasUnsafeControlOrInvisible(event.turnId)) return;
  ctx.activeTurnId.current = event.turnId;
  const coordinator = safeReplyNoticeCoordinator(ctx);
  if (!coordinator) return;
  void Promise.resolve(coordinator.onPlaybackResumeStarted(event.turnId)).then(undefined, (error: unknown) => {
    if (ctx.bridge.current !== ctx.client) return;
    ctx.client.trace('reply_notice_not_cleared', { message: errorMessage(error) });
  });
}

function applyVigilReplyNoticeEvent(event: BridgeEvent, ctx: VigilBridgeEventContext): void {
  if (event.type === 'ready') {
    safeReplyNoticeCoordinator(ctx)?.onGatewayConnected();
    return;
  }
  if (event.type === 'web_push_key') {
    applyWebPushKeyEvent(event.key, ctx);
    return;
  }
  if (event.type === 'session') {
    safeReplyNoticeCoordinator(ctx)?.onSessionStarted();
    return;
  }
  if (event.type === 'playback_resume') {
    applyPlaybackResumeEvent(event, ctx);
  }
}

function applyUpdateNeededEvent(
  event: Extract<BridgeEvent, { type: 'update_needed' }>,
  ctx: VigilBridgeEventContext,
): void {
  ctx.setUpdateNeeded(event.update);
  ctx.setError(null);
  ctx.setLink({ linked: false, attempt: 0, delayMs: 0, scheduledAtMs: null, reason: null });
  ctx.holdMicrophone(
    'update_needed',
    { side: event.update.side, product: event.update.product, version: event.update.version, floor: event.update.floor, update_via: event.update.update_via },
    'Update needed before connecting',
  );
}

function appendObserveNotice(
  event: Extract<BridgeEvent, { type: 'observe_started' | 'observe_ended' | 'observe_lagged' }>,
  ctx: VigilBridgeEventContext,
): void {
  const text = sanitizeInlineText(observeNotice(event));
  ctx.setTranscript((t) => [...t, { speaker: 'System', text, at: ctx.now() }]);
}

function applyObserveEvent(event: BridgeEvent, ctx: VigilBridgeEventContext): void {
  if (event.type === 'observe_started' || event.type === 'observe_ended') {
    ctx.setObserving(event.type === 'observe_started' ? sanitizeInlineText(event.sessionId) : null);
    appendObserveNotice(event, ctx);
    return;
  }
  if (event.type === 'observe_lagged') {
    appendObserveNotice(event, ctx);
    return;
  }
  if (event.type === 'observed') {
    const at = ctx.now();
    ctx.setTranscript((t) => reduceObserved(t, event.event, at, (character) => safeSpeakerLabel(character, ctx.charactersRef.current)));
  }
}

function applyMetadataPayloadEvent(event: BridgeEvent, ctx: VigilBridgeEventContext): void {
  if (event.type === 'live_sessions') ctx.setLiveSessions(event);
  else if (event.type === 'direct_verbs') ctx.setDirectVerbs(event.verbs);
  else if (event.type === 'brain_context') ctx.setBrainContext(event);
  else if (event.type === 'avatar_forwarded') {
    try {
      ctx.avatarSendController.current?.handleForwarded(event);
    } catch {
      // REASON: avatar forward bookkeeping errors must not abort remaining session dispatch
    }
  }
}

function applyVigilMetadataAndObserveEvent(event: BridgeEvent, ctx: VigilBridgeEventContext): void {
  if (event.type === 'update_needed') {
    applyUpdateNeededEvent(event, ctx);
    return;
  }
  if (event.type === 'session') {
    applyVigilSessionAdmitted(event, ctx);
    return;
  }
  applyMetadataPayloadEvent(event, ctx);
  applyObserveEvent(event, ctx);
}

function applyVigilDisconnectedEvent(ctx: VigilBridgeEventContext): void {
  ctx.retireLivePresentation();
  ctx.state.admittedSessionId = '';
  ctx.sessionConfirmed.current = false;
  ctx.state.observedFrom = '';
  ctx.autoResumeListeningAfterSwitch.current = false;
  ctx.setObserving(null);
  ctx.setHerdrFocusChallenge(null);
  ctx.setHerdrCommandChallenge(null);
  ctx.setModelSelection(rejectModelSelection);
  ctx.activeTurnId.current = null;
  ctx.assistantLineIndex.current = null;
  ctx.stopCaptureForGate();
  resetVigilOutputOnDisconnect(ctx.player.current, (error) => {
    ctx.bridge.current?.trace('playback_output_reset_failed', { message: errorMessage(error) });
  });
  ctx.microphoneResumeNotBefore.current = nextCooldownDeadlineMs();
  ctx.setConnected(false);
  ctx.setPlaybackLive(false);
  ctx.setNotice(null);
  if (!ctx.bridge.current?.updateNeeded) {
    ctx.setTranscript((t) => {
      if (t[t.length - 1]?.text === 'Vigil bridge link lost. Re-establishing...') return t;
      return [...t, { speaker: 'System', text: 'Vigil bridge link lost. Re-establishing...', at: ctx.now() }];
    });
  }
}

function applyVigilErrorEvent(
  event: Extract<BridgeEvent, { type: 'error' }>,
  ctx: VigilBridgeEventContext,
): void {
  if (isAvatarAnswerError(event.code)) {
    ctx.bridge.current?.trace('avatar_send_refused', { code: event.code });
    try {
      ctx.avatarSendController.current?.handleRefused(event.code, event.message);
    } catch {
      // REASON: avatar refusal bookkeeping errors must not abort gateway error handling
    }
    return;
  }
  if (isWireNoticeError(event)) {
    ctx.bridge.current?.trace('wire_notice_error', { code: wireErrorCode(event), request_id: event.requestId ?? null });
    return;
  }
  const refusal = vigilRefusal(event.message, { sessionConfirmed: ctx.sessionConfirmed.current, workspaceOverride: ctx.workspaceOverride });
  ctx.setModelSelection(rejectModelSelection);
  ctx.setError(event.reason ? null : sanitizeInlineText(refusal.text));
  ctx.setPhase('error');
  if (event.reason) {
    ctx.holdMicrophone('gateway_mic_stopped_unlinked', { reason: event.reason }, sanitizeInlineText(vigilLinkMicLine(event.reason)));
  } else if (refusal.stopMicrophone) {
    ctx.holdMicrophone('gateway_mic_stopped_refused', { sessionConfirmed: ctx.sessionConfirmed.current }, 'Mic stopped: the gateway refused the session');
  }
}

export async function dispatchVigilBridgeEvent(event: BridgeEvent, ctx: VigilBridgeEventContext): Promise<void> {
  const bridgeAtStart = ctx.bridge.current;
  applyVigilPresentationEvent(event, ctx);
  applyVigilConnectionEvent(event, ctx);
  applyVigilSttAndAudioResetEvent(event, ctx);
  if (applyVigilTurnEvent(event, ctx)) return;
  if (await applyVigilAudioEvent(event, ctx)) return;
  if (ctx.bridge.current !== bridgeAtStart) return;
  applyVigilMetadataAndObserveEvent(event, ctx);
  applyVigilReplyNoticeEvent(event, ctx);
  if (event.type === 'disconnected') applyVigilDisconnectedEvent(ctx);
  const linkNowMs = safeWallNowMs();
  ctx.setLink((state) => reduceLinkState(state, event, linkNowMs));
  if (event.type === 'reconnecting') ctx.setLinkClockMs(linkNowMs);
  if (event.type === 'error') applyVigilErrorEvent(event, ctx);
}
