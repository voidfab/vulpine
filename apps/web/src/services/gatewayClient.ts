import { VIGIL_AVATAR_ACTIONS, VIGIL_AVATAR_VOCABULARY } from '../portrait/avatarRequest';
import agentsManifest from '../../../../catalog/agents/manifest.json';
import { PROTOCOL_VERSION } from '@voidfab/vulpine-protocol';
import { loadAgentWorkspaceIds } from './agentWorkspaces';
import { gatewayEnv, vigilEnv } from '../vigilEnv';
import { VIGIL_DECLARED_KINDS } from '../render/registry';
import { observerDeclaration } from '../session/observeSession';
import { pageClientSttSwitch } from '../session/sessionChoices';
import { VIGIL_CLIENT_VERSION } from '../vigilVersion';
import { BROWSER_STT_MODEL, createSessionOwnerStore, createSpeechCapabilityOffer, MicrophonePcmStreamer, StreamingAudioPlayer, VoiceGatewayClient, type SpeechCapabilityOffer, type VoiceCharacterInfo, type VoiceClientEvent, type VoicePhase } from '@voidfab/vulpine-voice-client';

export { MicrophonePcmStreamer, StreamingAudioPlayer };
export type VigilPhase = VoicePhase;
export type VigilCharacterInfo = VoiceCharacterInfo;
export type BridgeEvent = VoiceClientEvent;

// This shell owns one voice connection per window. Reconnect/same-tab reload
// only; extra simultaneous connections must choose distinct stable slots.
const vigilOwnerStore = createSessionOwnerStore('window-primary-voice');

// SAFETY: catalog/agents/manifest.json characters conform to VigilCharacterInfo schema
const vigilCharacters = (agentsManifest.characters as VigilCharacterInfo[]).filter((character) => character.enabled !== false);
// The ids come out of catalog/agents/<agent>/SYSTEM.md via agentWorkspaces.ts.
const agentWorkspaceIds = loadAgentWorkspaceIds();

const rawBargeInLevel = Number(vigilEnv(import.meta.env, 'BARGE_IN_MIN_LEVEL') ?? 0.18);
const safeBargeInLevel = Number.isFinite(rawBargeInLevel) ? Math.min(1, Math.max(0, rawBargeInLevel)) : 0.18;

export const vigilRuntimeConfig = {
  gatewayUrl: gatewayEnv(import.meta.env, 'URL') || 'ws://127.0.0.1:28780',
  // One agent, `operator`.
  agent: gatewayEnv(import.meta.env, 'AGENT') || 'operator',
  workspace: gatewayEnv(import.meta.env, 'WORKSPACE') || '',
  // the operator's `vigil` loadout: a call, every final is a request.
  loadout: gatewayEnv(import.meta.env, 'LOADOUT') || 'vigil',
  // No client-side persona fallback. Unset is sent as null and the gateway's
  // `[frontend] default_persona` (the Operator, `vulpi-operator`) answers, as it does for Glyph.
  persona: gatewayEnv(import.meta.env, 'PERSONA') || '',
  model: gatewayEnv(import.meta.env, 'MODEL') || '',
  debugTraces: gatewayEnv(import.meta.env, 'DEBUG_TRACES') === 'true',
  bargeInMinimumLevel: safeBargeInLevel,
};

export const VIGIL_BROWSER_STT_OFFER: SpeechCapabilityOffer = createSpeechCapabilityOffer({
  client_kind: 'browser',
  stt_engine: 'whisper-tiny',
  tts_engine: null,
  codecs: ['pcm16'],
  sample_rate: BROWSER_STT_MODEL.sampleRateHz,
  sample_rates: [BROWSER_STT_MODEL.sampleRateHz, 24000],
  requested_turn_authority: 'gateway',
  healthy: true,
  battery_pct: null,
  thermal_throttled: false,
});

export class RustVoiceGatewayClient extends VoiceGatewayClient {
  /** `observe` (the `?observe` dev switch): bind as a text-only vigil ui skin that may follow another session.
   * `room`: Session → Room's label, declared at hello ('' the gateway's default). */
  constructor(onTrace?: ConstructorParameters<typeof VoiceGatewayClient>[0]['onTrace'], observe: string | true | null = null, room = '', replyNotice = false, clientStt = pageClientSttSwitch()) {
    const agent = vigilRuntimeConfig.agent;
    super({
      ownerStore: vigilOwnerStore,
      url: vigilRuntimeConfig.gatewayUrl,
      clientId: 'vulpine-vigil-ui',
      agent,
      workspaceOverride: vigilRuntimeConfig.workspace,
      loadout: vigilRuntimeConfig.loadout,
      persona: vigilRuntimeConfig.persona,
      model: vigilRuntimeConfig.model,
      characters: vigilCharacters,
      agentWorkspaceIds,
      debugTraces: vigilRuntimeConfig.debugTraces,
      protocolVersion: PROTOCOL_VERSION,
      clientVersion: VIGIL_CLIENT_VERSION,
      inputSampleRatesHz: [24000],
      tools: ['vigil.display', 'vigil.avatar'],
      // What the clip rig renders — its three
      // verbs and the vulpi rig's clip names, read from its table (src/portrait/avatarRequest.ts).
      avatarActions: [...VIGIL_AVATAR_ACTIONS],
      avatarVocabulary: VIGIL_AVATAR_VOCABULARY,
      // The render kinds the panel draws (src/render/registry.tsx). card.v1 and its
      // twelve block kinds by default.
      renderKinds: [...VIGIL_DECLARED_KINDS],
      confirmationActions: ['herdr.pane.focus', 'herdr.pane.command'],
      unimplementedToolMessage: 'Vigil UI tool execution is not implemented yet',
      bargeInMinimumLevel: vigilRuntimeConfig.bargeInMinimumLevel,
      // Look → Support portrait → "Avatar follows replies" sends `motion_plan_switch`, and
      // Session → Room declares the page's room
      motionPlanSwitch: true,
      // Session → Direct verbs lists the gateway's closed verbs (sent once at bind)
      directVerbs: true,
      // Session → Brain context shows the context after each turn
      brainContext: true,
      // A chip with an action gets a "Run it" key over every frame (the missed-address offer)
      chipTap: true,
      // CueNotices.ts reads announce_cue and laughter events
      announceCue: true,
      laughter: true,
      // The brain shows, hides or closes the conversation panel (the transcript drawer)
      panelControl: true,
      // Session → Notify (off by default): ask for the gateway's Web Push key, and for a reply a
      // lost link cut off
      webPush: replyNotice,
      resumeReplies: replyNotice,
      clientSpeechSlots: true,
      ...(clientStt && observe === null ? { speechOffer: VIGIL_BROWSER_STT_OFFER } : {}),
      ...(room ? { room } : {}),
      onTrace,
      ...observerDeclaration(observe),
    });
  }
}
