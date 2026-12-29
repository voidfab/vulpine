// The showcase's scripted call as pure functions — its stations, the session
// the frames and the Operations panel read, and the frame props for any phase. main.tsx mounts the page on import,
// so tests build every state the page shows from here. The session is typed as the live one (no cast): a panel that
// reads one more field of the session fails tsc here, instead of throwing when someone clicks it.
import { initialBrowserSttOffer } from '@voidfab/vulpine-voice-client';
import { basePaletteForMood, CLOSED_MOUTH, initialPluginStates, initialToolActivity, readToolActivity, type PluginReadings } from '@voidfab/vulpine-voice-client/presentation';
import { initialWireNotices } from '@voidfab/vulpine-voice-ui-state';
import agentsManifest from '../../../../catalog/agents/manifest.json';
import type { VigilFrameProps, PortraitReading } from '../frame/types';
import { displaySpeakerName, type FaceSet } from '../portrait/faceFrames';
import type { VigilCharacterInfo } from '../services/gatewayClient';
import { vigilRefusal, vigilWireReading } from '../session/gatewaySignals';
import type { MicChoice, MicDevice } from '../session/micChoice';
import { NO_VOICE_PROFILES } from '../session/sessionChoices';
import type { VigilSession, TranscriptLine } from '../session/useVigilSession';
import { vigilVoiceChrome, type VoiceChrome, type VoiceSessionPhase } from '../voiceChrome';

export const USER = "What's holding up pane four?";
export const REPLY = 'Pane four stopped on an approval for the migration. The schema diff touches the traces table. Say approve and I will let it run.';

/** The refusal the error pin plays: one from the gateway's catalog (the gateway). */
export const SCRIPTED_REFUSAL = "tts_adapter_failed: My voice would not start, so I couldn't connect.";

/** The session's error for a phase: the scripted refusal on the error pin, in the live session's words (vigilRefusal); else none. */
export function scriptedError(phase: VoiceSessionPhase): string | null {
  return phase === 'error' ? vigilRefusal(SCRIPTED_REFUSAL, { sessionConfirmed: false, workspaceOverride: '' }).text : null;
}

/** The committed roster's stations (catalog/agents/manifest.json: the Operator at 140.85). */
// SAFETY: catalog/agents/manifest.json is schema-validated at build time and its character entries match VigilCharacterInfo.
const ROSTER = (agentsManifest.characters as VigilCharacterInfo[]).filter((character) => character.enabled !== false);

/**
 * The stations the showcase adds so tune, Memory and the station static have somewhere to go. They are
 * samples and say so; no gateway ever sees them. The speaker
 * name keeps a no-break space, so a name plate (the Transceiver's LCD row) never splits it over two lines.
 */
const SAMPLE_STATIONS: VigilCharacterInfo[] = [
  { id: 'sample-2', displayName: 'Sample station 2', speakerName: 'Sample\u00a02', frequency: '141.12' },
  { id: 'sample-3', displayName: 'Sample station 3', speakerName: 'Sample\u00a03', frequency: '141.80' },
  { id: 'sample-4', displayName: 'Sample station 4', speakerName: 'Sample\u00a04', frequency: '140.48' },
];

/** At least this many stations, so tune moves and Memory offers a choice. */
const MIN_STATIONS = 4;

/**
 * The showcase's stations: the persona faces this checkout has (one station each, as before), else the
 * committed roster, padded with the samples to four. Pure.
 */
export function showcaseStations(faceIds: readonly string[]): VigilCharacterInfo[] {
  const seen = new Set<string>();
  const uniqueIds: string[] = [];
  for (const rawId of faceIds) {
    const id = rawId.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    uniqueIds.push(id);
    if (uniqueIds.length >= 8) break;
  }
  const installed: VigilCharacterInfo[] = uniqueIds.map((id, index) => {
    const token = id.split(/[-_]/).find((part) => part.length > 0) ?? id;
    return {
      id,
      displayName: id.replace(/[-_]/g, ' ').trim() || id,
      speakerName: token.replace(/^./, (c) => c.toUpperCase()),
      frequency: (140.15 + index * 0.27).toFixed(2),
    };
  });
  const stations = installed.length ? installed : [...ROSTER];
  for (const sample of SAMPLE_STATIONS) {
    if (stations.length >= MIN_STATIONS) break;
    if (!stations.some((s) => s.id === sample.id || s.frequency === sample.frequency)) stations.push(sample);
  }
  return stations;
}

/** The inputs the Voice tab lists: the showcase opens no microphone, so they are scripted and say so. */
export const SHOWCASE_MIC_DEVICES: MicDevice[] = [
  { deviceId: 'showcase-built-in', label: 'Built-in microphone (scripted)', kind: 'audioinput' },
  { deviceId: 'showcase-interface', label: 'USB audio interface, 14 inputs (scripted)', kind: 'audioinput' },
];
export const SHOWCASE_MIC_CHOICE: MicChoice = { deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false };
export const SHOWCASE_MODELS = ['codex', 'claude'];

/** The settings the Operations panel changes, which the page keeps. */
export type ShowcaseControls = { micChoice: MicChoice; showStatus: boolean; autoMicEnabled: boolean; llmModel: string };

/** What the page does when a frame or the panel asks; the rest of the session's actions do nothing in a scripted call. */
export type ShowcaseActions = {
  chooseMic: (next: MicChoice) => void;
  toggleStatus: () => void;
  toggleAutoMic: () => void;
  switchCharacter: (id: string) => void;
  switchModel: (model: string) => void;
  openMemory: () => void;
  openOperations: () => void;
  openTranscript: () => void;
  /** Operations on its Voice tab, the Transceiver's error ticker's tap (VigilFrameProps.openVoice). */
  openVoice: () => void;
};

/** One moment of the scripted call: the phase and how far through it, the station, and what the page has switched on. */
export type ScriptedCall = {
  phase: VoiceSessionPhase;
  /** 0..1 through the phase: how much of the caption is heard and the reply spoken. */
  progress: number;
  /** The scripted voice level (the page's 70 ms meter). */
  level: number;
  history: TranscriptLine[];
  stations: VigilCharacterInfo[];
  station: number;
  tuning: boolean;
  mood: string;
  tick: number;
  plugins: PluginReadings;
  supportFace: (id: string) => FaceSet;
  operatorFace: FaceSet;
  /** The support portrait's extras: the rig, the effect, the rig row's tool state. */
  support?: Partial<PortraitReading>;
  /** The operator portrait's extras: the camera and the pass over it. */
  operator?: Partial<PortraitReading>;
  controls: ShowcaseControls;
  nowMs: number;
};

/** Clamp a finite ratio to [0, 1]; non-finite values fall back to 0. */
function clampUnit(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

/** The transcript as the phase shows it: the history with the support name filled in, the user's turn once thinking starts, the reply as it is spoken. */
function transcriptFor(history: TranscriptLine[], supportName: string, phase: VoiceSessionPhase, progress: number): TranscriptLine[] {
  const clamped = clampUnit(progress);
  const lines: TranscriptLine[] = history.map((line) => (line.speaker === 'support' ? { ...line, speaker: supportName } : line));
  if (phase === 'thinking' || phase === 'speaking') lines.push({ speaker: 'You', text: USER, at: '14:31' });
  if (phase === 'speaking') lines.push({ speaker: supportName, text: REPLY.slice(0, Math.ceil(REPLY.length * clamped)), at: '14:31' });
  return lines;
}

const noop = () => {};
const resolved = async () => {};

/** Every field a live session carries — the moment's words and levels, the page's controls, the live session's own starting state for the rest. */
function showcaseSession(call: ScriptedCall, words: { transcript: TranscriptLine[]; liveCaption: string; error: string | null; supportCharacter: string }, chrome: VoiceChrome, actions: ShowcaseActions): VigilSession {
  const { controls } = call;
  const nowMs = Number.isFinite(call.nowMs) ? call.nowMs : 0;
  return {
    observing: null, avatarRequest: null, onAvatarAction: () => noop, reportRig: noop, redeclareAvatar: noop, setAvatarRigPresent: noop, render: null, dismissRender: noop, pendingPanel: { show: 'none' },
    // The scripted showcase has no gateway and must not pretend to accept typed sends.
    browserSttOffer: initialBrowserSttOffer, sendBrowserDictation: () => 'refused', sendTypedText: () => false,
    phase: call.phase, gatewayMood: call.mood, notice: null, toolActivity: readToolActivity(initialToolActivity, nowMs),
    wire: vigilWireReading(initialWireNotices, initialToolActivity, nowMs), pluginStates: initialPluginStates,
    transcript: words.transcript, assistantResponse: '', supportCharacter: words.supportCharacter, characters: call.stations,
    inputLevel: chrome.inputLevel, outputLevel: chrome.outputLevel, outputMouth: CLOSED_MOUTH, error: words.error, connected: true,
    liveCaption: words.liveCaption, sttStatus: 'Showcase: scripted call', llmModel: controls.llmModel, pendingModel: '', availableModels: SHOWCASE_MODELS,
    pttActive: false, showStatus: controls.showStatus, autoMicEnabled: controls.autoMicEnabled, sessionId: 'showcase', diagnostics: [],
    herdrFocusChallenge: null, herdrCommandChallenge: null, decideHerdrFocus: noop, decideHerdrCommand: noop,
    placeCall: resolved, startPushToTalk: resolved, stopTalking: noop, interrupt: noop, newCall: noop, testCall: noop,
    toggleStatus: actions.toggleStatus, toggleAutoMic: actions.toggleAutoMic, micChoice: controls.micChoice, micDevices: SHOWCASE_MIC_DEVICES,
    chooseMic: actions.chooseMic, refreshMicDevices: resolved, switchCharacter: actions.switchCharacter, switchModel: actions.switchModel, clearDiagnostics: noop,
    // A scripted call is always linked with a microphone, so no press is ever refused
    micFault: '', actionNotice: null,
    // The options drawer's session fields; the showcase mounts no options, so none is called
    requestAvatar: noop, showRender: noop, liveSessions: null, listSessions: () => false, offersControl: () => false, observeSwitch: null,
    // A scripted call is always linked
    link: { linked: true, attempt: 0, delayMs: 0, scheduledAtMs: null, reason: null }, linkRow: 'linked',
    // No fault to retry, no clip sent, nothing to rebind in a scripted call
    retryMicrophone: resolved, sendAvatar: () => false, avatarSend: null, applyObserveSwitch: () => false,
    // The room, reconnect, the motion-plan switch and the voices; a scripted call lists none
    room: '', applyRoom: () => false, reconnect: noop, setMotionPlan: noop, voiceProfiles: NO_VOICE_PROFILES, switchVoice: () => false,
    // A scripted call has no gateway to list its direct verbs
    directVerbs: null, brainContext: null,
    // A scripted call has no gateway to push for it
    replyNotice: { on: false, state: 'off' }, setReplyNotice: resolved,
    // A scripted call has no gateway chip to tap
    tapNotice: () => false,
    // A scripted call has no gateway version hold
    updateNeeded: null, retryAfterUpdate: noop,
  };
}

/**
 * The scripted call at one moment, as the live page derives it from its session (main.tsx): the chrome carries
 * the session's error, and an error puts both portraits in their error state; tuning shows the support
 * station's static.
 */
export function scriptedCall(call: ScriptedCall, actions: ShowcaseActions): { session: VigilSession; chrome: VoiceChrome; props: VigilFrameProps } {
  const { phase, stations } = call;
  const progress = clampUnit(call.progress);
  const level = clampUnit(call.level);
  const stationIndex = stations.length
    ? Number.isFinite(call.station)
      ? ((Math.trunc(call.station) % stations.length) + stations.length) % stations.length
      : 0
    : 0;
  const character = stations.length ? stations[stationIndex] : undefined;
  const supportName = character ? displaySpeakerName(character.id, stations) : 'Operator';
  const liveCaption = phase === 'armed' ? USER.slice(0, Math.ceil(USER.length * progress)) : '';
  const transcript = transcriptFor(call.history, supportName, phase, progress);
  const error = scriptedError(phase);
  const chrome = vigilVoiceChrome({
    session: phase, inputLevel: phase === 'armed' ? level : 0.05, outputLevel: phase === 'speaking' ? level : 0, error: error ? { message: error } : null,
  });
  const shown = (base: PortraitReading['state']): PortraitReading['state'] => (error ? 'error' : base);
  const session = showcaseSession(call, { transcript, liveCaption, error, supportCharacter: character?.id ?? '' }, chrome, actions);
  const support: PortraitReading = {
    set: character ? call.supportFace(character.id) : call.operatorFace, name: supportName, level: chrome.outputLevel,
    active: chrome.presentation === 'speaking' || chrome.presentation === 'thinking', state: call.tuning ? 'tuning' : shown(chrome.presentation),
    ...call.support,
  };
  const operator: PortraitReading = {
    set: call.operatorFace, name: 'You', level: chrome.inputLevel, active: chrome.presentation === 'listening', state: shown(chrome.presentation),
    ...call.operator,
  };
  const props: VigilFrameProps = {
    session, chrome, support, operator, frequency: character?.frequency ?? '140.85', dialogLines: transcript, systemNotice: 'Showcase: scripted call',
    plugins: call.plugins, mood: { name: call.mood, palette: basePaletteForMood(call.mood) }, tick: call.tick, reducedMotion: chrome.reducedMotionActive,
    openMemory: actions.openMemory, openOperations: actions.openOperations, copyTranscript: noop, openTranscript: actions.openTranscript,
    openVoice: actions.openVoice,
  };
  return { session, chrome, props };
}
