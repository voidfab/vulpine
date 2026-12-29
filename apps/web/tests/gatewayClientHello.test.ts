import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  ANNOUNCE_CUE_FEATURE,
  BRAIN_CONTEXT_FEATURE,
  CLIENT_SPEECH_SLOTS_FEATURE,
  DIRECT_VERBS_FEATURE,
  LAUGHTER_FEATURE,
  serializeSpeechCapabilityOffer,
  voiceEventDiagnosticData,
} from '@voidfab/vulpine-voice-client';
import { CHIP_TAP_FEATURE, MOTION_PLAN_SWITCH_FEATURE } from '@voidfab/vulpine-voice-client/presentation';

import { RustVoiceGatewayClient, VIGIL_BROWSER_STT_OFFER } from '../src/services/gatewayClient';
import { cueDiagnosticData, reduceCueNotice, type CueNotice } from '../src/session/cueNotices';
import { clientSttParam } from '../src/session/sessionChoices';
import { connectVigilClient, flushMicrotasks, installVigilGatewayGlobals } from './vigilHelloHelper';

let restoreGlobals: (() => void) | null = null;

beforeEach(() => {
  restoreGlobals = installVigilGatewayGlobals();
});

afterEach(() => {
  restoreGlobals?.();
  restoreGlobals = null;
});

describe('RustVoiceGatewayClient imports directly in Bun and declares Vigil opt-in features', () => {
  test('declares every Vigil feature opt-in through the shared hello helper', async () => {
    const harness = await connectVigilClient();
    try {
      for (const feature of [
        MOTION_PLAN_SWITCH_FEATURE,
        DIRECT_VERBS_FEATURE,
        BRAIN_CONTEXT_FEATURE,
        CHIP_TAP_FEATURE,
        ANNOUNCE_CUE_FEATURE,
        LAUGHTER_FEATURE,
        CLIENT_SPEECH_SLOTS_FEATURE,
      ]) {
        expect(harness.client.helloWords().features).toContain(feature);
        expect(harness.features).toContain(feature);
      }
      expect(harness.client).toBeInstanceOf(RustVoiceGatewayClient);
    } finally {
      harness.dispose();
    }
  });
});

describe('RustVoiceGatewayClient hello opt-in for announce_cue and laughter', () => {
  test('declares ANNOUNCE_CUE_FEATURE and LAUGHTER_FEATURE in hello and routes cue events to cueNotices', async () => {
    const harness = await connectVigilClient({
      gatewayFeatures: [ANNOUNCE_CUE_FEATURE, LAUGHTER_FEATURE],
      acceptCapabilities: true,
    });

    try {
      expect(harness.features).toContain(ANNOUNCE_CUE_FEATURE);
      expect(harness.features).toContain(LAUGHTER_FEATURE);

      harness.socket.receive({
        type: 'announce_cue',
        id: 'ann-7',
        source: 'alarm',
        critical: true,
        here: true,
      });
      harness.socket.receive({
        type: 'laughter',
        after_reply: true,
        since_reply_ms: 420,
      });
      await flushMicrotasks();

      let notice: CueNotice | null = null;
      const seenDiagnostics: Array<ReturnType<typeof cueDiagnosticData>> = [];
      const coreDiagnostics: Array<ReturnType<typeof voiceEventDiagnosticData>> = [];
      for (const event of harness.events) {
        notice = reduceCueNotice(notice, event);
        if (event.type === ANNOUNCE_CUE_FEATURE || event.type === LAUGHTER_FEATURE) {
          expect(notice).not.toBeNull();
          seenDiagnostics.push(cueDiagnosticData(notice!));
          coreDiagnostics.push(voiceEventDiagnosticData(event));
        }
      }

      expect(seenDiagnostics).toEqual([
        { feature: 'announce_cue', id: 'ann-7', source: 'alarm', critical: true, here: true },
        { feature: 'laughter', afterReply: true, sinceReplyMs: 420 },
      ]);
      expect(coreDiagnostics).toEqual([
        { id: 'ann-7', source: 'alarm', critical: true, here: true },
        { afterReply: true, sinceReplyMs: 420 },
      ]);
    } finally {
      harness.dispose();
    }
  });
});

describe('RustVoiceGatewayClient client_speech_slots and browser STT speech_offer', () => {
  test('declares client_speech_slots by default without overriding gateway STT', async () => {
    const harness = await connectVigilClient({ gatewayFeatures: [CLIENT_SPEECH_SLOTS_FEATURE] });
    try {
      expect(harness.features).toContain(CLIENT_SPEECH_SLOTS_FEATURE);
      expect(harness.helloFrame?.capabilities?.speech_offer).toBeUndefined();
    } finally {
      harness.dispose();
    }
  });

  test('sends speech_offer and client_stt when clientStt is enabled, and omits offer for observer', async () => {
    const harness = await connectVigilClient({
      clientStt: true,
      gatewayFeatures: [CLIENT_SPEECH_SLOTS_FEATURE],
      acceptCapabilities: true,
      acceptedFeatures: [CLIENT_SPEECH_SLOTS_FEATURE],
    });
    try {
      expect(harness.features).toContain(CLIENT_SPEECH_SLOTS_FEATURE);
      expect(harness.helloFrame?.capabilities?.speech_offer).toEqual(serializeSpeechCapabilityOffer(VIGIL_BROWSER_STT_OFFER));
      expect(harness.client.hasAcceptedFeature(CLIENT_SPEECH_SLOTS_FEATURE)).toBe(true);
      expect(harness.client.sendClientStt('what time is it', { isFinal: true })).toBe(true);
      expect(harness.socket.sent.at(-1)).toEqual({
        type: 'client_stt',
        is_final: true,
        text: 'what time is it',
      });
    } finally {
      harness.dispose();
    }

    const observer = await connectVigilClient({
      observe: true,
      clientStt: true,
      gatewayFeatures: [CLIENT_SPEECH_SLOTS_FEATURE],
    });
    try {
      expect(observer.helloFrame?.capabilities?.audio).toBeNull();
      expect(observer.helloFrame?.capabilities?.speech_offer).toBeUndefined();
    } finally {
      observer.dispose();
    }

    expect(clientSttParam('?clientStt')).toBe(true);
    expect(clientSttParam('?clientStt=1')).toBe(true);
    expect(clientSttParam('?clientStt=0')).toBe(false);
    expect(clientSttParam('')).toBe(false);
  });
});
