import { act } from 'react';
import { initialBrowserSttOffer } from '@voidfab/vulpine-voice-client';
import { CLOSED_MOUTH, initialPluginStates, initialToolActivity, readToolActivity } from '@voidfab/vulpine-voice-client/presentation';
import { initialWireNotices } from '@voidfab/vulpine-voice-ui-state';
import type { VigilOptions } from '../../src/operations/vigilOptions';
import { vigilWireReading } from '../../src/session/gatewaySignals';
import { NO_VOICE_PROFILES } from '../../src/session/sessionChoices';
import type { VigilSession } from '../../src/session/useVigilSession';
import { readVigilSettings } from '../../src/settings';
import type { Dom } from './harness';

const noop = () => undefined;
const resolved = async () => {};
const refused = () => false;

export function inertUiSession(overrides: Partial<VigilSession> = {}): VigilSession {
  return {
    observing: null, avatarRequest: null, onAvatarAction: () => noop, reportRig: noop,
    redeclareAvatar: noop, setAvatarRigPresent: noop, render: null, dismissRender: noop,
    browserSttOffer: initialBrowserSttOffer, sendBrowserDictation: () => 'refused', sendTypedText: refused,
    phase: 'idle', gatewayMood: 'steady', notice: null,
    toolActivity: readToolActivity(initialToolActivity, 0), wire: vigilWireReading(initialWireNotices, initialToolActivity, 0), pluginStates: initialPluginStates,
    transcript: [], assistantResponse: '', supportCharacter: 'operator', characters: [],
    inputLevel: 0, outputLevel: 0, outputMouth: CLOSED_MOUTH, error: null, connected: true,
    liveCaption: '', sttStatus: 'Microphone off', llmModel: '', pendingModel: '', availableModels: [],
    pttActive: false, showStatus: false, autoMicEnabled: false, sessionId: 'own-session', diagnostics: [],
    herdrFocusChallenge: null, herdrCommandChallenge: null, decideHerdrFocus: noop, decideHerdrCommand: noop,
    placeCall: resolved, startPushToTalk: resolved, stopTalking: noop, interrupt: noop, newCall: noop, testCall: noop,
    toggleStatus: noop, toggleAutoMic: noop,
    micChoice: { deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false }, micDevices: [],
    chooseMic: noop, refreshMicDevices: resolved, switchCharacter: noop, switchModel: noop, clearDiagnostics: noop,
    micFault: '', actionNotice: null, requestAvatar: noop, showRender: noop, liveSessions: null,
    listSessions: refused, offersControl: refused, observeSwitch: null,
    link: { linked: true, attempt: 0, delayMs: 0, scheduledAtMs: null, reason: null }, linkRow: 'linked',
    retryMicrophone: resolved, sendAvatar: refused, avatarSend: null, applyObserveSwitch: refused,
    room: '', applyRoom: refused, reconnect: noop, setMotionPlan: noop, voiceProfiles: NO_VOICE_PROFILES,
    switchVoice: refused, directVerbs: null, brainContext: null, tapNotice: refused,
    replyNotice: { on: false, state: 'off' }, setReplyNotice: resolved,
    ...overrides,
  };
}

export function inertUiOptions(overrides: Partial<VigilOptions> = {}): VigilOptions {
  return {
    settings: readVigilSettings({ env: {}, search: '', origin: 'http://127.0.0.1', storage: null }),
    update: noop, portraitStatus: 'the persona faces draw', supportRig: undefined, rigNames: [],
    live2d: { emotes: [], wear: noop, worn: null }, roamNow: false, setRoamNow: noop,
    supportEffect: null, effectStats: null,
    camera: { state: 'off', word: 'off', start: noop, stop: noop, choice: { deviceId: '', deviceLabel: '' }, cameras: [], choose: noop, refresh: noop },
    operatorFeed: {}, lastRig: null, reportRig: noop, caption: '', applyObserve: noop,
    clipRoute: false, setClipRoute: noop, setMotionPlan: noop, applyRoom: noop,
    ...overrides,
  };
}

export function emptyUiMediaStream(dom: Dom): MediaStream {
  const stream = new dom.window.MediaStream();
  return Object.assign(stream, {
    id: 'empty-ui-fixture', active: false,
    onaddtrack: null, onremovetrack: null,
    addEventListener: EventTarget.prototype.addEventListener.bind(stream),
    removeEventListener: EventTarget.prototype.removeEventListener.bind(stream),
    dispatchEvent: EventTarget.prototype.dispatchEvent.bind(stream),
    addTrack(_track: MediaStreamTrack): never { throw new Error('Tracks forbidden in UI fixture'); },
    removeTrack(_track: MediaStreamTrack) {},
    clone: () => emptyUiMediaStream(dom),
    getTracks: (): MediaStreamTrack[] => [],
    getAudioTracks: (): MediaStreamTrack[] => [],
    getVideoTracks: (): MediaStreamTrack[] => [],
    getTrackById: (_id: string): MediaStreamTrack | null => null,
  });
}

export async function flushUiFixture(work: () => void | Promise<void> = noop): Promise<void> {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });
  try {
    await act(async () => {
      await work();
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
  } finally {
    if (previous) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previous);
    else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  }
}
