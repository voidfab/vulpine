/**
 * The session choices the Glyph's Operations had
 * and Vigil's drawer lacked, as pure functions. The session hook (useVigilSession) and the drawer (vigilOptions,
 * src/settings.ts) read them.
 *
 * - Avatar follows replies: the gateway's motion plan picks a face or a gesture for this page's
 *   rig after each reply; the switch turns it off for this session (`motion_plan_switch`). Ships on.
 * - Room: the label this page declares at hello, e.g. `kitchen`; empty is the gateway's default.
 * - Voice: the persona's voices from the gateway's `voice_profiles_available`, picked with `switchPersonaVoice`.
 */
import {
  hasLoneSurrogate,
  hasUnsafeControlOrInvisible,
  type PendingProfileSelection,
  type PersonaProfileInfo,
  type VoiceClientEvent,
} from '@voidfab/vulpine-voice-client';
import { parseBooleanQueryParam } from '../queryParams';

export { parseBooleanQueryParam };

const BOOL_TRUE_WORDS = new Set(['1', 'true', 'on']);

/** `?motionPlan=0|1` (also false/true, off/on); null when absent or another word. */
export function motionPlanParam(search: string): boolean | null {
  return parseBooleanQueryParam(search, 'motionPlan');
}

export function clientSttParam(search: string): boolean {
  const params = new URLSearchParams(search);
  if (!params.has('clientStt')) return false;
  const raw = params.get('clientStt') ?? '';
  if (hasUnsafeControlOrInvisible(raw) || hasLoneSurrogate(raw)) return false;
  const normalized = raw.replace(/^ +| +$/g, '').toLowerCase();
  return normalized === '' || BOOL_TRUE_WORDS.has(normalized);
}

export function pageClientSttSwitch(): boolean {
  return typeof window === 'object' && window.location ? clientSttParam(window.location.search) : false;
}

/** The caption under the switch, by position (the Glyph's motionPlanCaption, in Vigil's portrait words). */
export function motionPlanLine(on: boolean): string {
  return on
    ? 'After each reply the decision model picks a face or a gesture for the portrait (the fox\'s clips, the Live2D model\'s expressions).'
    : 'Off: the portrait shows what the session is doing; no face or gesture is planned for replies.';
}

/** The longest room label the drawer takes (the Glyph's input bound). */
export const ROOM_MAX = 40;

/**
 * A room label as typed, normalized (trimmed, lowercase, inner spaces as dashes), or null when it is not a label:
 * letters, digits, `-` and `_` only, at most 40 (never an address, a path or a URL). Empty is the gateway's default.
 */
export function roomLabel(text: string): string | null {
  if (hasUnsafeControlOrInvisible(text)) return null;
  const room = text.replace(/^ +| +$/g, '').toLowerCase().replace(/ +/g, '-');
  if (room === '') return '';
  return room.length <= ROOM_MAX && /^[a-z0-9][a-z0-9_-]*$/.test(room) ? room : null;
}

/** `?room=<label>`; null when absent or not a label. */
export function roomParam(search: string): string | null {
  const raw = new URLSearchParams(search).get('room');
  return raw === null ? null : roomLabel(raw);
}

/** What the Room row says the page declares. */
export function roomLine(room: string, connected: boolean): string {
  const declared = room ? `This page declares the room ${room}` : 'This page declares no room: the gateway\'s default room';
  return connected ? `${declared}.` : `${declared} (applied when it links).`;
}

/** The gateway's voices for this session, as `voice_profiles_available` last said, and the pick in flight. */
export type VoiceProfiles = {
  personas: PersonaProfileInfo[];
  currentPersona: string;
  currentVoice: string;
  currentVoiceLabel: string;
  voiceSource: string;
  locked: boolean;
  pending: PendingProfileSelection | null;
};

export const NO_VOICE_PROFILES: VoiceProfiles = {
  personas: [], currentPersona: '', currentVoice: '', currentVoiceLabel: '', voiceSource: '', locked: false, pending: null,
};

/** The profiles after one Client Core event (any other event leaves them as they were). */
export function reduceVoiceProfiles(state: VoiceProfiles, event: VoiceClientEvent): VoiceProfiles {
  if (event.type === 'voice_profiles_available') {
    return {
      personas: event.personas, currentPersona: event.currentPersona, currentVoice: event.currentVoice,
      currentVoiceLabel: event.currentVoiceLabel, voiceSource: event.voiceSource, locked: event.selectionLocked, pending: state.pending,
    };
  }
  if (event.type === 'pending_profile_selection') return { ...state, pending: event.selection };
  return state;
}

/** The current persona's voices the Voice select offers (the current one kept first when the list lacks it). */
export function voiceChoices(state: VoiceProfiles): Array<{ id: string; label: string }> {
  const persona = state.personas.find((entry) => entry.id === state.currentPersona);
  const voices = (persona?.voices ?? []).map((voice) => ({ id: voice.id, label: voice.label || voice.id }));
  if (state.currentVoice && !voices.some((voice) => voice.id === state.currentVoice)) {
    voices.unshift({ id: state.currentVoice, label: state.currentVoiceLabel || state.currentVoice });
  }
  return voices;
}

/** Why the Voice select is disabled, or null when a pick can be sent. */
export function voiceBlocked(state: VoiceProfiles, connected: boolean): string | null {
  if (!connected) return 'No link: the gateway lists the voices once it links.';
  if (!state.currentPersona) return 'This gateway has not listed its voices for this session.';
  if (state.locked) return 'Voice switching is locked by the gateway\'s deployment.';
  if (state.pending) return 'A voice change is in flight; the session reopens with it.';
  if (voiceChoices(state).length < 2) return 'This persona has one voice here; the deployment\'s voice stays.';
  return null;
}

/** The line under the select: the effective voice and where it came from. */
export function voiceLine(state: VoiceProfiles): string {
  if (!state.currentVoice) return 'Effective voice: the gateway\'s default.';
  const source = state.voiceSource ? ` · ${state.voiceSource}` : '';
  return `Effective voice: ${state.currentVoiceLabel || state.currentVoice}${source}.`;
}
