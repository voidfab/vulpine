import { expect, test } from 'bun:test';
import {
  INITIAL_LINK_STATE,
  initialBrowserSttOffer,
  initialModelSelection,
  linkFailureLine,
  linkWord,
  reduceLinkState,
  type BrowserSttOffer,
  type LinkState,
  type ModelSelectionState,
  type VoiceDiagnosticEntry,
} from '@voidfab/vulpine-voice-client';
import {
  CLOSED_MOUTH,
  initialPanelPending,
  initialToolActivity,
  nextPanelPendingChange,
  PANEL_FAILED_SHOW_MS,
  PANEL_LOAD_TIMEOUT_MS,
  PANEL_SKELETON_DELAY_MS,
  readPanelPending,
  readToolActivity,
  reducePanelPending,
  reduceToolActivity,
  TOOL_ERROR_HOLD_MS,
  TOOL_SUCCESS_SHOW_MS,
  type MouthReading,
  type ToolActivityState,
} from '@voidfab/vulpine-voice-client/presentation';
import {
  boundedExpiryDelayMs,
  initialWireNotices,
  MAX_WIRE_NOTICE_TIMER_MS,
  reduceWireNotices,
  WIRE_NOTICE_HOLD_MS,
  type WireNotices,
} from '@voidfab/vulpine-voice-ui-state';
import * as cuePanelModel from './tla/cueNoticeAndPanelPending.tla';
import * as micTimerModel from './tla/micTimerDrainAndRebind.tla';
import * as sessionDeadlinesModel from './tla/sessionDeadlinesAndAvatar.tla';
import * as vigilExpiryModel from './tla/wireNoticeExpiry.tla';
import { AVATAR_ANSWER_MS, type AvatarSendStatus } from '../src/session/avatarSend';
import { classifyCueEvent, cueNoticeDecayMs, reduceCueNotice, type CueNotice } from '../src/session/cueNotices';
import { REPLY_NOTICE_KEY } from '../src/session/replyNotice';
import {
  createReplyNoticeCoordinator,
  createReplyNoticeLifecycleController,
  type ReplyNoticeCoordinator,
  type ServiceWorkerMessageSource,
} from '../src/session/replyNoticeRound2';
import { MicrophoneStartCoordinator } from '../src/microphoneStartCoordinator';
import { NO_VOICE_PROFILES, type VoiceProfiles } from '../src/session/sessionChoices';
import type { AvatarActionPayload, AvatarRequest } from '../src/portrait/avatarRequest';
import type {
  MicrophonePcmStreamer,
  RustVoiceGatewayClient,
  StreamingAudioPlayer,
  VigilCharacterInfo,
  VigilPhase,
} from '../src/services/gatewayClient';
import { MIC_BLOCKED, NOTHING_TO_SEND, REDIAL, noLinkLine } from '../src/session/actionGate';
import { safeMonoNowMs, safeWallNowMs } from '../src/safeClock';
import { createVigilMicController, sttFaultBlockLine } from '../src/session/vigilMicLifecycle';
import { createVigilSessionActions } from '../src/session/vigilSessionActions';
import { dispatchVigilBridgeEvent, type VigilDiagnosticData } from '../src/session/vigilSessionEvents';
import type { TranscriptLine } from '../src/session/useVigilSession';
import { testDouble, waitFor } from './dom/harness';
import {
  applyStateAction,
  createTestMicFault,
  createVigilActionsContext,
  createVigilBridgeEventContext,
  createVigilClientDouble,
  createVigilMicContext,
  makeChipEvent,
  makePresenceEvent,
  makeSessionEvent,
  makeStateEvent,
  mountLiveVigilSession,
} from './dom/sessionHarness';
import {
  AUTO_MIC_MOUNT_DELAY_MS,
  createAvatarSendController,
  createBoundedDeadlineController,
  createCueNoticeDecayController,
  createMicrophoneTimerController,
  createPanelPendingExpiryController,
  createPlaybackLevelSamplerController,
  createWireNoticeExpiryController,
  effectiveLinkClockMs,
  nextWireNoticeExpiryMs,
  PLAYBACK_LEVEL_SAMPLE_MS,
  reconcileLinkClockAnchor,
  vigilErrorText,
  vigilLinkMicLine,
  vigilRefusal,
  vigilPhaseFromPresence,
  vigilWireReading,
  moodFromChip,
  noticeAfterTap,
  noticeFromChip,
  reduceVigilNotice,
  type LinkClockAnchor,
  type MicrophoneTimerClock,
  type VigilNotice,
  type WireNoticeExpiryClock,
} from '../src/session/gatewaySignals';


const chip = (over: Partial<{ id: number; kind: 'radio' | 'mood' | 'alarm'; text_key: string; tone: 'armed' | 'ok' | 'lost' | 'info' | 'mood'; seq: number }> = {}) => {
  const { type: _, ...fields } = makeChipEvent({ id: 7, text_key: 'request_lost', tone: 'lost', seq: 10, ...over });
  return fields;
};

test('presence phases map one to one; anything else is ignored', () => {
  for (const phase of ['idle', 'listening', 'armed', 'thinking', 'speaking'] as const) {
    expect(vigilPhaseFromPresence(phase)).toBe(phase);
  }
  expect(vigilPhaseFromPresence('asleep')).toBeNull();
});

test("a radio chip becomes the frame's notice line in words, never its key", () => {
  expect(noticeFromChip(chip())).toEqual({ id: 7, kind: 'radio', tone: 'lost', text: 'Request lost. Say it again.' });
  expect(noticeFromChip(chip({ text_key: 'too_far' }))?.text).toBe('Too far away. Come closer.');
  expect(noticeFromChip(chip({ text_key: 'house_asleep' }))?.text).toBe('House asleep.');
  expect(noticeFromChip(chip({ kind: 'mood', text_key: 'mood:tender', tone: 'mood' }))).toBeNull();
  expect(moodFromChip(chip({ kind: 'mood', text_key: 'mood:tender', tone: 'mood' }))).toBe('tender');
  expect(moodFromChip(chip())).toBeNull();
});

test('chip_cleared takes down only the chip it names', () => {
  const lost: VigilNotice = noticeFromChip(chip())!;
  expect(reduceVigilNotice(lost, { type: 'chip_cleared', cleared: { id: 8, kind: 'radio', reason: 'expired', seq: 11, at_ms: 1 } })).toBe(lost);
  expect(reduceVigilNotice(lost, { type: 'chip_cleared', cleared: { id: 7, kind: 'radio', reason: 'expired', seq: 11, at_ms: 1 } })).toBeNull();
});

test('malformed chip_cleared payloads leave the current notice intact without throwing', () => {
  const lost: VigilNotice = noticeFromChip(chip())!;
  type MalformedClearedEvent = {
    type: 'chip_cleared';
    cleared?: unknown;
  };
  const malformedEvents: MalformedClearedEvent[] = [
    { type: 'chip_cleared' },
    { type: 'chip_cleared', cleared: null },
    { type: 'chip_cleared', cleared: undefined },
    { type: 'chip_cleared', cleared: 42 },
    { type: 'chip_cleared', cleared: 'bad' },
    { type: 'chip_cleared', cleared: [] },
    { type: 'chip_cleared', cleared: Object.assign(new Date(), { id: 7 }) },
    { type: 'chip_cleared', cleared: {} },
    { type: 'chip_cleared', cleared: { id: 'bad' } },
    { type: 'chip_cleared', cleared: { id: Number.NaN } },
    { type: 'chip_cleared', cleared: { id: Number.POSITIVE_INFINITY } },
  ];

  for (const event of malformedEvents) {
    expect(() => reduceVigilNotice(lost, event)).not.toThrow();
    expect(reduceVigilNotice(lost, event)).toBe(lost);
    expect(reduceVigilNotice(null, event)).toBeNull();
  }
});

test('moodFromChip returns null safely for malformed wire chip inputs', () => {
  const malformedChips: unknown[] = [
    null,
    undefined,
    42,
    'mood:tender',
    [],
    {},
    { text_key: 123 },
    { id: 1, kind: 'mood', text_key: 123 },
    { id: 'bad', kind: 'mood', text_key: 'mood:tender' },
    { id: Number.NaN, kind: 'mood', text_key: 'mood:tender' },
    { id: 1, kind: 99, text_key: 'mood:tender' },
    { id: 1, kind: 'mood', text_key: 'mood:   ' },
  ];

  for (const badChip of malformedChips) {
    expect(() => moodFromChip(badChip)).not.toThrow();
    expect(moodFromChip(badChip)).toBeNull();
  }
});

test('an alarm notice is not replaced by a radio chip until it clears', () => {
  const alarm = noticeFromChip(chip({ id: 3, kind: 'alarm', text_key: 'alarm_ringing', tone: 'armed' }))!;
  expect(alarm.text).toBe('Alarm. Say OK, snooze or cancel.');
  const next = reduceVigilNotice(alarm, { type: 'chip', chip: chip({ id: 9, text_key: 'roger', tone: 'ok' }) });
  expect(next).toBe(alarm);
});

test('the reconnect snapshot redraws the notice: a live alarm first, else the newest', () => {
  const snapshot = (chips: ReturnType<typeof chip>[]) => makeStateEvent({ chips });
  expect(reduceVigilNotice(null, snapshot([chip({ id: 1, seq: 1, text_key: 'roger', tone: 'ok' }), chip({ id: 2, seq: 5 })]))?.id).toBe(2);
  expect(reduceVigilNotice(null, snapshot([chip({ id: 1, seq: 9 }), chip({ id: 2, seq: 2, kind: 'alarm', text_key: 'alarm_ringing' })]))?.id).toBe(2);
  expect(reduceVigilNotice(noticeFromChip(chip()), snapshot([]))).toBeNull();
});

test('malformed state snapshots clear any prior notice instead of retaining stale notices', () => {
  const radioNotice = noticeFromChip(chip())!;
  const alarmNotice = noticeFromChip(chip({ id: 3, kind: 'alarm', text_key: 'alarm_ringing', tone: 'armed' }))!;
  type MalformedStateEvent = {
    type: 'state';
    state?: null | { chips?: null | string | number | { invalid?: true } };
  };
  const malformedStates: MalformedStateEvent[] = [
    { type: 'state' },
    { type: 'state', state: null },
    { type: 'state', state: {} },
    { type: 'state', state: { chips: null } },
    { type: 'state', state: { chips: 'not-an-array' } },
    { type: 'state', state: { chips: 42 } },
    { type: 'state', state: { chips: {} } },
  ];

  for (const event of malformedStates) {
    expect(reduceVigilNotice(radioNotice, event)).toBeNull();
    expect(reduceVigilNotice(alarmNotice, event)).toBeNull();
  }
});

test('malformed entries inside state.chips are ignored safely without throwing', () => {
  const radioNotice = noticeFromChip(chip())!;
  const alarmNotice = noticeFromChip(chip({ id: 3, kind: 'alarm', text_key: 'alarm_ringing', tone: 'armed' }))!;
  const malformedEntriesEvent: { type: 'state'; state: { chips: readonly unknown[] } } = {
    type: 'state',
    state: {
      chips: [null, 42, 'bad', {}, [], { id: 1, kind: 'radio', text_key: 123 }, { id: 'bad', kind: 'radio', text_key: 'roger' }],
    },
  };

  expect(() => reduceVigilNotice(radioNotice, malformedEntriesEvent)).not.toThrow();
  expect(reduceVigilNotice(radioNotice, malformedEntriesEvent)).toBeNull();
  expect(reduceVigilNotice(alarmNotice, malformedEntriesEvent)).toBeNull();

  const mixedEntriesEvent: { type: 'state'; state: { chips: readonly unknown[] } } = {
    type: 'state',
    state: {
      chips: [null, 42, 'bad', {}, chip({ id: 12, text_key: 'roger', tone: 'ok', seq: 4 })],
    },
  };

  expect(reduceVigilNotice(radioNotice, mixedEntriesEvent)).toEqual({
    id: 12,
    kind: 'radio',
    tone: 'ok',
    text: 'Roger.',
  });
});

test("a catalogued refusal shows its sentence without the code; a terse one keeps it", () => {
  expect(vigilErrorText("loadout_resolution_failed: The brain would not start, so I couldn't connect.")).toBe("The brain would not start, so I couldn't connect.");
  expect(vigilErrorText('tts_adapter_failed: disk full')).toBe('tts_adapter_failed: disk full');
});

test('the session asks for the snapshot on ready and reads presence, chips and state', async () => {
  const h = createTestVigilEventHarness();
  let stateRequests = 0;
  h.ctx.bridge.current = testDouble<RustVoiceGatewayClient>({
    ...h.ctx.client,
    requestState: () => { stateRequests += 1; },
  });

  await dispatchVigilBridgeEvent({ type: 'ready', character: 'vulpi-operator', characters: [], model: 'm1' }, h.ctx);
  expect(stateRequests).toBe(1);

  await dispatchVigilBridgeEvent(
    { type: 'presence', presence: makePresenceEvent({ phase: 'thinking', reason: 'brain_tool_started' }) },
    h.ctx,
  );
  expect(stateRequests).toBe(2);

  await dispatchVigilBridgeEvent(
    { type: 'chip', chip: chip({ id: 41, text_key: 'roger', tone: 'ok' }) },
    h.ctx,
  );
  expect(h.getState().notice?.text).toBe('Roger.');

  await dispatchVigilBridgeEvent(makeStateEvent({ seq: 2, at_ms: 2 }), h.ctx);
  expect(h.getState().notice).toBeNull();
});

test('a refusal before the session is confirmed stops the microphone', () => {
  expect(vigilRefusal("loadout_resolution_failed: The session's settings would not load, so I couldn't connect.", { sessionConfirmed: false, workspaceOverride: '/abs/catalog/agents/operator' }))
    .toEqual({ stopMicrophone: true, text: "The session's settings would not load, so I couldn't connect." });
  expect(vigilRefusal('session_required: start_session before binary audio', { sessionConfirmed: true, workspaceOverride: '/abs' }).stopMicrophone).toBe(true);
  expect(vigilRefusal('tts_adapter_failed: disk full', { sessionConfirmed: true, workspaceOverride: '' }))
    .toEqual({ stopMicrophone: false, text: 'tts_adapter_failed: disk full' });
});

test('a workspace refusal with no workspace configured names the setting to fix', () => {
  const refusal = vigilRefusal("loadout_resolution_failed: The session's settings would not load, so I couldn't connect.", { sessionConfirmed: false, workspaceOverride: '  ' });
  expect(refusal.text).toContain("The session's settings would not load");
  expect(refusal.text).toContain('VITE_VULPINE_GATEWAY_WORKSPACE');
  expect(refusal.text).toContain('absolute path');
});

test('the session stops the mic on a refused bind and restarts it only once a session is confirmed', async () => {
  const h = createTestVigilEventHarness();
  let startCount = 0;
  const micCtrl = createVigilMicController(
    createVigilMicContext({
      deps: {
        bridge: h.ctx.bridge,
        player: h.ctx.player,
        phaseRef: h.ctx.phaseRef,
        wireNoticesRef: h.ctx.wireNoticesRef,
        connectedRef: h.ctx.connectedRef,
        now: h.ctx.now,
        setTranscript: h.ctx.setTranscript,
      },
      autoMicEnabledRef: h.ctx.autoMicEnabledRef,
      listeningActive: h.ctx.listeningActive,
      gatewayMic: h.ctx.gatewayMic,
      microphoneResumeNotBefore: h.ctx.microphoneResumeNotBefore,
      autoResumeListeningAfterSwitch: h.ctx.autoResumeListeningAfterSwitch,
      microphoneHeldByRefusal: h.ctx.microphoneHeldByRefusal,
      microphoneStarts: h.ctx.microphoneStarts,
      captureGeneration: h.ctx.captureGeneration,
      micFaultRef: h.ctx.micFaultRef,
      setSttStatus: h.ctx.setSttStatus,
      setPttActive: h.ctx.setPttActive,
      setListening: h.ctx.setListening,
      startCapture: async () => {
        startCount += 1;
        return true;
      },
    }),
  );
  h.ctx.holdMicrophone = micCtrl.holdMicrophone;
  h.ctx.sessionConfirmed.current = false;

  await dispatchVigilBridgeEvent(
    { type: 'error', message: "loadout_resolution_failed: The session's settings would not load, so I couldn't connect." },
    h.ctx,
  );
  expect(h.ctx.microphoneHeldByRefusal.current).toBe(true);
  await micCtrl.startListening(false);
  micCtrl.autoStartListening('retry_while_held');
  expect(startCount).toBe(0);

  await dispatchVigilBridgeEvent(
    makeSessionEvent({ sessionId: 'sess-confirmed-1', sessionName: 'Main', model: 'm1' }),
    h.ctx,
  );
  expect(h.ctx.microphoneHeldByRefusal.current).toBe(false);
  expect(h.autoStarts.at(-1)).toBe('session_confirmed');
});

test('reduceVigilNotice returns current safely for null, primitive, array, and non-plain root events', () => {
  const lost: VigilNotice = noticeFromChip(chip())!;
  const alarm: VigilNotice = noticeFromChip(chip({ id: 3, kind: 'alarm', text_key: 'alarm_ringing', tone: 'armed' }))!;
  const malformedRoots: unknown[] = [
    null,
    undefined,
    0,
    42,
    'state',
    'chip',
    true,
    false,
    [],
    [{ type: 'state' }],
    Object.assign([], { type: 'state' }),
    Object.assign(new Date(), { type: 'state' }),
    { type: 'chip' },
    { type: 'chip', chip: null },
  ];

  for (const event of malformedRoots) {
    expect(() => reduceVigilNotice(lost, event)).not.toThrow();
    expect(reduceVigilNotice(lost, event)).toBe(lost);
    expect(reduceVigilNotice(alarm, event)).toBe(alarm);
    expect(reduceVigilNotice(null, event)).toBeNull();
  }
});

test('vigilErrorText and vigilRefusal handle non-string message and workspaceOverride inputs safely', () => {
  const badValues: unknown[] = [null, undefined, 42, true, {}, [], Object.create(null)];

  for (const bad of badValues) {
    expect(() => vigilErrorText(bad)).not.toThrow();
    expect(vigilErrorText(bad)).toBe('');

    expect(() => vigilRefusal(bad, { sessionConfirmed: false, workspaceOverride: '' })).not.toThrow();
    expect(vigilRefusal(bad, { sessionConfirmed: false, workspaceOverride: '' })).toEqual({
      stopMicrophone: true,
      text: '',
    });
    expect(vigilRefusal(bad, { sessionConfirmed: true, workspaceOverride: '' })).toEqual({
      stopMicrophone: false,
      text: '',
    });

    expect(() =>
      vigilRefusal('loadout_resolution_failed: Failed.', { sessionConfirmed: false, workspaceOverride: bad }),
    ).not.toThrow();
    const withBadWorkspace = vigilRefusal('loadout_resolution_failed: Failed.', {
      sessionConfirmed: false,
      workspaceOverride: bad,
    });
    expect(withBadWorkspace.stopMicrophone).toBe(true);
    expect(withBadWorkspace.text).toContain('VITE_VULPINE_GATEWAY_WORKSPACE');
  }
});

test('noticeFromChip and vigilPhaseFromPresence accept unknown wire inputs and fail closed safely', () => {
  const badPhases: unknown[] = [null, undefined, 0, 42, true, false, '', 'IDLE', 'asleep', [], {}, Object.create(null)];
  for (const bad of badPhases) {
    expect(() => vigilPhaseFromPresence(bad)).not.toThrow();
    expect(vigilPhaseFromPresence(bad)).toBeNull();
  }

  const badChips: unknown[] = [
    null,
    undefined,
    0,
    42,
    true,
    'roger',
    [],
    {},
    Object.assign(new Date(), { id: 1, kind: 'radio', text_key: 'roger', tone: 'ok', seq: 1 }),
    { id: '1', kind: 'radio', text_key: 'roger', tone: 'ok', seq: 1 },
    { id: Number.NaN, kind: 'radio', text_key: 'roger', tone: 'ok', seq: 1 },
    { id: Number.POSITIVE_INFINITY, kind: 'radio', text_key: 'roger', tone: 'ok', seq: 1 },
    { id: 1, kind: 99, text_key: 'roger', tone: 'ok', seq: 1 },
    { id: 1, kind: 'radio', text_key: 123, tone: 'ok', seq: 1 },
    { id: 1, kind: 'mood', text_key: 'mood:calm', tone: 'mood', seq: 1 },
  ];
  for (const bad of badChips) {
    expect(() => noticeFromChip(bad)).not.toThrow();
    expect(noticeFromChip(bad)).toBeNull();
  }

  const nullProtoChip: unknown = Object.assign(Object.create(null), {
    id: 4,
    kind: 'radio',
    text_key: 'roger',
    tone: 999,
    action: 123,
    seq: 'bad',
  });
  expect(noticeFromChip(nullProtoChip)).toEqual({
    id: 4,
    kind: 'radio',
    tone: 'info',
    text: 'Roger.',
  });
});

test('vigilRefusal fails closed on non-object, primitive, null, and poisoned context values', () => {
  const throwingContext = {
    get sessionConfirmed(): boolean {
      throw new Error('poisoned sessionConfirmed');
    },
    get workspaceOverride(): string {
      throw new Error('poisoned workspaceOverride');
    },
  };
  const badContexts: unknown[] = [
    null,
    undefined,
    0,
    42,
    true,
    false,
    'confirmed',
    [],
    new Date(),
    { sessionConfirmed: 'true', workspaceOverride: '/abs' },
    { sessionConfirmed: 1, workspaceOverride: '/abs' },
    throwingContext,
  ];

  for (const badContext of badContexts) {
    expect(() => vigilRefusal('tts_adapter_failed: disk full', badContext)).not.toThrow();
    expect(vigilRefusal('tts_adapter_failed: disk full', badContext)).toEqual({
      stopMicrophone: true,
      text: 'tts_adapter_failed: disk full',
    });

    const loadout = vigilRefusal('loadout_resolution_failed: Failed.', badContext);
    expect(loadout.stopMicrophone).toBe(true);
    if (
      badContext !== throwingContext &&
      badContext !== null &&
      typeof badContext === 'object' &&
      Reflect.get(badContext, 'workspaceOverride') === '/abs'
    ) {
      expect(loadout.text).toBe('Failed.');
    } else {
      expect(loadout.text).toContain('VITE_VULPINE_GATEWAY_WORKSPACE');
    }
  }
});

test('noticeAfterTap fails closed on non-finite, non-integer, and poisoned tappedId inputs', () => {
  const actionable: VigilNotice = {
    id: 7,
    kind: 'radio',
    tone: 'info',
    text: 'Got it. Run what you said?',
    action: 'run_as_turn',
  };
  const zeroActionable: VigilNotice = { ...actionable, id: 0 };
  const floatIdNotice: VigilNotice = { ...actionable, id: 7.5 };
  const infIdNotice: VigilNotice = { ...actionable, id: Number.POSITIVE_INFINITY };

  const poisonedIds: unknown[] = [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    7.5,
    Number.MAX_SAFE_INTEGER + 1,
    '7',
    null,
    undefined,
    true,
    [7],
    { valueOf: () => 7 },
  ];

  for (const badId of poisonedIds) {
    expect(() => noticeAfterTap(actionable, badId)).not.toThrow();
    expect(noticeAfterTap(actionable, badId)).toBe(actionable);
  }
  expect(noticeAfterTap(zeroActionable, -0)).toBe(zeroActionable);
  expect(noticeAfterTap(floatIdNotice, 7.5)).toBe(floatIdNotice);
  expect(noticeAfterTap(infIdNotice, Number.POSITIVE_INFINITY)).toBe(infIdNotice);
  expect(noticeAfterTap(actionable, 7)).toEqual({
    id: 7,
    kind: 'radio',
    tone: 'info',
    text: 'Got it. Run what you said?',
  });
});

test('isWireChip and chip_cleared require safe integer ids matching noticeAfterTap', () => {
  const unsafeIds: number[] = [
    7.5,
    -0,
    Number.MAX_SAFE_INTEGER + 1,
    Number.MIN_SAFE_INTEGER - 1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ];
  const existing = noticeFromChip(chip({ id: 7 }))!;
  const zeroNotice = noticeFromChip(chip({ id: 0 }))!;

  for (const badId of unsafeIds) {
    expect(noticeFromChip(chip({ id: badId, text_key: 'missed_address_offer' }))).toBeNull();
    expect(moodFromChip(chip({ id: badId, kind: 'mood', text_key: 'mood:calm', tone: 'mood' }))).toBeNull();
    expect(reduceVigilNotice(existing, { type: 'chip', chip: chip({ id: badId }) })).toBe(existing);
    expect(
      reduceVigilNotice(existing, { type: 'state', state: { chips: [chip({ id: badId })] } }),
    ).toBeNull();
    expect(reduceVigilNotice(existing, { type: 'chip_cleared', cleared: { id: badId } })).toBe(existing);
    expect(reduceVigilNotice(zeroNotice, { type: 'chip_cleared', cleared: { id: badId } })).toBe(zeroNotice);
  }
  expect(reduceVigilNotice(zeroNotice, { type: 'chip_cleared', cleared: { id: 0 } })).toBeNull();
});

test('vigilLinkMicLine maps known reasons and fails closed on unknown or malformed inputs', () => {
  expect(vigilLinkMicLine('unreachable')).toBe('Mic stopped: no gateway answered');
  expect(vigilLinkMicLine('no_hello')).toBe('Mic stopped: the gateway never said hello');

  const malformedReasons: unknown[] = [
    null,
    undefined,
    '',
    'timeout',
    'UNREACHABLE',
    42,
    true,
    [],
    {},
    Object.create(null),
  ];
  for (const bad of malformedReasons) {
    expect(() => vigilLinkMicLine(bad)).not.toThrow();
    const line = vigilLinkMicLine(bad);
    expect(line).toBe('Mic stopped: gateway link lost');
    expect(line).not.toMatch(/refused/i);
  }
});

test('gatewaySignals, cueNotices, and replyNoticeRound2 isolate hostile getters, Proxy traps, and throwing listeners', async () => {
  const existing = noticeFromChip(chip({ id: 7 }))!;
  const poisonedProxy = new Proxy({}, {
    getPrototypeOf() {
      throw new Error('poisoned prototype');
    },
  });
  const throwingChip = {
    get id() { throw new Error('poisoned id'); },
    get kind() { throw new Error('poisoned kind'); },
    get text_key() { throw new Error('poisoned text_key'); },
    get tone() { throw new Error('poisoned tone'); },
  };
  let textKeyReads = 0;
  const flippingChip = {
    id: 9,
    kind: 'radio',
    get text_key() {
      textKeyReads += 1;
      if (textKeyReads > 1) throw new Error('TOCTOU text_key');
      return 'roger';
    },
    tone: 'ok',
    seq: 1,
  };
  const throwingStateChips: unknown[] = [chip({ id: 12, text_key: 'roger', tone: 'ok', seq: 3 })];
  Object.defineProperty(throwingStateChips, '1', {
    enumerable: true,
    get() {
      throw new Error('poisoned chip element');
    },
  });
  throwingStateChips.length = 2;

  const poisonedNotice = {
    id: 7,
    kind: 'radio' as const,
    tone: 'info' as const,
    text: 'ok',
    action: 'run_as_turn' as const,
    get extra() {
      throw new Error('poisoned notice spread');
    },
  };

  expect(noticeFromChip(poisonedProxy)).toBeNull();
  expect(noticeFromChip(throwingChip)).toBeNull();
  expect(moodFromChip(throwingChip)).toBeNull();
  expect(noticeFromChip(flippingChip)).toEqual({ id: 9, kind: 'radio', tone: 'ok', text: 'Roger.' });
  expect(textKeyReads).toBe(1);
  expect(noticeAfterTap(poisonedNotice, 7)).toBe(poisonedNotice);

  expect(reduceVigilNotice(existing, poisonedProxy)).toBe(existing);
  expect(reduceVigilNotice(existing, { get type() { throw new Error('poisoned type'); } })).toBe(existing);
  expect(reduceVigilNotice(existing, { type: 'chip', get chip() { throw new Error('poisoned chip'); } })).toBe(existing);
  expect(reduceVigilNotice(existing, { type: 'chip_cleared', cleared: { get id() { throw new Error('poisoned cleared id'); } } })).toBe(existing);
  expect(reduceVigilNotice(existing, { type: 'state', state: { chips: throwingStateChips } })).toEqual({
    id: 12,
    kind: 'radio',
    tone: 'ok',
    text: 'Roger.',
  });

  const throwingCueEvent = {
    get type() {
      throw new Error('poisoned cue type');
    },
  };
  expect(classifyCueEvent(throwingCueEvent)).toBeNull();
  expect(reduceCueNotice(null, throwingCueEvent)).toBeNull();

  let emitCalls = 0;
  const coordinator = createReplyNoticeCoordinator({
    storage: null,
    environment: {
      isSecureContext: true,
      protocol: 'https:',
      hostname: 'vigil.example.test',
      userAgent: 'Mozilla/5.0 Chrome/131.0.0.0',
      hasServiceWorker: true,
      hasPushManager: true,
      hasNotification: true,
      notificationPermission: 'granted',
    },
    onStateChange: () => {
      emitCalls += 1;
      throw new Error('subscriber crash');
    },
  });
  const snap = await coordinator.setEnabled(true);
  expect(snap.on).toBe(true);
  expect(emitCalls).toBeGreaterThan(0);
});

test('chipSentence sanitizes unknown text_key ANSI, bidi, zero-width, and control characters while preserving emoji ZWJ', () => {
  const emojiZwj = '\u{1F469}\u200d\u{1F4BB} \u{1F3F3}\ufe0f\u200d\u{1F308}';
  const dirtyKey = `\ufeff\x1b[31m\x1b]8;;https://evil.invalid\x07\u202ehouse_asleep_${emojiZwj}\u200b\u061c\x07\x1b[0m`;
  const cleaned = noticeFromChip(chip({ id: 21, text_key: dirtyKey }));
  expect(cleaned?.text).toBe(`House asleep ${emojiZwj}.`);

  const leadingEmoji = noticeFromChip(chip({ id: 22, text_key: `\x1b[32m${emojiZwj}_online\x1b[0m` }));
  expect(leadingEmoji?.text).toBe(`${emojiZwj} online.`);

  const junkOnly = noticeFromChip(chip({ id: 23, text_key: '\ufeff\x1b[31m\u202e\u200b\x00___\u200d' }));
  expect(junkOnly?.text).toBe('');
});

test('moodFromChip, vigilErrorText, and vigilRefusal enforce single-line cleanDisplayText while preserving emoji ZWJ', () => {
  const emojiZwj = '\u{1F469}\u200d\u{1F4BB} \u{1F3F3}\ufe0f\u200d\u{1F308}';

  expect(
    moodFromChip(
      chip({
        id: 30,
        kind: 'mood',
        text_key: `\ufeff\x1b[31m\x1b]8;;https://evil.invalid\x07mood:\u202ecalm\r\n\t${emojiZwj}\u200b\u061c\x07\x1b[0m`,
        tone: 'mood',
      }),
    ),
  ).toBe(`calm ${emojiZwj}`);
  expect(
    moodFromChip(chip({ id: 31, kind: 'mood', text_key: 'mood:\ufeff\x1b[31m\u202e\u200b\r\n\x00\u200d', tone: 'mood' })),
  ).toBeNull();

  expect(
    vigilErrorText(
      `\ufeff\x1b[31mloadout_resolution_failed: The brain\r\nfailed \u202e${emojiZwj}\u200b\x07.\x1b[0m`,
    ),
  ).toBe(`The brain failed ${emojiZwj}.`);
  expect(
    vigilErrorText(`\x1b[33mtts_adapter_failed: disk\nfull\t${emojiZwj}\u200b\x1b[0m`),
  ).toBe(`tts_adapter_failed: disk full ${emojiZwj}`);
  expect(vigilErrorText('\ufeff\x1b[31m\u202e\u200b\r\n\x00\u200d')).toBe('');

  const dirtyRefusal = vigilRefusal(
    `\x1b[31msession_required: start_session\r\nbefore binary audio ${emojiZwj}\x1b[0m`,
    { sessionConfirmed: true, workspaceOverride: '/abs' },
  );
  expect(dirtyRefusal).toEqual({
    stopMicrophone: true,
    text: `session_required: start_session before binary audio ${emojiZwj}`,
  });
});

test('nextWireNoticeExpiryMs tracks earliest Vigil door, finished read, and ended-read expiry and useVigilSession wires bounded cleanup', async () => {
  const baseMs = 50_000;
  expect(nextWireNoticeExpiryMs(initialWireNotices, initialToolActivity, baseMs)).toBeNull();
  expect(nextWireNoticeExpiryMs(initialWireNotices, initialToolActivity, Number.NaN)).toBeNull();

  let wire = reduceWireNotices(
    initialWireNotices,
    { type: 'tool_receipt', requestId: 'r1', tool: 'herdr.run', ok: false, ms: 5, code: 'busy' },
    baseMs,
  );
  const tool = reduceToolActivity(
    initialToolActivity,
    { type: 'tool_receipt', requestId: 'r1', tool: 'herdr.run', ok: false, ms: 5, code: 'busy' },
    baseMs,
  );
  wire = reduceWireNotices(
    wire,
    { type: 'error', code: 'read_fetch_failed', message: 'read_fetch_failed: unreachable' },
    baseMs + 1200,
  );

  expect(vigilWireReading(wire, tool, baseMs + 1200).door?.word).toBe('busy');
  expect(vigilWireReading(wire, tool, baseMs + 1200).read).toBe('Read failed: the page did not load.');
  expect(nextWireNoticeExpiryMs(wire, tool, baseMs + 1200)).toBe(baseMs + WIRE_NOTICE_HOLD_MS);

  expect(vigilWireReading(wire, tool, baseMs + WIRE_NOTICE_HOLD_MS).door).toBeNull();
  expect(vigilWireReading(wire, tool, baseMs + WIRE_NOTICE_HOLD_MS).read).toBe('Read failed: the page did not load.');
  expect(nextWireNoticeExpiryMs(wire, tool, baseMs + WIRE_NOTICE_HOLD_MS)).toBe(baseMs + 1200 + WIRE_NOTICE_HOLD_MS);

  expect(vigilWireReading(wire, tool, baseMs + 1200 + WIRE_NOTICE_HOLD_MS).read).toBeNull();
  expect(nextWireNoticeExpiryMs(wire, tool, baseMs + 1200 + WIRE_NOTICE_HOLD_MS)).toBeNull();

  let reading = reduceWireNotices(
    initialWireNotices,
    { type: 'reading_progress', active: true, entryId: 'e1', state: 'reading', position: 'Part 1 of 3.', wordsRemaining: 80 },
    baseMs,
  );
  expect(nextWireNoticeExpiryMs(reading, initialToolActivity, baseMs)).toBeNull();
  reading = reduceWireNotices(
    reading,
    { type: 'reading_progress', active: true, entryId: 'e1', state: 'finished', position: 'Done reading.', wordsRemaining: 0 },
    baseMs + 500,
  );
  expect(nextWireNoticeExpiryMs(reading, initialToolActivity, baseMs + 500)).toBe(baseMs + 500 + WIRE_NOTICE_HOLD_MS);
  expect(nextWireNoticeExpiryMs(reading, initialToolActivity, baseMs + 500 + WIRE_NOTICE_HOLD_MS)).toBeNull();

  const disconnected = reduceWireNotices(wire, { type: 'disconnected' }, baseMs + 1500);
  expect(nextWireNoticeExpiryMs(disconnected, initialToolActivity, baseMs + 1500)).toBeNull();

  expect(nextWireNoticeExpiryMs(initialWireNotices, tool, baseMs)).toBe(tool.errorUntil);
  expect(nextWireNoticeExpiryMs(initialWireNotices, null, baseMs)).toBeNull();

  const runningTool = reduceToolActivity(
    initialToolActivity,
    { type: 'presence', presence: makePresenceEvent({ reason: 'brain_tool_started', brain_tool: 'pi_home_act' }) },
    baseMs,
  );
  expect(readToolActivity(runningTool, baseMs).tone).toBe('running');
  expect(nextWireNoticeExpiryMs(initialWireNotices, runningTool, baseMs)).toBeNull();

  const brainSuccess = reduceToolActivity(
    runningTool,
    { type: 'presence', presence: makePresenceEvent({ reason: 'brain_tool_ended', brain_tool_outcome: 'ok' }) },
    baseMs + 100,
  );
  expect(brainSuccess.until).toBe(baseMs + 100 + TOOL_SUCCESS_SHOW_MS);
  expect(readToolActivity(brainSuccess, baseMs + 100).tone).toBe('success');
  expect(nextWireNoticeExpiryMs(initialWireNotices, brainSuccess, baseMs + 100)).toBe(brainSuccess.until);
  expect(readToolActivity(brainSuccess, brainSuccess.until).tone).toBeNull();
  expect(nextWireNoticeExpiryMs(initialWireNotices, brainSuccess, brainSuccess.until)).toBeNull();
  expect(nextWireNoticeExpiryMs(wire, brainSuccess, baseMs + 100)).toBe(brainSuccess.until);
  expect(nextWireNoticeExpiryMs(wire, brainSuccess, brainSuccess.until)).toBe(baseMs + 1200 + WIRE_NOTICE_HOLD_MS);

  const okWire = reduceWireNotices(
    initialWireNotices,
    { type: 'tool_receipt', requestId: 'r2', tool: 'herdr.run', ok: true, ms: 4 },
    baseMs,
  );
  const okTool = reduceToolActivity(
    initialToolActivity,
    { type: 'tool_receipt', requestId: 'r2', tool: 'herdr.run', ok: true, ms: 4 },
    baseMs,
  );
  expect(nextWireNoticeExpiryMs(okWire, okTool, baseMs)).toBe(baseMs + TOOL_SUCCESS_SHOW_MS);
  expect(nextWireNoticeExpiryMs(okWire, okTool, baseMs + TOOL_SUCCESS_SHOW_MS)).toBeNull();

  const codelessError = reduceToolActivity(
    runningTool,
    { type: 'presence', presence: makePresenceEvent({ reason: 'brain_tool_ended', brain_tool_outcome: 'error' }) },
    baseMs + 200,
  );
  expect(codelessError.code).toBeUndefined();
  expect(codelessError.errorUntil).toBe(baseMs + 200 + TOOL_ERROR_HOLD_MS);
  expect(vigilWireReading(initialWireNotices, codelessError, baseMs + 200).door).toBeNull();
  expect(readToolActivity(codelessError, baseMs + 200).tone).toBe('error');
  expect(nextWireNoticeExpiryMs(initialWireNotices, codelessError, baseMs + 200)).toBe(codelessError.errorUntil);
  expect(readToolActivity(codelessError, codelessError.errorUntil).tone).toBeNull();
  expect(nextWireNoticeExpiryMs(initialWireNotices, codelessError, codelessError.errorUntil)).toBeNull();

  expect(nextWireNoticeExpiryMs(initialWireNotices, { activity: null, outcome: 'success', until: baseMs + 1500, errorUntil: 0 }, baseMs)).toBeNull();
  expect(nextWireNoticeExpiryMs(initialWireNotices, reduceToolActivity(codelessError, { type: 'disconnected' }, baseMs + 300), baseMs + 300)).toBeNull();

  const live = await mountLiveVigilSession();
  try {
    const socket = live.gateway.latest()!;
    socket.receive({
      type: 'tool_receipt',
      request_id: 'r-live-door-1',
      tool: 'herdr.run',
      ok: false,
      ms: 5,
      code: 'busy',
    });
    await waitFor(
      () => live.session().wire.door?.word === 'busy' && live.session().toolActivity.tone === 'error',
      1500,
      'live session door & toolActivity error',
    );
    socket.drop();
    await waitFor(
      () => !live.session().connected && live.session().wire.door === null && live.session().toolActivity.tone === null,
      1500,
      'live session clears door & toolActivity on disconnect',
    );
  } finally {
    await live.cleanup();
  }
});

test('createWireNoticeExpiryController reuses single timer, chunks >60s waits, cleans up on disconnect/unmount, and clears wire + codeless tool holds while idle', () => {
  type Entry = { id: number; at: number; delayMs: number; fn: () => void; cancelled: boolean };
  let nowMs = 50_000;
  let nextId = 1;
  const entries: Entry[] = [];
  const scheduledDelays: number[] = [];
  const clock: WireNoticeExpiryClock = {
    now: () => nowMs,
    schedule: (fn, ms) => {
      scheduledDelays.push(ms);
      const entry: Entry = { id: nextId++, at: nowMs + ms, delayMs: ms, fn, cancelled: false };
      entries.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
  };
  const pendingCount = () => entries.filter((e) => !e.cancelled).length;
  const advance = (ms: number) => {
    const target = nowMs + ms;
    while (true) {
      const next = entries
        .filter((e) => !e.cancelled && e.at <= target)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!next) break;
      next.cancelled = true;
      nowMs = next.at;
      next.fn();
    }
    nowMs = target;
  };

  let connected = true;
  let wire = initialWireNotices;
  let tool = initialToolActivity;
  let expires = 0;
  const controller = createWireNoticeExpiryController(() => {
    expires += 1;
    controller.sync(connected, wire, tool);
  }, clock);

  wire = reduceWireNotices(wire, { type: 'tool_receipt', requestId: 'r1', tool: 'herdr.run', ok: false, ms: 5, code: 'busy' }, nowMs);
  tool = reduceToolActivity(tool, { type: 'tool_receipt', requestId: 'r1', tool: 'herdr.run', ok: false, ms: 5, code: 'busy' }, nowMs);
  controller.sync(connected, wire, tool);
  expect(pendingCount()).toBe(1);
  expect(scheduledDelays).toEqual([WIRE_NOTICE_HOLD_MS]);

  advance(1200);
  wire = reduceWireNotices(wire, { type: 'error', code: 'read_fetch_failed', message: 'read_fetch_failed: unreachable' }, nowMs);
  controller.sync(connected, wire, tool);
  wire = reduceWireNotices(wire, { type: 'stt_loading', sttLoading: { session_id: 's1' } }, nowMs);
  controller.sync(connected, wire, tool);
  expect(pendingCount()).toBe(1);
  expect(scheduledDelays).toEqual([WIRE_NOTICE_HOLD_MS]);

  advance(WIRE_NOTICE_HOLD_MS - 1200);
  expect(expires).toBe(1);
  expect(vigilWireReading(wire, tool, nowMs).door).toBeNull();
  expect(vigilWireReading(wire, tool, nowMs).read).toBe('Read failed: the page did not load.');
  expect(pendingCount()).toBe(1);
  expect(scheduledDelays).toEqual([WIRE_NOTICE_HOLD_MS, 1200]);

  advance(1200);
  expect(expires).toBe(2);
  expect(vigilWireReading(wire, tool, nowMs).read).toBeNull();
  expect(pendingCount()).toBe(0);

  tool = reduceToolActivity(
    initialToolActivity,
    { type: 'presence', presence: makePresenceEvent({ reason: 'brain_tool_started', brain_tool: 'pi_home_act' }) },
    nowMs,
  );
  tool = reduceToolActivity(
    tool,
    { type: 'presence', presence: makePresenceEvent({ reason: 'brain_tool_ended', brain_tool_outcome: 'error' }) },
    nowMs,
  );
  controller.sync(connected, initialWireNotices, tool);
  expect(readToolActivity(tool, nowMs).tone).toBe('error');
  expect(vigilWireReading(initialWireNotices, tool, nowMs).door).toBeNull();
  expect(pendingCount()).toBe(1);
  advance(TOOL_ERROR_HOLD_MS - 1);
  expect(readToolActivity(tool, nowMs).tone).toBe('error');
  advance(1);
  expect(readToolActivity(tool, nowMs).tone).toBeNull();
  expect(pendingCount()).toBe(0);

  wire = reduceWireNotices(
    initialWireNotices,
    { type: 'reading_progress', active: true, state: 'finished', position: 'Done.', wordsRemaining: 0 },
    nowMs,
  );
  controller.sync(connected, wire, initialToolActivity);
  expect(pendingCount()).toBe(1);
  tool = reduceToolActivity(
    reduceToolActivity(
      initialToolActivity,
      { type: 'presence', presence: makePresenceEvent({ reason: 'brain_tool_started', brain_tool: 'pi_home_act' }) },
      nowMs,
    ),
    { type: 'presence', presence: makePresenceEvent({ reason: 'brain_tool_ended', brain_tool_outcome: 'ok' }) },
    nowMs,
  );
  controller.sync(connected, wire, tool);
  expect(pendingCount()).toBe(1);
  advance(TOOL_SUCCESS_SHOW_MS);
  expect(readToolActivity(tool, nowMs).tone).toBeNull();
  expect(vigilWireReading(wire, tool, nowMs).position?.line).toBe('Done.');
  expect(pendingCount()).toBe(1);
  advance(WIRE_NOTICE_HOLD_MS - TOOL_SUCCESS_SHOW_MS);
  expect(vigilWireReading(wire, tool, nowMs).position).toBeNull();
  expect(pendingCount()).toBe(0);

  scheduledDelays.length = 0;
  wire = reduceWireNotices(
    initialWireNotices,
    { type: 'error', code: 'read_fetch_cancelled', message: 'read_fetch_cancelled: stopped' },
    nowMs + 130_000,
  );
  controller.sync(connected, wire, initialToolActivity);
  expect(scheduledDelays).toEqual([MAX_WIRE_NOTICE_TIMER_MS]);
  advance(30_000);
  controller.sync(connected, wire, initialToolActivity);
  expect(scheduledDelays).toEqual([MAX_WIRE_NOTICE_TIMER_MS]);
  advance(30_000);
  expect(scheduledDelays).toEqual([MAX_WIRE_NOTICE_TIMER_MS, MAX_WIRE_NOTICE_TIMER_MS]);
  advance(60_000);
  expect(scheduledDelays).toEqual([MAX_WIRE_NOTICE_TIMER_MS, MAX_WIRE_NOTICE_TIMER_MS, 15_000]);
  expect(vigilWireReading(wire, initialToolActivity, nowMs).read).toBe('Read cancelled.');
  advance(15_000);
  expect(vigilWireReading(wire, initialToolActivity, nowMs).read).toBeNull();
  expect(pendingCount()).toBe(0);

  wire = reduceWireNotices(
    initialWireNotices,
    { type: 'error', code: 'read_fetch_failed', message: 'read_fetch_failed: gone' },
    nowMs,
  );
  controller.sync(true, wire, initialToolActivity);
  expect(pendingCount()).toBe(1);
  connected = false;
  controller.sync(false, wire, initialToolActivity);
  expect(pendingCount()).toBe(0);

  connected = true;
  controller.sync(true, wire, initialToolActivity);
  expect(pendingCount()).toBe(1);
  const expiresBeforeDispose = expires;
  controller.dispose();
  expect(pendingCount()).toBe(0);
  controller.sync(true, wire, initialToolActivity);
  expect(pendingCount()).toBe(0);
  advance(WIRE_NOTICE_HOLD_MS * 2);
  expect(expires).toBe(expiresBeforeDispose);
});

function assertVigilTlaInvariants(): void {
  expect(vigilExpiryModel.wneInvExpiryMatchesVisibleLapse()).toBe(true);
  expect(vigilExpiryModel.wneInvNoSpuriousWireDoorExpiry()).toBe(true);
  expect(vigilExpiryModel.wneInvTimerMatchesConnectedExpiry()).toBe(true);
  expect(vigilExpiryModel.wneInvDisposedNeverArmed()).toBe(true);
  expect(vigilExpiryModel.wneInvReadAndPositionExclusive()).toBe(true);
  expect(vigilExpiryModel.wneInvCleanAfterDisconnect()).toBe(true);
}

function vigilVisibleKey(wire: WireNotices, tool: ToolActivityState, t: number): string {
  return JSON.stringify([vigilWireReading(wire, tool, t), readToolActivity(tool, t)]);
}

function vigilCandidateExpiries(wire: WireNotices, tool: ToolActivityState): number[] {
  const candidates = [
    wire.door?.atMs !== undefined ? wire.door.atMs + WIRE_NOTICE_HOLD_MS : undefined,
    wire.readEnded?.atMs !== undefined ? wire.readEnded.atMs + WIRE_NOTICE_HOLD_MS : undefined,
    wire.reading?.state === 'finished' ? wire.reading.atMs + WIRE_NOTICE_HOLD_MS : undefined,
    tool.until !== 0 ? tool.until : undefined,
    tool.errorUntil,
  ];
  return candidates
    .filter((exp): exp is number => typeof exp === 'number' && Number.isFinite(exp))
    .sort((a, b) => a - b);
}

function assertBoundedStepsConverge(actual: number, nowMs: number): void {
  let cursor = nowMs;
  let steps = 0;
  while (cursor < actual && steps < 10) {
    const delay = boundedExpiryDelayMs(actual, cursor);
    expect(delay).not.toBeNull();
    expect(delay ?? 0).toBeGreaterThanOrEqual(1);
    expect(delay ?? 0).toBeLessThanOrEqual(MAX_WIRE_NOTICE_TIMER_MS);
    cursor += delay ?? 0;
    steps += 1;
  }
  expect(cursor).toBe(actual);
}

function assertVigilExpiryParityAt(
  wire: WireNotices,
  tool: ToolActivityState,
  candidates: readonly number[],
  nowMs: number,
): void {
  const baseKey = vigilVisibleKey(wire, tool, nowMs);
  const expected = candidates.find((c) => c > nowMs && vigilVisibleKey(wire, tool, c) !== baseKey) ?? null;
  const actual = nextWireNoticeExpiryMs(wire, tool, nowMs);
  expect(actual).toBe(expected);
  if (actual !== null) {
    expect(vigilVisibleKey(wire, tool, actual - 1)).toBe(baseKey);
    expect(vigilVisibleKey(wire, tool, actual)).not.toBe(baseKey);
    assertBoundedStepsConverge(actual, nowMs);
    return;
  }
  expect(vigilVisibleKey(wire, tool, nowMs + 1)).toBe(baseKey);
  expect(vigilVisibleKey(wire, tool, nowMs + WIRE_NOTICE_HOLD_MS)).toBe(baseKey);
  expect(vigilVisibleKey(wire, tool, nowMs + 1_000_000)).toBe(baseKey);
}

function buildVigilWireMatrix(): WireNotices[] {
  const doorOptions: Array<WireNotices['door']> = [
    null,
    { tool: 'herdr.run', outcome: 'done', atMs: 1000 },
    { tool: 'herdr.run', outcome: 'busy', atMs: 2500 },
    { tool: 'herdr.run', outcome: 'failed', atMs: Number.NaN },
  ];
  const readEndedOptions: Array<WireNotices['readEnded']> = [
    null,
    { code: 'read_fetch_failed', reason: 'failed', atMs: 1000 },
    { code: 'read_fetch_cancelled', reason: 'cancelled', atMs: 3000 },
    { code: 'read_fetch_failed', reason: 'failed', atMs: Number.NaN },
  ];
  const readingOptions: Array<WireNotices['reading']> = [
    null,
    { position: 'Part 1', wordsRemaining: 10, state: 'reading', atMs: 1000 },
    { position: 'Done.', wordsRemaining: 0, state: 'finished', atMs: 1000 },
    { position: 'Done.', wordsRemaining: 0, state: 'finished', atMs: 2000 },
    { position: 'Done.', wordsRemaining: 0, state: 'finished', atMs: 4000 },
    { position: 'Done.', wordsRemaining: 0, state: 'finished', atMs: Number.NaN },
  ];
  const states: WireNotices[] = [];
  for (const door of doorOptions) {
    for (const readEnded of readEndedOptions) {
      for (const reading of readingOptions) {
        states.push({ ...initialWireNotices, door, readEnded, reading });
      }
    }
  }
  return states;
}

function buildVigilToolMatrix(): ToolActivityState[] {
  return [
    initialToolActivity,
    { activity: 'home', outcome: 'running', until: 0, errorUntil: 0 },
    { activity: 'home', outcome: 'success', until: 2500, errorUntil: 0 },
    { activity: 'home', outcome: 'error', until: 6000, errorUntil: 6000 },
    { activity: 'running', outcome: 'error', until: 6000, errorUntil: 6000, code: 'busy' },
    { activity: 'running', outcome: 'error', until: 2500, errorUntil: 7500, code: 'timeout' },
    { activity: null, outcome: 'error', until: 0, errorUntil: 6000, code: 'busy' },
    { activity: 'home', outcome: 'error', until: 7500, errorUntil: 4000 },
    { activity: null, outcome: 'error', until: 0, errorUntil: 6000 },
    { activity: 'home', outcome: 'error', until: Number.NaN, errorUntil: Number.POSITIVE_INFINITY, code: 'busy' },
  ];
}

test('exhaustive parity: Vigil nextWireNoticeExpiryMs matches earliest visible lapse of vigilWireReading + readToolActivity and wireNoticeExpiry.tla.ts', () => {
  const clockPoints = [-100_000, 1000, 2499, 2500, 3999, 4000, 5999, 6000, 6999, 7000, 7499, 7500, 7999, 8000, 8999, 9000, 50_000];
  const wires = buildVigilWireMatrix();
  const tools = buildVigilToolMatrix();
  for (const wire of wires) {
    for (const tool of tools) {
      const candidates = vigilCandidateExpiries(wire, tool);
      for (const nowMs of clockPoints) assertVigilExpiryParityAt(wire, tool, candidates, nowMs);
      expect(nextWireNoticeExpiryMs(wire, tool, Number.NaN)).toBeNull();
      expect(nextWireNoticeExpiryMs(wire, tool, Number.POSITIVE_INFINITY)).toBeNull();
      expect(nextWireNoticeExpiryMs(wire, tool, Number.NEGATIVE_INFINITY)).toBeNull();
    }
  }

  vigilExpiryModel.wneReset();
  assertVigilTlaInvariants();
  vigilExpiryModel.wneToolReceipt(true, false);
  assertVigilTlaInvariants();
  vigilExpiryModel.wneTick();
  assertVigilTlaInvariants();
  vigilExpiryModel.wneBrainToolStarted();
  assertVigilTlaInvariants();
  vigilExpiryModel.wneBrainToolEnded('error');
  assertVigilTlaInvariants();
  vigilExpiryModel.wneToolReceipt(false, true);
  assertVigilTlaInvariants();
  vigilExpiryModel.wneSessionRoll();
  assertVigilTlaInvariants();
  vigilExpiryModel.wneReadError();
  assertVigilTlaInvariants();
  vigilExpiryModel.wneClockRollback();
  assertVigilTlaInvariants();
  vigilExpiryModel.wneTick();
  vigilExpiryModel.wneTick();
  assertVigilTlaInvariants();
  vigilExpiryModel.wneReadingProgress('active');
  assertVigilTlaInvariants();
  vigilExpiryModel.wneReadingProgress('finished');
  assertVigilTlaInvariants();
  vigilExpiryModel.wneReadingProgress('inactive');
  assertVigilTlaInvariants();
  vigilExpiryModel.wneBrainToolEnded('ok');
  assertVigilTlaInvariants();
  vigilExpiryModel.wneBrainToolEnded('bare');
  assertVigilTlaInvariants();
  vigilExpiryModel.wneTogglePersistent();
  assertVigilTlaInvariants();
  vigilExpiryModel.wneDisconnect();
  assertVigilTlaInvariants();
  vigilExpiryModel.wneReconnect();
  assertVigilTlaInvariants();
  vigilExpiryModel.wneDispose();
  assertVigilTlaInvariants();
  vigilExpiryModel.wneReset();
  assertVigilTlaInvariants();
});

test('createPanelPendingExpiryController eliminates timer churn on unrelated syncs while preserving >60s chunking, sleep cleanup, and dispose', async () => {
  type Entry = { id: number; at: number; fn: () => void; cancelled: boolean };
  let nowMs = 100_000;
  let nextId = 1;
  const entries: Entry[] = [];
  const scheduledDelays: number[] = [];
  const clock: WireNoticeExpiryClock = {
    now: () => nowMs,
    schedule: (fn, ms) => {
      scheduledDelays.push(ms);
      const entry: Entry = { id: nextId++, at: nowMs + ms, fn, cancelled: false };
      entries.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
  };
  const pendingCount = () => entries.filter((e) => !e.cancelled).length;
  const advance = (ms: number) => {
    const target = nowMs + ms;
    while (true) {
      const next = entries
        .filter((e) => !e.cancelled && e.at <= target)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!next) break;
      next.cancelled = true;
      nowMs = next.at;
      next.fn();
    }
    nowMs = target;
  };

  let state = reducePanelPending(
    initialPanelPending,
    { type: 'presence', presence: makePresenceEvent({ reason: 'brain_tool_started', brain_tool_panel: 'chart' }) },
    nowMs,
  );
  let ticks = 0;
  const controller = createPanelPendingExpiryController(() => {
    ticks += 1;
    controller.sync(state);
  }, clock);

  expect(readPanelPending(state, nowMs)).toEqual({ show: 'none' });
  controller.sync(state);
  controller.sync({ ...state });
  expect(pendingCount()).toBe(1);
  expect(scheduledDelays).toEqual([PANEL_SKELETON_DELAY_MS]);

  advance(PANEL_SKELETON_DELAY_MS);
  expect(ticks).toBe(1);
  expect(readPanelPending(state, nowMs)).toEqual({ show: 'skeleton', shape: 'chart' });
  expect(scheduledDelays).toEqual([PANEL_SKELETON_DELAY_MS, PANEL_LOAD_TIMEOUT_MS - PANEL_SKELETON_DELAY_MS]);

  advance(5_000);
  controller.sync(state);
  controller.sync({ ...state });
  expect(pendingCount()).toBe(1);
  expect(scheduledDelays).toEqual([PANEL_SKELETON_DELAY_MS, PANEL_LOAD_TIMEOUT_MS - PANEL_SKELETON_DELAY_MS]);

  advance(PANEL_LOAD_TIMEOUT_MS - PANEL_SKELETON_DELAY_MS - 5_000);
  expect(ticks).toBe(2);
  expect(readPanelPending(state, nowMs).show).toBe('failed');
  expect(scheduledDelays).toEqual([
    PANEL_SKELETON_DELAY_MS,
    PANEL_LOAD_TIMEOUT_MS - PANEL_SKELETON_DELAY_MS,
    PANEL_FAILED_SHOW_MS,
  ]);

  advance(PANEL_FAILED_SHOW_MS);
  expect(ticks).toBe(3);
  expect(readPanelPending(state, nowMs)).toEqual({ show: 'none' });
  expect(pendingCount()).toBe(0);

  scheduledDelays.length = 0;
  const startMs = nowMs;
  state = reducePanelPending(
    initialPanelPending,
    { type: 'presence', presence: makePresenceEvent({ reason: 'brain_tool_started', brain_tool_panel: 'card' }) },
    startMs,
  );
  nowMs = startMs - 180_000;
  controller.sync(state);
  expect(scheduledDelays).toEqual([MAX_WIRE_NOTICE_TIMER_MS]);
  advance(30_000);
  controller.sync(state);
  expect(scheduledDelays).toEqual([MAX_WIRE_NOTICE_TIMER_MS]);
  advance(30_000);
  advance(60_000);
  advance(60_000);
  expect(scheduledDelays).toEqual([
    MAX_WIRE_NOTICE_TIMER_MS,
    MAX_WIRE_NOTICE_TIMER_MS,
    MAX_WIRE_NOTICE_TIMER_MS,
    PANEL_SKELETON_DELAY_MS,
  ]);
  advance(PANEL_SKELETON_DELAY_MS);
  expect(readPanelPending(state, nowMs)).toEqual({ show: 'skeleton', shape: 'card' });

  const wake = entries.find((e) => !e.cancelled)!;
  wake.cancelled = true;
  nowMs = startMs + PANEL_LOAD_TIMEOUT_MS + PANEL_FAILED_SHOW_MS + 600_000;
  wake.fn();
  expect(readPanelPending(state, nowMs)).toEqual({ show: 'none' });
  expect(pendingCount()).toBe(0);

  state = reducePanelPending(
    initialPanelPending,
    { type: 'presence', presence: makePresenceEvent({ reason: 'brain_tool_started', brain_tool_panel: 'page' }) },
    nowMs,
  );
  controller.sync(state);
  expect(pendingCount()).toBe(1);
  const ticksBeforeDispose = ticks;
  controller.dispose();
  expect(pendingCount()).toBe(0);
  controller.sync(state);
  expect(pendingCount()).toBe(0);
  advance(PANEL_LOAD_TIMEOUT_MS);
  expect(ticks).toBe(ticksBeforeDispose);

  expect(boundedExpiryDelayMs(nextPanelPendingChange(state, Number.NaN), Number.NaN)).toBeNull();

  const live = await mountLiveVigilSession();
  try {
    const socket = live.gateway.latest()!;
    socket.receive(makePresenceEvent({ brain_tool: 'web_fetch', brain_tool_panel: 'page' }));
    await waitFor(
      () => live.session().pendingPanel.show === 'skeleton',
      1500,
      'panelPending transitions to skeleton after grace delay',
    );
    socket.receive({
      type: 'render',
      render_id: 'r-pending-clear',
      kind: 'bar.v1',
      status: 'complete',
      data: { series: [{ label: 'a', values: [1] }] },
    });
    await waitFor(
      () => live.session().pendingPanel.show === 'none',
      1500,
      'panelPending clears when render arrives',
    );
  } finally {
    await live.cleanup();
  }
});

test('Vigil session wall-clock timers stay bounded under rollback and sleep without stranding state', async () => {
  const scheduledAt = 1_700_000_000_000;
  const monoAnchor = 10_000;
  expect(effectiveLinkClockMs(scheduledAt, monoAnchor, scheduledAt - 3_600_000, monoAnchor + 2_000)).toBe(scheduledAt + 2_000);
  expect(effectiveLinkClockMs(scheduledAt, monoAnchor, scheduledAt + 120_000, monoAnchor + 1_000)).toBe(scheduledAt + 120_000);
  expect(effectiveLinkClockMs(scheduledAt, null, scheduledAt - 5_000, monoAnchor)).toBe(scheduledAt);
  expect(effectiveLinkClockMs(scheduledAt, monoAnchor, Number.NaN, monoAnchor + 1_000)).toBe(scheduledAt + 1_000);
  expect(effectiveLinkClockMs(null, monoAnchor, scheduledAt, monoAnchor)).toBe(scheduledAt);

  type Entry = { id: number; at: number; fn: () => void; cancelled: boolean };
  let nowMs = 100_000;
  let nextId = 1;
  const entries: Entry[] = [];
  const delays: number[] = [];
  const clock: WireNoticeExpiryClock = {
    now: () => nowMs,
    schedule: (fn, ms) => {
      delays.push(ms);
      const entry: Entry = { id: nextId++, at: nowMs + ms, fn, cancelled: false };
      entries.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
  };
  const pending = () => entries.filter((e) => !e.cancelled).length;
  const advance = (ms: number) => {
    const target = nowMs + ms;
    while (true) {
      const next = entries.filter((e) => !e.cancelled && e.at <= target).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!next) break;
      next.cancelled = true;
      nowMs = next.at;
      next.fn();
    }
    nowMs = target;
  };

  let cleared = 0;
  const deadline = createBoundedDeadlineController(() => {
    cleared += 1;
  }, clock);

  deadline.sync(nowMs + 135_000);
  expect(delays).toEqual([MAX_WIRE_NOTICE_TIMER_MS]);
  advance(60_000);
  expect(cleared).toBe(0);
  expect(delays).toEqual([MAX_WIRE_NOTICE_TIMER_MS, MAX_WIRE_NOTICE_TIMER_MS]);
  advance(60_000);
  expect(cleared).toBe(0);
  expect(delays).toEqual([MAX_WIRE_NOTICE_TIMER_MS, MAX_WIRE_NOTICE_TIMER_MS, 15_000]);
  advance(15_000);
  expect(cleared).toBe(1);
  expect(pending()).toBe(0);

  deadline.sync(nowMs);
  deadline.sync(Number.NaN);
  expect(cleared).toBe(3);
  expect(pending()).toBe(0);

  delays.length = 0;
  deadline.sync(nowMs + 130_000);
  expect(delays).toEqual([MAX_WIRE_NOTICE_TIMER_MS]);
  const wake = entries.find((e) => !e.cancelled)!;
  wake.cancelled = true;
  nowMs += 500_000;
  wake.fn();
  expect(cleared).toBe(4);
  expect(pending()).toBe(0);

  deadline.sync(nowMs + 5_000);
  expect(pending()).toBe(1);
  deadline.dispose();
  expect(pending()).toBe(0);
  advance(10_000);
  expect(cleared).toBe(4);

  expect(cueNoticeDecayMs({ feature: 'announce_cue', kind: 'announce_cue', cue: { type: 'announce_cue', id: 'c1', source: 's', critical: false, here: true } })).toBe(4500);
  expect(cueNoticeDecayMs({ feature: 'laughter', kind: 'laughter', cue: { type: 'laughter', after_reply: true, since_reply_ms: 100 } })).toBe(3000);

  const live = await mountLiveVigilSession();
  try {
    const socket = live.gateway.latest()!;
    const sid = live.session().sessionId;
    socket.receive({
      type: 'herdr_pane_focus_confirmation_requested',
      action: 'herdr.pane.focus',
      capability: 'herdr.pane.focus',
      session_id: sid,
      pane_id: 'pane-1',
      nonce: 'nonce-focus-1',
      expires_at_ms: Date.now() + 90,
    });
    await waitFor(() => live.session().herdrFocusChallenge?.nonce === 'nonce-focus-1', 1500, 'herdr focus challenge opened');
    await waitFor(() => live.session().herdrFocusChallenge === null, 1500, 'herdr focus challenge auto-cleared at deadline');

    socket.receive({
      type: 'herdr_command_confirmation_requested',
      action: 'herdr.pane.command',
      capability: 'herdr.pane.command',
      session_id: sid,
      pane_id: 'pane-1',
      ownership_id: 'own-1',
      recipe: 'git_status_short',
      nonce: 'nonce-cmd-1',
      expires_at_ms: Date.now() + 90,
    });
    await waitFor(() => live.session().herdrCommandChallenge?.nonce === 'nonce-cmd-1', 1500, 'herdr command challenge opened');
    await waitFor(() => live.session().herdrCommandChallenge === null, 1500, 'herdr command challenge auto-cleared at deadline');

    live.session().sendAvatar({ type: 'set_state', state: 'thinking' });
    await waitFor(() => live.session().avatarSend?.tone === 'waiting', 1500, 'avatarSend entered waiting');
    socket.drop();
    await waitFor(
      () => live.session().avatarSend?.tone === 'refused' && live.session().link.attempt >= 1,
      1500,
      'disconnect retired pending avatarSend and advanced link reconnect attempt',
    );
  } finally {
    await live.cleanup();
  }
});

function assertSessionDeadlinesTlaInvariants(): void {
  expect(sessionDeadlinesModel.sdaInvNoStrandedConfirmationModal()).toBe(true);
  expect(sessionDeadlinesModel.sdaInvNoStrandedWaitingAvatar()).toBe(true);
  expect(sessionDeadlinesModel.sdaInvLinkClockMonotonicAndSleepResponsive()).toBe(true);
  expect(sessionDeadlinesModel.sdaInvBoundedDeadlineDelays()).toBe(true);
  expect(sessionDeadlinesModel.sdaInvRebindCleanupLeavesNoDeadSessionState()).toBe(true);
}

function stepSessionDeadlinesRandom(action: number): void {
  switch (action) {
    case 0: sessionDeadlinesModel.sdaConnectReady(); break;
    case 1: sessionDeadlinesModel.sdaSessionRoll(); break;
    case 2: sessionDeadlinesModel.sdaReconnectingBurst(); break;
    case 3: sessionDeadlinesModel.sdaOpenChallenge('focus', 'valid'); break;
    case 4: sessionDeadlinesModel.sdaOpenChallenge('focus', 'past'); break;
    case 5: sessionDeadlinesModel.sdaOpenChallenge('focus', 'invalid'); break;
    case 6: sessionDeadlinesModel.sdaOpenChallenge('cmd', 'valid'); break;
    case 7: sessionDeadlinesModel.sdaOpenChallenge('cmd', 'past'); break;
    case 8: sessionDeadlinesModel.sdaDecideChallenge('focus'); break;
    case 9: sessionDeadlinesModel.sdaDecideChallenge('cmd'); break;
    case 10: sessionDeadlinesModel.sdaSendAvatar(true); break;
    case 11: sessionDeadlinesModel.sdaSendAvatar(false); break;
    case 12: sessionDeadlinesModel.sdaAvatarAnswer('routed'); break;
    case 13: sessionDeadlinesModel.sdaAvatarAnswer('refused'); break;
    case 14: sessionDeadlinesModel.sdaAvatarAnswer('forwarded_quiet'); break;
    case 15: sessionDeadlinesModel.sdaDisconnect(); break;
    case 16: sessionDeadlinesModel.sdaBeginRebind(); break;
    case 17: sessionDeadlinesModel.sdaFinishRebindCleanup(); break;
    case 18: sessionDeadlinesModel.sdaWallTick(); break;
    case 19: sessionDeadlinesModel.sdaWallClockRollback(); break;
    case 20: sessionDeadlinesModel.sdaSystemSleep(); break;
    case 21: sessionDeadlinesModel.sdaFireFocusTimer(); break;
    case 22: sessionDeadlinesModel.sdaFireCmdTimer(); break;
    default: sessionDeadlinesModel.sdaFireAvatarTimer(); break;
  }
}

test('sessionDeadlinesAndAvatar.tla.ts offline parity: ratcheting link clock across sleep+rollback, rebind-gap avatar/modal retirement, and 300-step invariant sweep', () => {
  let link = reduceLinkState(INITIAL_LINK_STATE, { type: 'error', reason: 'unreachable' }, 1_700_000_000_000);
  link = reduceLinkState(link, { type: 'reconnecting', attempt: 1, delayMs: 8_000 }, 1_700_000_000_000);
  let anchor: LinkClockAnchor = { attempt: 0, delayMs: 0, scheduledAtMs: null, baseMs: null, monoMs: 10_000 };
  anchor = reconcileLinkClockAnchor(anchor, link, 1_700_000_000_000, 10_000);
  expect(effectiveLinkClockMs(anchor.baseMs, anchor.monoMs, 1_700_000_000_000, 10_000)).toBe(1_700_000_000_000);
  expect(linkWord(link, 1_700_000_000_000)).toBe('reconnecting · attempt 1, next in 8 s');

  anchor = reconcileLinkClockAnchor(anchor, link, 1_700_000_120_000, 11_000);
  const afterSleep = effectiveLinkClockMs(anchor.baseMs, anchor.monoMs, 1_700_000_120_000, 11_000);
  expect(afterSleep).toBe(1_700_000_120_000);
  expect(linkFailureLine(link, 'ws://127.0.0.1:8787', afterSleep)).toContain('trying again now');

  anchor = reconcileLinkClockAnchor(anchor, link, 1_699_996_400_000, 11_000);
  expect(effectiveLinkClockMs(anchor.baseMs, anchor.monoMs, 1_699_996_400_000, 11_000)).toBe(1_700_000_120_000);
  anchor = reconcileLinkClockAnchor(anchor, link, 1_699_996_400_000, 12_000);
  expect(effectiveLinkClockMs(anchor.baseMs, anchor.monoMs, 1_699_996_400_000, 12_000)).toBe(1_700_000_121_000);

  link = reduceLinkState(link, { type: 'reconnecting', attempt: 2, delayMs: 8_000 }, 1_700_000_000_000);
  anchor = reconcileLinkClockAnchor(anchor, link, 1_700_000_000_000, 50_000);
  expect(anchor.monoMs).toBe(50_000);
  expect(anchor.baseMs).toBe(1_700_000_000_000);
  const burstClock = effectiveLinkClockMs(anchor.baseMs, anchor.monoMs, 1_700_000_000_000, 50_000);
  expect(linkWord(link, burstClock)).toBe('reconnecting · attempt 2, next in 8 s');

  sessionDeadlinesModel.sdaReset();
  assertSessionDeadlinesTlaInvariants();
  sessionDeadlinesModel.sdaReconnectingBurst();
  sessionDeadlinesModel.sdaSystemSleep();
  sessionDeadlinesModel.sdaWallClockRollback();
  sessionDeadlinesModel.sdaWallTick();
  assertSessionDeadlinesTlaInvariants();

  sessionDeadlinesModel.sdaConnectReady();
  sessionDeadlinesModel.sdaOpenChallenge('focus', 'valid');
  sessionDeadlinesModel.sdaOpenChallenge('cmd', 'valid');
  sessionDeadlinesModel.sdaSendAvatar(true);
  assertSessionDeadlinesTlaInvariants();

  sessionDeadlinesModel.sdaBeginRebind();
  sessionDeadlinesModel.sdaOpenChallenge('focus', 'valid');
  sessionDeadlinesModel.sdaSendAvatar(true);
  assertSessionDeadlinesTlaInvariants();
  sessionDeadlinesModel.sdaFinishRebindCleanup();
  assertSessionDeadlinesTlaInvariants();

  sessionDeadlinesModel.sdaConnectReady();
  sessionDeadlinesModel.sdaOpenChallenge('focus', 'valid');
  sessionDeadlinesModel.sdaSendAvatar(true);
  sessionDeadlinesModel.sdaSessionRoll();
  assertSessionDeadlinesTlaInvariants();

  sessionDeadlinesModel.sdaOpenChallenge('cmd', 'valid');
  sessionDeadlinesModel.sdaSendAvatar(true);
  sessionDeadlinesModel.sdaDispose();
  assertSessionDeadlinesTlaInvariants();

  let seed = 0x5da20261;
  const nextRand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  sessionDeadlinesModel.sdaReset();
  assertSessionDeadlinesTlaInvariants();
  for (let i = 0; i < 300; i += 1) {
    if (i > 0 && i % 60 === 0) {
      sessionDeadlinesModel.sdaDispose();
      assertSessionDeadlinesTlaInvariants();
      sessionDeadlinesModel.sdaReset();
      assertSessionDeadlinesTlaInvariants();
      continue;
    }
    stepSessionDeadlinesRandom(nextRand() % 24);
    assertSessionDeadlinesTlaInvariants();
  }
  sessionDeadlinesModel.sdaReset();
  assertSessionDeadlinesTlaInvariants();
});

test('createAvatarSendController handles timeout, routed/forwarded/refused settlement, rapid supersede, rebind-gap retirement, and dispose', async () => {
  type Entry = { id: number; at: number; fn: () => void; cancelled: boolean };
  let nowMs = 200_000;
  let nextId = 1;
  const entries: Entry[] = [];
  const delays: number[] = [];
  const clock: WireNoticeExpiryClock = {
    now: () => nowMs,
    schedule: (fn, ms) => {
      delays.push(ms);
      const entry: Entry = { id: nextId++, at: nowMs + ms, fn, cancelled: false };
      entries.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
  };
  const pendingTimers = () => entries.filter((e) => !e.cancelled).length;
  const advance = (ms: number) => {
    const target = nowMs + ms;
    while (true) {
      const next = entries.filter((e) => !e.cancelled && e.at <= target).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!next) break;
      next.cancelled = true;
      nowMs = next.at;
      next.fn();
    }
    nowMs = target;
  };

  const statuses: AvatarSendStatus[] = [];
  const ctrl = createAvatarSendController((status) => statuses.push(status), clock);

  ctrl.begin('roam');
  expect(ctrl.pending()).toBe('roam');
  expect(pendingTimers()).toBe(1);
  expect(delays).toEqual([AVATAR_ANSWER_MS]);
  expect(statuses.at(-1)?.tone).toBe('waiting');
  advance(AVATAR_ANSWER_MS - 1);
  expect(ctrl.pending()).toBe('roam');
  advance(1);
  expect(ctrl.pending()).toBeNull();
  expect(pendingTimers()).toBe(0);
  expect(statuses.at(-1)?.tone).toBe('quiet');

  ctrl.begin('roam');
  expect(ctrl.handleRouted({ type: 'play_animation', animation: 'idle' })).toBe(false);
  expect(ctrl.pending()).toBe('roam');
  expect(ctrl.handleRouted({ type: 'play_animation', animation: 'roam' })).toBe(true);
  expect(ctrl.pending()).toBeNull();
  expect(pendingTimers()).toBe(0);
  expect(statuses.at(-1)?.tone).toBe('routed');

  ctrl.begin('wave');
  expect(ctrl.handleRefused('avatar_action_refused', 'avatar_action_refused: busy')).toBe(true);
  expect(statuses.at(-1)).toEqual({ name: 'wave', tone: 'refused', line: 'refused: busy' });
  expect(pendingTimers()).toBe(0);

  ctrl.begin('clear');
  expect(
    ctrl.handleForwarded({
      type: 'avatar_forwarded',
      sessionId: 's2',
      outcome: 'queued',
      actionId: 'a1',
      receipt: null,
      reason: null,
    }),
  ).toBe(true);
  expect(statuses.at(-1)?.tone).toBe('quiet');
  expect(pendingTimers()).toBe(0);

  ctrl.begin('first');
  advance(3_000);
  ctrl.begin('second');
  expect(pendingTimers()).toBe(1);
  advance(2_500);
  expect(ctrl.pending()).toBe('second');
  expect(statuses.at(-1)).toMatchObject({ name: 'second', tone: 'waiting' });
  advance(2_500);
  expect(ctrl.pending()).toBeNull();
  expect(statuses.at(-1)).toMatchObject({ name: 'second', tone: 'quiet' });

  ctrl.begin('gap_clip');
  expect(ctrl.retirePending()).toBe(true);
  expect(ctrl.pending()).toBeNull();
  expect(pendingTimers()).toBe(0);
  expect(statuses.at(-1)?.tone).toBe('refused');
  expect(ctrl.retirePending()).toBe(false);

  ctrl.begin('after_dispose');
  const countBeforeDispose = statuses.length;
  ctrl.dispose();
  expect(ctrl.pending()).toBeNull();
  expect(pendingTimers()).toBe(0);
  ctrl.begin('ignored');
  expect(ctrl.retirePending()).toBe(false);
  advance(AVATAR_ANSWER_MS * 2);
  expect(statuses.length).toBe(countBeforeDispose);

  const live = await mountLiveVigilSession();
  try {
    const socket = live.gateway.latest()!;
    live.session().sendAvatar({ type: 'set_state', state: 'thinking' });
    await waitFor(() => live.session().avatarSend?.tone === 'waiting', 1500, 'avatarSend waiting');
    socket.receive({
      type: 'avatar_action',
      action_id: 'av-act-1',
      action: { type: 'set_state', state: 'thinking' },
    });
    await waitFor(() => live.session().avatarSend?.tone === 'routed', 1500, 'avatarSend routed');
  } finally {
    await live.cleanup();
  }
});

function assertCuePanelTlaInvariants(): void {
  expect(cuePanelModel.cppInvCueDecayTimerValid()).toBe(true);
  expect(cuePanelModel.cppInvPanelPendingTimerMatchesNextChange()).toBe(true);
  expect(cuePanelModel.cppInvPanelTimerBounded()).toBe(true);
  expect(cuePanelModel.cppInvCleanOnDisconnectAndDispose()).toBe(true);
  expect(cuePanelModel.cppInvRenderedShowConsistentWhenAtRest()).toBe(true);
}

function stepCuePanelRandom(action: number): void {
  switch (action) {
    case 0: cuePanelModel.cppConnectReady(); break;
    case 1: cuePanelModel.cppCueEvent('announce'); break;
    case 2: cuePanelModel.cppCueEvent('laughter'); break;
    case 3: cuePanelModel.cppBrainToolStarted(true, 'card'); break;
    case 4: cuePanelModel.cppBrainToolStarted(true, 'chart'); break;
    case 5: cuePanelModel.cppBrainToolStarted(false, 'card'); break;
    case 6: cuePanelModel.cppBrainToolEnded(); break;
    case 7: cuePanelModel.cppTurnCompleted(); break;
    case 8: cuePanelModel.cppRenderArrived(); break;
    case 9: cuePanelModel.cppSessionRoll(); break;
    case 10: cuePanelModel.cppDisconnect(); break;
    case 11: cuePanelModel.cppRebind(); break;
    case 12: cuePanelModel.cppWallTick(); break;
    case 13: cuePanelModel.cppWallClockRollback(); break;
    case 14: cuePanelModel.cppSystemSleep(); break;
    case 15: cuePanelModel.cppRenderGapSlip(); break;
    case 16: cuePanelModel.cppFireCueTimer(); break;
    default: cuePanelModel.cppFirePanelTimer(); break;
  }
}

test('cueNoticeAndPanelPending.tla.ts offline parity: cue decay, panelPending render-gap slip & rollback/sleep/bursts, and 300-step invariant sweep', async () => {
  type Entry = { id: number; at: number; fn: () => void; cancelled: boolean };
  let nowMs = 300_000;
  let nextId = 1;
  const entries: Entry[] = [];
  const clock: WireNoticeExpiryClock = {
    now: () => nowMs,
    schedule: (fn, ms) => {
      const entry: Entry = { id: nextId++, at: nowMs + ms, fn, cancelled: false };
      entries.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
  };
  const pendingTimers = () => entries.filter((e) => !e.cancelled).length;
  const advance = (ms: number) => {
    const target = nowMs + ms;
    while (true) {
      const next = entries.filter((e) => !e.cancelled && e.at <= target).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!next) break;
      next.cancelled = true;
      nowMs = next.at;
      next.fn();
    }
    nowMs = target;
  };

  let cueClears = 0;
  const cueCtrl = createCueNoticeDecayController(() => {
    cueClears += 1;
  }, clock);
  const laughter = classifyCueEvent({ type: 'laughter', after_reply: true, since_reply_ms: 100 })!;
  const announce = classifyCueEvent({ type: 'announce_cue', id: 'c1', source: 'room', critical: false, here: true })!;
  cueCtrl.sync(laughter);
  cueCtrl.sync(laughter);
  expect(pendingTimers()).toBe(1);
  advance(2_000);
  cueCtrl.sync(announce);
  expect(pendingTimers()).toBe(1);
  advance(1_500);
  expect(cueClears).toBe(0);
  advance(3_000);
  expect(cueClears).toBe(1);
  expect(pendingTimers()).toBe(0);
  cueCtrl.sync(laughter);
  cueCtrl.dispose();
  expect(pendingTimers()).toBe(0);
  advance(5_000);
  expect(cueClears).toBe(1);

  let panelTicks = 0;
  const panelCtrl = createPanelPendingExpiryController(() => {
    panelTicks += 1;
  }, clock);
  const waiting = reducePanelPending(
    initialPanelPending,
    { type: 'presence', presence: makePresenceEvent({ reason: 'brain_tool_started', brain_tool_panel: 'chart' }) },
    nowMs,
  );
  const renderedAtGrace = nowMs;
  expect(readPanelPending(waiting, renderedAtGrace)).toEqual({ show: 'none' });
  nowMs += PANEL_SKELETON_DELAY_MS + 50;
  panelCtrl.sync(waiting, renderedAtGrace);
  expect(panelTicks).toBe(1);

  const renderedAtFailEnd = renderedAtGrace + PANEL_LOAD_TIMEOUT_MS + PANEL_FAILED_SHOW_MS - 5;
  expect(readPanelPending(waiting, renderedAtFailEnd).show).toBe('failed');
  nowMs = renderedAtGrace + PANEL_LOAD_TIMEOUT_MS + PANEL_FAILED_SHOW_MS + 10;
  panelCtrl.sync(waiting, renderedAtFailEnd);
  expect(panelTicks).toBe(2);
  expect(pendingTimers()).toBe(0);
  const savedNow = nowMs;
  nowMs = Number.NaN;
  panelCtrl.sync(waiting, renderedAtGrace);
  nowMs = Number.POSITIVE_INFINITY;
  panelCtrl.sync(waiting, renderedAtGrace);
  expect(panelTicks).toBe(2);
  expect(pendingTimers()).toBe(0);
  nowMs = savedNow;
  panelCtrl.dispose();

  const live = await mountLiveVigilSession();
  try {
    const socket = live.gateway.latest()!;
    socket.receive({
      type: 'announce_cue',
      id: 'c-live-1',
      source: 'room',
      critical: false,
      here: true,
    });
    socket.receive(makePresenceEvent({ brain_tool: 'cards', brain_tool_panel: 'card' }));
    await waitFor(
      () => live.session().cueNotice?.kind === 'announce_cue' && live.session().pendingPanel.show === 'skeleton',
      1500,
      'live session cueNotice and skeleton pendingPanel',
    );
    expect(live.session().applyObserveSwitch('s-obs-rebind')).toBe(true);
    await waitFor(
      () =>
        live.gateway.sockets.length === 2 &&
        live.session().pendingPanel.show === 'none' &&
        live.session().cueNotice === null,
      1500,
      'rebind retired pendingPanel and cueNotice',
    );
  } finally {
    await live.cleanup();
  }

  cuePanelModel.cppReset();
  assertCuePanelTlaInvariants();
  cuePanelModel.cppConnectReady();
  cuePanelModel.cppCueEvent('laughter');
  cuePanelModel.cppCueEvent('announce');
  cuePanelModel.cppBrainToolStarted(true, 'card');
  cuePanelModel.cppBrainToolStarted(true, 'chart');
  cuePanelModel.cppWallClockRollback();
  assertCuePanelTlaInvariants();
  cuePanelModel.cppRenderGapSlip();
  assertCuePanelTlaInvariants();
  cuePanelModel.cppSystemSleep();
  cuePanelModel.cppFireCueTimer();
  cuePanelModel.cppFirePanelTimer();
  assertCuePanelTlaInvariants();
  cuePanelModel.cppBrainToolStarted(true, 'card');
  cuePanelModel.cppRenderArrived();
  assertCuePanelTlaInvariants();
  cuePanelModel.cppBrainToolStarted(true, 'chart');
  cuePanelModel.cppCueEvent('announce');
  cuePanelModel.cppSessionRoll();
  assertCuePanelTlaInvariants();
  cuePanelModel.cppBrainToolStarted(true, 'card');
  cuePanelModel.cppRebind();
  assertCuePanelTlaInvariants();
  cuePanelModel.cppDispose();
  assertCuePanelTlaInvariants();

  let seed = 0xc9920261;
  const nextRand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  cuePanelModel.cppReset();
  assertCuePanelTlaInvariants();
  for (let i = 0; i < 300; i += 1) {
    if (i > 0 && i % 60 === 0) {
      cuePanelModel.cppDispose();
      assertCuePanelTlaInvariants();
      cuePanelModel.cppReset();
      assertCuePanelTlaInvariants();
      continue;
    }
    stepCuePanelRandom(nextRand() % 18);
    assertCuePanelTlaInvariants();
  }
  cuePanelModel.cppReset();
  assertCuePanelTlaInvariants();
});

test('createMicrophoneTimerController isolates rapid audio_reset, rebind cancelAll, unmount dispose, and hook has zero raw window.setTimeout', async () => {
  type Entry = { id: number; at: number; delayMs: number; fn: () => void; cancelled: boolean };
  let monoMs = 10_000;
  let nextId = 1;
  const entries: Entry[] = [];
  const clock: MicrophoneTimerClock = {
    now: () => monoMs,
    schedule: (fn, ms) => {
      const entry: Entry = { id: nextId++, at: monoMs + ms, delayMs: ms, fn, cancelled: false };
      entries.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
  };
  const pendingTimers = () => entries.filter((e) => !e.cancelled).length;
  const advance = (ms: number) => {
    const target = monoMs + ms;
    while (true) {
      const next = entries.filter((e) => !e.cancelled && e.at <= target).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!next) break;
      next.cancelled = true;
      monoMs = next.at;
      next.fn();
    }
    monoMs = target;
  };

  const fired: string[] = [];
  const ctrl = createMicrophoneTimerController(clock);

  ctrl.scheduleMount(() => fired.push('mount-1'));
  expect(pendingTimers()).toBe(1);
  expect(entries.at(-1)?.delayMs).toBe(AUTO_MIC_MOUNT_DELAY_MS);

  advance(100);
  expect(ctrl.scheduleResumeUntil(monoMs + 500, () => fired.push('audio_reset-1'))).toBe(true);
  expect(pendingTimers()).toBe(1);
  advance(150);
  expect(ctrl.scheduleResumeUntil(monoMs + 500, () => fired.push('audio_reset-2'))).toBe(true);
  expect(pendingTimers()).toBe(1);
  advance(499);
  expect(fired).toEqual([]);
  advance(1);
  expect(fired).toEqual(['audio_reset-2']);
  expect(pendingTimers()).toBe(0);

  expect(ctrl.scheduleResumeUntil(monoMs + 200, () => fired.push('to-cancel'))).toBe(true);
  expect(ctrl.scheduleResumeUntil(monoMs, () => fired.push('expired'))).toBe(false);
  expect(ctrl.scheduleResumeUntil(Number.NaN, () => fired.push('nan'))).toBe(false);
  expect(pendingTimers()).toBe(0);

  ctrl.scheduleMount(() => fired.push('bind-1-mount'));
  ctrl.scheduleResumeUntil(monoMs + 400, () => fired.push('bind-1-resume'));
  ctrl.cancelAll();
  expect(pendingTimers()).toBe(0);
  advance(600);
  expect(fired).toEqual(['audio_reset-2']);

  ctrl.scheduleMount(() => fired.push('bind-2-mount'));
  expect(pendingTimers()).toBe(1);
  advance(AUTO_MIC_MOUNT_DELAY_MS);
  expect(fired).toEqual(['audio_reset-2', 'bind-2-mount']);

  ctrl.scheduleMount(() => fired.push('after-unmount-mount'));
  ctrl.scheduleResumeUntil(monoMs + 500, () => fired.push('after-unmount-resume'));
  ctrl.dispose();
  expect(pendingTimers()).toBe(0);
  ctrl.scheduleMount(() => fired.push('ignored-mount'));
  expect(ctrl.scheduleResumeUntil(monoMs + 500, () => fired.push('ignored-resume'))).toBe(false);
  advance(1_000);
  expect(fired).toEqual(['audio_reset-2', 'bind-2-mount']);

  const live = await mountLiveVigilSession();
  try {
    const activeTimers = new Set<ReturnType<typeof setTimeout>>();
    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    const trackedSetTimeout = testDouble<typeof setTimeout>(
      (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
        const id = origSetTimeout(() => {
          activeTimers.delete(id);
          fn(...args);
        }, ms);
        activeTimers.add(id);
        return id;
      },
    );
    const trackedClearTimeout = testDouble<typeof clearTimeout>((id?: ReturnType<typeof setTimeout>) => {
      if (id !== undefined) activeTimers.delete(id);
      origClearTimeout(id);
    });

    globalThis.setTimeout = trackedSetTimeout;
    globalThis.clearTimeout = trackedClearTimeout;
    try {
      const socket = live.gateway.latest()!;
      socket.receive({ type: 'audio_reset' });
      expect(live.session().applyObserveSwitch('s-obs-mic-clean')).toBe(true);
      await waitFor(() => live.gateway.sockets.length === 2, 1500, 'rebind socket after audio_reset');
      live.mounted.unmount();
      expect(activeTimers.size).toBe(0);
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
    }
  } finally {
    await live.cleanup();
  }
});

function assertMicTimerTlaInvariants(): void {
  expect(micTimerModel.mtdInvAtMostOneTimerArmed()).toBe(true);
  expect(micTimerModel.mtdInvNoTimerWhenInactiveOrSwitching()).toBe(true);
  expect(micTimerModel.mtdInvNoPrematureStartOrLeak()).toBe(true);
  expect(micTimerModel.mtdInvArmedTimerEpochAndBounds()).toBe(true);
  expect(micTimerModel.mtdInvCaptureAndSuccessorConsistent()).toBe(true);
  expect(micTimerModel.mtdInvWatcherAndPermissionSafe()).toBe(true);
}

function stepMicTimerRandom(action: number): void {
  switch (action) {
    case 0: micTimerModel.mtdMount(); break;
    case 1: micTimerModel.mtdReady(); break;
    case 2: micTimerModel.mtdAudioReset(); break;
    case 3: micTimerModel.mtdNewCall(); break;
    case 4: micTimerModel.mtdSwitchModel(); break;
    case 5: micTimerModel.mtdSwitchCharacter(); break;
    case 6: micTimerModel.mtdCharacterSwitched(); break;
    case 7: micTimerModel.mtdManualStart(); break;
    case 8: micTimerModel.mtdSettleStart(true); break;
    case 9: micTimerModel.mtdSettleStart(false); break;
    case 10: micTimerModel.mtdFireMicrotask(); break;
    case 11: micTimerModel.mtdFireMountTimer(); break;
    case 12: micTimerModel.mtdFireResumeTimer(); break;
    case 13: micTimerModel.mtdCancelGate(true); break;
    case 14: micTimerModel.mtdCancelGate(false); break;
    case 15: micTimerModel.mtdDisconnect(); break;
    case 16: micTimerModel.mtdBeginRebind(); break;
    case 17: micTimerModel.mtdFinishRebind(); break;
    case 18: micTimerModel.mtdDeviceChange(true); break;
    case 19: micTimerModel.mtdDeviceChange(false); break;
    case 20: micTimerModel.mtdResolveLatestRefresh(true); break;
    case 21: micTimerModel.mtdResolveLatestRefresh(false); break;
    case 22: micTimerModel.mtdResolveStaleRefresh(); break;
    case 23: micTimerModel.mtdChooseMic(); break;
    case 24: micTimerModel.mtdPermissionEvent(true); break;
    case 25: micTimerModel.mtdPermissionEvent(false); break;
    default: micTimerModel.mtdTick(); break;
  }
}

test('micTimerDrainAndRebind.tla.ts offline parity: mount/resume mutual exclusion, immediate-start mount clear, switchCharacter/rebind fences, and 300-step invariant sweep', async () => {
  type Entry = { id: number; at: number; fn: () => void; cancelled: boolean };
  let monoMs = 10_000;
  let nextId = 1;
  const entries: Entry[] = [];
  const clock: MicrophoneTimerClock = {
    now: () => monoMs,
    schedule: (fn, ms) => {
      const entry: Entry = { id: nextId++, at: monoMs + ms, fn, cancelled: false };
      entries.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
  };
  const pendingTimers = () => entries.filter((e) => !e.cancelled).length;
  const fired: string[] = [];
  const ctrl = createMicrophoneTimerController(clock);

  ctrl.scheduleMount(() => fired.push('stale-mount'));
  expect(pendingTimers()).toBe(1);
  expect(ctrl.scheduleResumeUntil(0, () => fired.push('immediate-resume'))).toBe(false);
  expect(pendingTimers()).toBe(0);

  expect(ctrl.scheduleResumeUntil(monoMs + 500, () => fired.push('stale-resume'))).toBe(true);
  expect(pendingTimers()).toBe(1);
  ctrl.scheduleMount(() => fired.push('fresh-mount'));
  expect(pendingTimers()).toBe(1);
  ctrl.dispose();
  expect(pendingTimers()).toBe(0);

  const defaultCtrl = createMicrophoneTimerController();
  const origPerfDesc = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  const origDateNow = Date.now;
  try {
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => Number.NaN } });
    expect(defaultCtrl.scheduleResumeUntil(100, () => {})).toBe(true);
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: undefined });
    Date.now = () => 1_000;
    expect(defaultCtrl.scheduleResumeUntil(500, () => {})).toBe(false);
    expect(defaultCtrl.scheduleResumeUntil(1_500, () => {})).toBe(true);
  } finally {
    Date.now = origDateNow;
    if (origPerfDesc) Object.defineProperty(globalThis, 'performance', origPerfDesc);
    defaultCtrl.dispose();
  }

  const armedDelays: number[] = [];
  let cancelledCount = 0;
  const restoredCtrl = createMicrophoneTimerController({
    now: () => 2_000,
    schedule: (_fn, ms) => {
      armedDelays.push(ms);
      return () => { cancelledCount += 1; };
    },
  });
  expect(restoredCtrl.scheduleResumeUntil(2_345, () => {})).toBe(true);
  expect(armedDelays).toEqual([345]);
  restoredCtrl.cancelAll();
  expect(cancelledCount).toBe(1);
  restoredCtrl.dispose();

  expect(safeWallNowMs(1_234)).toBe(1_234);
  expect(safeWallNowMs(Number.NaN)).toBe(0);
  expect(safeWallNowMs(Number.POSITIVE_INFINITY)).toBe(0);
  expect(safeWallNowMs(Number.NEGATIVE_INFINITY)).toBe(0);
  const perfDesc = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  try {
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: undefined });
    expect(safeMonoNowMs()).toBe(0);
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: {} });
    expect(safeMonoNowMs()).toBe(0);
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: 'not-a-fn' } });
    expect(safeMonoNowMs()).toBe(0);
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => -1 } });
    expect(safeMonoNowMs()).toBe(0);
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => Number.NaN } });
    expect(safeMonoNowMs()).toBe(0);
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => Number.POSITIVE_INFINITY } });
    expect(safeMonoNowMs()).toBe(0);
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => 42.5 } });
    expect(safeMonoNowMs()).toBe(42.5);
  } finally {
    if (perfDesc) Object.defineProperty(globalThis, 'performance', perfDesc);
  }

  const h = createTestVigilEventHarness();
  let timerCancels = 0;
  let stopGateCalls = 0;
  const noop = () => {};
  h.ctx.stopCaptureForGate = () => { stopGateCalls += 1; };
  const actionsCtrl = createVigilSessionActions(
    createVigilActionsContext({
      sessionId: 's-1',
      bridge: h.ctx.bridge,
      player: h.ctx.player,
      gatewayMic: h.ctx.gatewayMic,
      phaseRef: h.ctx.phaseRef,
      supportCharacterRef: h.ctx.supportCharacterRef,
      charactersRef: h.ctx.charactersRef,
      assistantText: h.ctx.assistantText,
      assistantLineIndex: h.ctx.assistantLineIndex,
      activeTurnId: h.ctx.activeTurnId,
      sessionConfirmed: h.ctx.sessionConfirmed,
      wireNoticesRef: h.ctx.wireNoticesRef,
      listeningActive: h.ctx.listeningActive,
      microphoneStarts: h.ctx.microphoneStarts,
      microphoneTimers: { current: testDouble({ cancelAll: () => { timerCancels += 1; } }) },
      microphoneResumeNotBefore: h.ctx.microphoneResumeNotBefore,
      microphoneHeldByRefusal: h.ctx.microphoneHeldByRefusal,
      autoMicEnabledRef: h.ctx.autoMicEnabledRef,
      autoResumeListeningAfterSwitch: h.ctx.autoResumeListeningAfterSwitch,
      captureGeneration: h.ctx.captureGeneration,
      now: h.ctx.now,
      autoStartListening: h.ctx.autoStartListening,
      setListening: h.ctx.setListening,
      setPhase: h.ctx.setPhase,
    }),
  );
  const epochBeforeSwitch = h.ctx.microphoneStarts.current.epoch;
  actionsCtrl.switchCharacter('vulpi-scout');
  expect(h.ctx.microphoneStarts.current.epoch).toBe(epochBeforeSwitch + 1);
  expect(timerCancels).toBe(1);
  expect(h.ctx.autoResumeListeningAfterSwitch.current).toBe(true);

  h.ctx.listeningActive.current = true;
  await dispatchVigilBridgeEvent({ type: 'audio_reset', reason: 'switch' }, h.ctx);
  expect(h.autoStarts).toEqual([]);

  await dispatchVigilBridgeEvent({ type: 'disconnected' }, h.ctx);
  expect(stopGateCalls).toBe(1);
  expect(h.ctx.autoResumeListeningAfterSwitch.current).toBe(false);

  h.ctx.microphoneHeldByRefusal.current = true;
  h.ctx.autoResumeListeningAfterSwitch.current = true;
  actionsCtrl.retireBind();
  expect(timerCancels).toBe(2);
  expect(h.ctx.microphoneHeldByRefusal.current).toBe(false);
  expect(h.ctx.autoResumeListeningAfterSwitch.current).toBe(false);

  micTimerModel.mtdReset();
  assertMicTimerTlaInvariants();
  micTimerModel.mtdMount();
  micTimerModel.mtdReady();
  micTimerModel.mtdSettleStart(true);
  micTimerModel.mtdDeviceChange(false);
  micTimerModel.mtdDeviceChange(true);
  micTimerModel.mtdResolveLatestRefresh(true);
  micTimerModel.mtdResolveStaleRefresh();
  micTimerModel.mtdAudioReset();
  micTimerModel.mtdSwitchCharacter();
  micTimerModel.mtdChooseMic();
  micTimerModel.mtdAudioReset();
  micTimerModel.mtdTick();
  micTimerModel.mtdCharacterSwitched();
  micTimerModel.mtdTick();
  micTimerModel.mtdFireResumeTimer();
  assertMicTimerTlaInvariants();
  micTimerModel.mtdPermissionEvent(true);
  assertMicTimerTlaInvariants();
  micTimerModel.mtdPermissionEvent(false);
  assertMicTimerTlaInvariants();

  micTimerModel.mtdBeginRebind();
  micTimerModel.mtdCancelGate(true);
  micTimerModel.mtdFinishRebind();
  assertMicTimerTlaInvariants();
  micTimerModel.mtdReady();
  micTimerModel.mtdNewCall();
  micTimerModel.mtdManualStart();
  micTimerModel.mtdSettleStart(true);
  assertMicTimerTlaInvariants();
  micTimerModel.mtdUnmount();
  assertMicTimerTlaInvariants();

  let seed = 0x17d20261;
  const nextRand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  micTimerModel.mtdReset();
  assertMicTimerTlaInvariants();
  for (let i = 0; i < 300; i += 1) {
    if (i > 0 && i % 60 === 0) {
      micTimerModel.mtdUnmount();
      assertMicTimerTlaInvariants();
      micTimerModel.mtdReset();
      assertMicTimerTlaInvariants();
      continue;
    }
    stepMicTimerRandom(nextRand() % 27);
    assertMicTimerTlaInvariants();
  }
  micTimerModel.mtdReset();
  assertMicTimerTlaInvariants();
});

function createTestVigilEventHarness() {
  const traces: Array<{ event: string; data?: VigilDiagnosticData }> = [];
  const autoStarts: string[] = [];
  const holds: Array<{ traceEvent: string; data: VigilDiagnosticData; status: string }> = [];
  const sfxPlayed: string[] = [];
  const wavEnqueued: Array<{ chunk: string; turnId: string; playbackId: string | undefined }> = [];
  const pcmEnqueued: Array<{ chunk: string; sampleRate: number; turnId: string; playbackId: string | undefined }> = [];
  const replyNoticeCalls: string[] = [];
  let micStops = 0;
  let playerStops = 0;
  let webPushStatus: 'subscribed' | 'failed' = 'subscribed';
  let resumeError: Error | null = null;
  let transcript: TranscriptLine[] = [];
  let assistantResponse = '';
  let liveCaption = '';
  let supportCharacter = 'vulpi-operator';
  let characters: VigilCharacterInfo[] = [
    { id: 'vulpi-operator', displayName: 'Operator', speakerName: 'Operator' },
    { id: 'vulpi-scout', displayName: 'Scout', speakerName: 'Scout' },
  ];
  let error: string | null = null;
  let phase: VigilPhase = 'idle';
  let observing: string | null = null;
  let avatarRequest: AvatarRequest | null = null;
  let wireNotices: WireNotices = initialWireNotices;
  let modelSelection: ModelSelectionState = initialModelSelection;
  let link: LinkState = INITIAL_LINK_STATE;
  let browserSttOffer: BrowserSttOffer = initialBrowserSttOffer;
  let voiceProfiles: VoiceProfiles = NO_VOICE_PROFILES;
  let panelPending = initialPanelPending;
  let toolActivityState: ToolActivityState = initialToolActivity;
  let diagnostics: VoiceDiagnosticEntry[] = [];
  let cueNotice: CueNotice | null = null;
  let notice: VigilNotice | null = null;
  let sttStatus = '';
  let avatarSendStatus: AvatarSendStatus | null = null;

  const client = createVigilClientDouble({
    trace: (event: string, data?: VigilDiagnosticData) => { traces.push({ event, data }); },
  });

  const player = testDouble<StreamingAudioPlayer>({
    stop: () => { playerStops += 1; },
    enqueueBase64Wav: async (chunk: string, turnId: string, playbackId?: string) => {
      wavEnqueued.push({ chunk, turnId, playbackId });
    },
    enqueuePcm16: async (chunk: string, sampleRate: number, turnId: string, playbackId?: string) => {
      pcmEnqueued.push({ chunk, sampleRate, turnId, playbackId });
    },
  });

  const gatewayMic = testDouble<MicrophonePcmStreamer>({
    stop: () => { micStops += 1; },
  });

  const replyCoordinator = testDouble<ReplyNoticeCoordinator>({
    onGatewayConnected: () => { replyNoticeCalls.push('connected'); },
    onWebPushKey: async (key: string) => {
      replyNoticeCalls.push(`web_push_key:${key}`);
      return {
        on: true,
        state: webPushStatus,
        capability: { status: webPushStatus === 'failed' ? 'unsupported' : 'ready' },
      };
    },
    onSessionStarted: () => { replyNoticeCalls.push('session_started'); },
    onPlaybackResumeStarted: async (turnId: string) => {
      replyNoticeCalls.push(`playback_resume:${turnId}`);
      if (resumeError) throw resumeError;
    },
  });

  const avatarSendController = createAvatarSendController((status) => { avatarSendStatus = status; });
  const listeningActive = { current: false };
  const wireNoticesRef = { current: wireNotices };

  const ctx = createVigilBridgeEventContext({
    client,
    bridge: { current: client },
    player: { current: player },
    gatewayMic: { current: gatewayMic },
    setVoiceProfiles: applyStateAction(() => voiceProfiles, (v) => { voiceProfiles = v; }),
    setPanelPending: applyStateAction(() => panelPending, (v) => { panelPending = v; }),
    setDiagnostics: applyStateAction(() => diagnostics, (v) => { diagnostics = v; }),
    setCueNotice: applyStateAction(() => cueNotice, (v) => { cueNotice = v; }),
    setAvatarRequest: applyStateAction(() => avatarRequest, (v) => { avatarRequest = v; }),
    avatarSendController: { current: avatarSendController },
    avatarNames: { current: ['wave', 'nod'] },
    avatarActionListeners: { current: new Set<(action: AvatarActionPayload) => void>() },
    setNotice: applyStateAction(() => notice, (v) => { notice = v; }),
    setToolActivityState: applyStateAction(() => toolActivityState, (v) => { toolActivityState = v; }),
    setSupportCharacter: applyStateAction(() => supportCharacter, (v) => { supportCharacter = v; }),
    setCharacters: applyStateAction(() => characters, (v) => { characters = v; }),
    charactersRef: { current: characters },
    supportCharacterRef: { current: supportCharacter },
    fallbackCharacter: 'vulpi-operator',
    sfx: { play: async (name) => { sfxPlayed.push(name); } },
    setModelSelection: applyStateAction(() => modelSelection, (v) => { modelSelection = v; }),
    setError: applyStateAction(() => error, (v) => { error = v; }),
    setTranscript: applyStateAction(() => transcript, (v) => { transcript = v; }),
    setAssistantResponse: applyStateAction(() => assistantResponse, (v) => { assistantResponse = v; }),
    setLiveCaption: applyStateAction(() => liveCaption, (v) => { liveCaption = v; }),
    phaseRef: { current: phase },
    setPhase: applyStateAction(() => phase, (v) => { phase = v; }),
    wireNoticesRef,
    setWireNotices: applyStateAction(() => wireNotices, (v) => { wireNotices = v; wireNoticesRef.current = v; }),
    setBrowserSttOffer: applyStateAction(() => browserSttOffer, (v) => { browserSttOffer = v; }),
    setSttStatus: applyStateAction(() => sttStatus, (v) => { sttStatus = v; }),
    listeningActive,
    autoStartListening: (reason) => { autoStarts.push(reason); },
    holdMicrophone: (traceEvent, data, status) => { holds.push({ traceEvent, data, status }); },
    retirePendingAvatarSend: () => avatarSendController.retirePending(),
    ensureReplyNoticeCoordinator: () => replyCoordinator,
    setObserving: applyStateAction(() => observing, (v) => { observing = v; }),
    setLink: applyStateAction(() => link, (v) => { link = v; }),
  });

  return {
    ctx,
    traces,
    autoStarts,
    holds,
    sfxPlayed,
    wavEnqueued,
    pcmEnqueued,
    replyNoticeCalls,
    avatarSendController,
      getState: () => ({
      micStops,
      playerStops,
      transcript,
      assistantResponse,
      liveCaption,
      supportCharacter,
      error,
      phase,
      observing,
      avatarRequest,
      avatarSendStatus,
      wireNotices,
      sttStatus,
      notice,
    }),
    setWebPushStatus: (status: 'subscribed' | 'failed') => { webPushStatus = status; },
    setResumeError: (err: Error | null) => { resumeError = err; },
  };
}

test('dispatchVigilBridgeEvent: audio_reset + character_switched drain suppresses duplicate start until switch completes', async () => {
  const h = createTestVigilEventHarness();
  h.ctx.listeningActive.current = true;
  h.ctx.activeTurnId.current = 'turn-old';
  h.ctx.autoResumeListeningAfterSwitch.current = true;

  await dispatchVigilBridgeEvent({ type: 'audio_reset', reason: 'character_switch' }, h.ctx);
  expect(h.ctx.activeTurnId.current).toBeNull();
  expect(h.ctx.listeningActive.current).toBe(false);
  expect(h.ctx.captureGeneration.current).toBe(1);
  expect(h.getState().micStops).toBe(1);
  expect(h.getState().playerStops).toBe(1);
  expect(h.autoStarts).toEqual([]);
  expect(h.traces.some((t) => t.event === 'audio_reset_received')).toBe(true);

  await dispatchVigilBridgeEvent(
    { type: 'character_switched', character: 'vulpi-scout', characters: [{ id: 'vulpi-scout', displayName: 'Scout', speakerName: 'Scout' }] },
    h.ctx,
  );
  expect(h.sfxPlayed).toEqual(['vigil_tune']);
  expect(h.getState().supportCharacter).toBe('vulpi-scout');
  expect(h.ctx.autoResumeListeningAfterSwitch.current).toBe(false);
  expect(h.autoStarts).toEqual(['character_switched']);

  h.ctx.listeningActive.current = true;
  await dispatchVigilBridgeEvent({ type: 'audio_reset', reason: 'barge_in' }, h.ctx);
  expect(h.autoStarts).toEqual(['character_switched', 'audio_reset']);
});

test('dispatchVigilBridgeEvent: stale audio_chunk and audio_pcm frames are rejected while active-turn frames enqueue', async () => {
  const h = createTestVigilEventHarness();
  h.ctx.activeTurnId.current = 'turn-2';

  await dispatchVigilBridgeEvent(
    { type: 'audio_chunk', turnId: 'turn-1', index: 0, text: 'old', chunk: 'AAAA', playbackId: 'pb-1' },
    h.ctx,
  );
  await dispatchVigilBridgeEvent(
    { type: 'audio_pcm', turnId: 'turn-1', index: 1, sample_rate: 24000, text: 'old', chunk: 'BBBB', playbackId: 'pb-1' },
    h.ctx,
  );
  expect(h.wavEnqueued).toEqual([]);
  expect(h.pcmEnqueued).toEqual([]);
  expect(h.traces.map((t) => t.event)).toEqual(['audio_chunk_ignored_stale', 'audio_pcm_ignored_stale']);

  await dispatchVigilBridgeEvent(
    { type: 'audio_chunk', turnId: 'turn-2', index: 0, text: 'hi', chunk: 'CCCC', playbackId: 'pb-2' },
    h.ctx,
  );
  await dispatchVigilBridgeEvent(
    { type: 'audio_pcm', turnId: 'turn-2', index: 1, sample_rate: 24000, text: 'there', chunk: 'DDDD', playbackId: 'pb-3' },
    h.ctx,
  );
  expect(h.wavEnqueued).toEqual([{ chunk: 'CCCC', turnId: 'turn-2', playbackId: 'pb-2' }]);
  expect(h.pcmEnqueued).toEqual([{ chunk: 'DDDD', sampleRate: 24000, turnId: 'turn-2', playbackId: 'pb-3' }]);
});

test('dispatchVigilBridgeEvent: avatar_action isolates throwing listeners without aborting sibling subscribers or routing', async () => {
  const h = createTestVigilEventHarness();
  h.avatarSendController.begin('wave');
  const received: AvatarActionPayload[] = [];
  h.ctx.avatarActionListeners.current.add(() => {
    throw new Error('broken live2d subscriber');
  });
  h.ctx.avatarActionListeners.current.add((action) => {
    received.push(action);
  });

  const action: AvatarActionPayload = { type: 'play_animation', animation: 'wave' };
  await dispatchVigilBridgeEvent({ type: 'avatar_action', action }, h.ctx);
  expect(received).toEqual([action]);
  expect(h.getState().avatarRequest?.clip).toBe('wave');
  expect(h.getState().avatarSendStatus?.tone).toBe('routed');
  h.avatarSendController.dispose();
});

test('dispatchVigilBridgeEvent: observe_started, observe_lagged, observed, and observe_ended project transcript and observing state', async () => {
  const h = createTestVigilEventHarness();
  await dispatchVigilBridgeEvent({ type: 'observe_started', sessionId: 'sess-remote' }, h.ctx);
  expect(h.getState().observing).toBe('sess-remote');

  await dispatchVigilBridgeEvent({ type: 'observe_lagged', sessionId: 'sess-remote', skipped: 3 }, h.ctx);
  await dispatchVigilBridgeEvent(
    {
      type: 'observed',
      sessionId: 'sess-remote',
      event: { type: 'user_transcript', text: 'check garage', final: true },
    },
    h.ctx,
  );
  await dispatchVigilBridgeEvent(
    {
      type: 'observed',
      sessionId: 'sess-remote',
      event: { type: 'turn_started', turnId: 'obs-1', character: 'vulpi-scout' },
    },
    h.ctx,
  );
  await dispatchVigilBridgeEvent(
    {
      type: 'observed',
      sessionId: 'sess-remote',
      event: { type: 'assistant_delta', turnId: 'obs-1', delta: 'Door is shut.' },
    },
    h.ctx,
  );
  await dispatchVigilBridgeEvent({ type: 'observe_ended', sessionId: 'sess-remote', reason: 'closed' }, h.ctx);

  expect(h.getState().observing).toBeNull();
  const texts = h.getState().transcript.map((line) => `${line.speaker}:${line.text}`);
  expect(texts.some((line) => line.includes('sess-remote'))).toBe(true);
  expect(texts.some((line) => line.includes('3'))).toBe(true);
  expect(texts.some((line) => line.includes('check garage'))).toBe(true);
  expect(texts.some((line) => line.includes('Scout') && line.includes('Door is shut.'))).toBe(true);
});

test('dispatchVigilBridgeEvent: reply-notice lifecycle handles ready, web_push_key, session, and playback_resume failures', async () => {
  const h = createTestVigilEventHarness();
  await dispatchVigilBridgeEvent(
    { type: 'ready', character: 'vulpi-operator', characters: [], model: 'm1' },
    h.ctx,
  );
  h.setWebPushStatus('failed');
  await dispatchVigilBridgeEvent({ type: 'web_push_key', key: 'vapid-1' }, h.ctx);
  await dispatchVigilBridgeEvent(makeSessionEvent({ sessionId: 's-1', sessionName: 'S1', model: 'm1' }), h.ctx);

  h.setResumeError(new Error('sw unavailable'));
  await dispatchVigilBridgeEvent({ type: 'playback_resume', state: 'started', turnId: 'turn-resume-9' }, h.ctx);
  await Promise.resolve();
  await Promise.resolve();

  expect(h.ctx.activeTurnId.current).toBe('turn-resume-9');
  expect(h.replyNoticeCalls).toEqual([
    'connected',
    'web_push_key:vapid-1',
    'session_started',
    'playback_resume:turn-resume-9',
  ]);
  expect(h.traces.some((t) => t.event === 'reply_notice_not_subscribed')).toBe(true);
  expect(h.traces.some((t) => t.event === 'reply_notice_not_cleared')).toBe(true);

  const tracesBefore = h.traces.length;
  h.ctx.bridge.current = undefined;
  await dispatchVigilBridgeEvent({ type: 'web_push_key', key: 'vapid-stale' }, h.ctx);
  await Promise.resolve();
  expect(h.traces.slice(tracesBefore).some((t) => t.event === 'reply_notice_not_subscribed')).toBe(false);
});

test('dispatchVigilBridgeEvent: error classification precedence (avatar > wire-notice > link-reason > refusal > in-session)', async () => {
  const h = createTestVigilEventHarness();
  h.avatarSendController.begin('wave');

  await dispatchVigilBridgeEvent(
    { type: 'error', code: 'avatar_action_refused', message: 'avatar_action_refused: unknown clip' },
    h.ctx,
  );
  expect(h.getState().avatarSendStatus?.tone).toBe('refused');
  expect(h.getState().error).toBeNull();
  expect(h.getState().phase).toBe('idle');
  expect(h.holds).toEqual([]);

  await dispatchVigilBridgeEvent(
    { type: 'error', code: 'read_fetch_failed', message: 'read_fetch_failed: unreachable', requestId: 'req-1' },
    h.ctx,
  );
  expect(h.traces.some((t) => t.event === 'wire_notice_error')).toBe(true);
  expect(h.getState().error).toBeNull();
  expect(h.getState().phase).toBe('idle');
  expect(h.holds).toEqual([]);

  await dispatchVigilBridgeEvent(
    { type: 'error', message: 'unreachable', reason: 'unreachable' },
    h.ctx,
  );
  expect(h.getState().error).toBeNull();
  expect(h.getState().phase).toBe('error');
  expect(h.holds.at(-1)).toEqual({
    traceEvent: 'gateway_mic_stopped_unlinked',
    data: { reason: 'unreachable' },
    status: 'Mic stopped: no gateway answered',
  });

  h.ctx.sessionConfirmed.current = false;
  await dispatchVigilBridgeEvent(
    { type: 'error', message: "loadout_resolution_failed: The session's settings would not load, so I couldn't connect." },
    h.ctx,
  );
  expect(h.getState().error).toBe("The session's settings would not load, so I couldn't connect.");
  expect(h.holds.at(-1)?.traceEvent).toBe('gateway_mic_stopped_refused');

  const holdCount = h.holds.length;
  h.ctx.sessionConfirmed.current = true;
  await dispatchVigilBridgeEvent(
    { type: 'error', message: 'tts_adapter_failed: disk full' },
    h.ctx,
  );
  expect(h.getState().error).toBe('tts_adapter_failed: disk full');
  expect(h.getState().phase).toBe('error');
  expect(h.holds).toHaveLength(holdCount);
  h.avatarSendController.dispose();
});

test('createVigilSessionActions: direct behavioral coverage for call, PTT, interrupt, newCall, model/voice/character switches, room, replyNotice, herdr, dictation, and retireBind', async () => {
  const answers: string[] = [];
  const traces: string[] = [];
  const logEvents: string[] = [];
  const autoStarts: string[] = [];
  const startCalls: boolean[] = [];
  const bridgeCalls: string[] = [];
  let micStops = 0;
  let playerStops = 0;
  let timerCancels = 0;
  let connected = true;
  let pttActive = false;
  let micFault = '';
  let sttStatus = 'PTT idle';
  let liveCaption = 'partial';
  let assistantResponse = 'old';
  let room = '';
  let replyNoticeOn = false;
  let replyNoticeState: 'off' | 'waiting' | 'on' | 'blocked' = 'off';
  let replyAllowed = true;
  let bindGeneration = 0;
  let showStatus = true;
  let switchModelOk = true;
  let switchVoiceOk = true;
  let notice: VigilNotice | null = { id: 7, kind: 'radio', tone: 'info', text: 'Run?', action: 'run_as_turn' };
  let modelSelection: ModelSelectionState = initialModelSelection;
  let transcript: TranscriptLine[] = [];
  let herdrFocus: { challengeId: string; paneId: string; expiresAtMs: number } | null = {
    challengeId: 'f1',
    paneId: 'p1',
    expiresAtMs: Date.now() + 5_000,
  };
  let herdrCmd: { challengeId: string; command: string; expiresAtMs: number } | null = {
    challengeId: 'c1',
    command: 'ls',
    expiresAtMs: Date.now() + 5_000,
  };
  const listeningActive = { current: false };
  const autoMicEnabledRef = { current: true };
  const autoResumeListeningAfterSwitch = { current: false };
  const microphoneHeldByRefusal = { current: false };
  const activeTurnId: { current: string | null } = { current: 'turn-1' };
  const captureGeneration = { current: 0 };
  const motionPlan = { current: false };
  const phaseRef: { current: VigilPhase } = { current: 'listening' };
  const wireNoticesRef = { current: initialWireNotices };
  const coordinator = new MicrophoneStartCoordinator();

  const client = testDouble<RustVoiceGatewayClient>({
    trace: (ev: string) => { traces.push(ev); },
    call: () => { bridgeCalls.push('call'); },
    interrupt: () => { bridgeCalls.push('interrupt'); },
    newSession: () => { bridgeCalls.push('newSession'); },
    switchPersonaVoice: (persona: string, voice: string) => {
      bridgeCalls.push(`voice:${persona}:${voice}`);
      return switchVoiceOk;
    },
    switchModel: (model: string) => {
      bridgeCalls.push(`model:${model}`);
      return switchModelOk;
    },
    switchCharacter: (character: string) => { bridgeCalls.push(`char:${character}`); },
    tapChip: (id: number, action: string) => { bridgeCalls.push(`tap:${id}:${action}`); return true; },
    setMotionPlan: (on: boolean) => { bridgeCalls.push(`motion:${on}`); },
    confirmHerdrPaneFocus: (_c, approved: boolean) => { bridgeCalls.push(`focus:${approved}`); return true; },
    confirmHerdrCommand: (_c, approved: boolean) => { bridgeCalls.push(`cmd:${approved}`); return true; },
    sendClientStt: (text: string) => { bridgeCalls.push(`client_stt:${text}`); return true; },
    sendBrowserDictation: (text: string) => { bridgeCalls.push(`dictation:${text}`); return 'sent'; },
  });

  const ctx = createVigilActionsContext({
    get connected() { return connected; },
    get micFault() { return micFault; },
    get pttActive() { return pttActive; },
    get room() { return room; },
    get replyNoticeOn() { return replyNoticeOn; },
    get notice() { return notice; },
    voiceProfiles: { currentPersona: 'operator', currentVoice: 'v1', voices: [] },
    get herdrFocusChallenge() { return herdrFocus; },
    get herdrCommandChallenge() { return herdrCmd; },
    bridge: { current: client },
    player: { current: testDouble<StreamingAudioPlayer>({ stop: () => { playerStops += 1; } }) },
    gatewayMic: { current: testDouble<MicrophonePcmStreamer>({ stop: () => { micStops += 1; } }) },
    phaseRef,
    charactersRef: { current: [{ id: 'operator', displayName: 'Operator', speakerName: 'Operator' }] },
    assistantText: { current: 'hi' },
    assistantLineIndex: { current: 0 },
    activeTurnId,
    motionPlan,
    wireNoticesRef,
    listeningActive,
    microphoneStarts: { current: coordinator },
    microphoneTimers: { current: testDouble({ cancelAll: () => { timerCancels += 1; } }) },
    microphoneHeldByRefusal,
    autoMicEnabledRef,
    autoResumeListeningAfterSwitch,
    captureGeneration,
    answer: (text: string) => { answers.push(text); },
    logTurn: (input) => { logEvents.push(input.type); },
    ensureReplyNoticeCoordinator: () =>
      testDouble<ReplyNoticeCoordinator>({
        setEnabled: async (on: boolean) => ({
          on: on ? replyAllowed : false,
          state: on ? (replyAllowed ? 'waiting' : 'blocked') : 'off',
          capability: { status: replyAllowed ? 'ready' : 'denied' },
        }),
      }),
    startListening: async (manual = false) => { startCalls.push(manual); },
    autoStartListening: (reason: string) => { autoStarts.push(reason); },
    setPttActive: applyStateAction(() => pttActive, (v) => { pttActive = v; }),
    setSttStatus: applyStateAction(() => sttStatus, (v) => { sttStatus = v; }),
    setLiveCaption: applyStateAction(() => liveCaption, (v) => { liveCaption = v; }),
    setAssistantResponse: applyStateAction(() => assistantResponse, (v) => { assistantResponse = v; }),
    setConnected: applyStateAction(() => connected, (v) => { connected = v; }),
    setNotice: applyStateAction(() => notice, (v) => { notice = v; }),
    setHerdrFocusChallenge: applyStateAction(() => herdrFocus, (v) => { herdrFocus = v; }),
    setHerdrCommandChallenge: applyStateAction(() => herdrCmd, (v) => { herdrCmd = v; }),
    setModelSelection: applyStateAction(() => modelSelection, (v) => { modelSelection = v; }),
    setTranscript: applyStateAction(() => transcript, (v) => { transcript = v; }),
    setRoom: applyStateAction(() => room, (v) => { room = v; }),
    setReplyNoticeState: applyStateAction(() => replyNoticeState, (v) => { replyNoticeState = v; }),
    setReplyNoticeOn: applyStateAction(() => replyNoticeOn, (v) => { replyNoticeOn = v; }),
    setBindGeneration: applyStateAction(() => bindGeneration, (v) => { bindGeneration = v; }),
    setShowStatus: applyStateAction(() => showStatus, (v) => { showStatus = v; }),
  });

  const actions = createVigilSessionActions(ctx);

  wireNoticesRef.current = {
    ...initialWireNotices,
    sttFault: { code: 'stt_unavailable', message: 'STT down', until: 0 },
  };
  await actions.startPushToTalk();
  expect(startCalls).toEqual([]);
  expect(answers.at(-1)).toBe(sttFaultBlockLine(wireNoticesRef.current.sttFault));
  wireNoticesRef.current = initialWireNotices;
  await actions.startPushToTalk();
  expect(startCalls).toEqual([true]);

  pttActive = true;
  listeningActive.current = true;
  actions.stopTalking();
  expect(pttActive).toBe(false);
  expect(listeningActive.current).toBe(false);
  expect(sttStatus).toBe('PTT released; finalizing transcript');
  expect(micStops).toBe(1);
  actions.stopTalking();
  expect(answers.at(-1)).toBe(NOTHING_TO_SEND);

  pttActive = true;
  listeningActive.current = true;
  const cancelsBeforeModel = timerCancels;
  actions.switchModel('qwen-next');
  expect(pttActive).toBe(false);
  expect(timerCancels).toBeGreaterThan(cancelsBeforeModel);
  expect(assistantResponse).toBe('Switching model...');
  expect(modelSelection.pending).toBe('qwen-next');
  expect(autoStarts.at(-1)).toBe('switch_model');

  switchModelOk = false;
  actions.switchModel('offline-model');
  expect(transcript.at(-1)?.text).toContain('model switch was not sent');
  switchModelOk = true;

  expect(actions.switchVoice('v1')).toBe(false);
  expect(actions.switchVoice('')).toBe(false);
  expect(actions.switchVoice('v2')).toBe(true);
  expect(bridgeCalls).toContain('voice:operator:v2');
  expect(autoStarts.at(-1)).toBe('switch_voice');

  phaseRef.current = 'listening';
  actions.switchCharacter('scout');
  expect(autoResumeListeningAfterSwitch.current).toBe(true);
  expect(bridgeCalls).toContain('char:scout');

  actions.newCall();
  expect(autoResumeListeningAfterSwitch.current).toBe(false);
  expect(bridgeCalls).toContain('newSession');
  expect(autoStarts.at(-1)).toBe('new_call');
  connected = false;
  actions.newCall();
  expect(answers.at(-1)).toBe(REDIAL);
  connected = true;

  actions.interrupt();
  expect(logEvents).toContain('interrupt_sent');
  connected = false;
  actions.interrupt();
  expect(answers.at(-1)).toBe(noLinkLine('interrupt'));
  connected = true;

  expect(actions.tapNotice()).toBe(true);
  expect(notice?.action).toBeUndefined();
  expect(actions.tapNotice()).toBe(false);
  actions.setMotionPlan(true);
  expect(motionPlan.current).toBe(true);
  actions.toggleStatus();
  expect(showStatus).toBe(false);
  actions.decideHerdrFocus(true);
  expect(herdrFocus).toBeNull();
  actions.decideHerdrCommand(false);
  expect(herdrCmd).toBeNull();
  expect(actions.sendBrowserDictation('hello')).toBe('sent');
  expect(bridgeCalls).toContain('dictation:hello');
  ctx.clientStt = true;
  expect(actions.sendBrowserDictation('spoken')).toBe('sent');
  expect(bridgeCalls).toContain('client_stt:spoken');

  expect(actions.applyRoom('')).toBe(false);
  expect(actions.applyRoom('kitchen')).toBe(true);
  expect(room).toBe('kitchen');
  actions.reconnect();
  expect(bindGeneration).toBe(1);
  replyAllowed = false;
  await actions.setReplyNotice(true);
  expect(replyNoticeOn).toBe(false);
  expect(replyNoticeState).toBe('blocked');
  replyAllowed = true;
  await actions.setReplyNotice(true);
  expect(replyNoticeOn).toBe(true);
  expect(replyNoticeState).toBe('waiting');
  expect(traces.length).toBeGreaterThan(0);
  expect(playerStops).toBeGreaterThan(0);
});

test('createVigilMicController: direct behavioral coverage for startListening, autoStartListening, chooseMic, toggleAutoMic, holdMicrophone, and refreshMicDevices', async () => {
  const traces: string[] = [];
  const answers: string[] = [];
  const saved = new Map<string, string>();
  let micStops = 0;
  let startCount = 0;
  let sttStatus = 'PTT idle';
  let micFault = '';
  let micCaptureError: string | null = null;
  let inputLevel = 0.5;
  let autoMicEnabled = true;
  let pttActive = false;
  let micDevices: Array<{ deviceId: string; label: string; kind: string }> = [];
  let micChoice = { deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false };
  const listeningActive = { current: false };
  const autoMicEnabledRef = { current: true };
  const pttActiveRef = { current: false };
  const micFaultRef = { current: '' };
  const micStartFaultRef = { current: '' };
  const micPermissionRef = { current: 'granted' };
  const micDevicesRef = { current: micDevices };
  const micDevicesEnumeratedRef = { current: true };
  const micChoiceRef = { current: micChoice };
  const captureGeneration = { current: 0 };
  const microphoneResumeNotBefore = { current: 0 };
  const microphoneHeldByRefusal = { current: false };
  const wireNoticesRef = { current: initialWireNotices };
  const connectedRef = { current: true };
  const phaseRef: { current: VigilPhase } = { current: 'idle' };
  let monoMs = 1_000;
  let scheduledResume: (() => void) | null = null;
  const timers = createMicrophoneTimerController({
    now: () => monoMs,
    schedule: (fn) => {
      scheduledResume = fn;
      return () => {
        if (scheduledResume === fn) scheduledResume = null;
      };
    },
  });

  const setMicFault = createTestMicFault(micFaultRef, (v) => {
    micFault = v;
    micStartFaultRef.current = v;
  });

  let listedDevices: Array<{ deviceId: string; label: string; kind: string }> = [
    { deviceId: 'mic-a', label: 'Desk Mic', kind: 'audioinput' },
    { deviceId: 'spk-1', label: 'Speaker', kind: 'audiooutput' },
  ];

  const ctx = createVigilMicContext({
    deps: {
      bridge: { current: createVigilClientDouble({ trace: (ev: string) => { traces.push(ev); } }) },
      phaseRef,
      wireNoticesRef,
      connectedRef,
      answer: (text: string) => { answers.push(text); },
    },
    autoMicEnabledRef,
    pttActiveRef,
    listeningActive,
    gatewayMic: { current: testDouble<MicrophonePcmStreamer>({ stop: () => { micStops += 1; } }) },
    microphoneResumeNotBefore,
    microphoneHeldByRefusal,
    captureGeneration,
    micChoiceRef,
    micDevicesRef,
    micDevicesEnumeratedRef,
    micStartFaultRef,
    micFaultRef,
    micPermissionRef,
    microphoneTimers: { current: timers },
    setAutoMicEnabled: applyStateAction(() => autoMicEnabled, (v) => { autoMicEnabled = v; autoMicEnabledRef.current = v; }),
    setInputLevel: applyStateAction(() => inputLevel, (v) => { inputLevel = v; }),
    setMicCaptureError: applyStateAction(() => micCaptureError, (v) => { micCaptureError = v; }),
    setSttStatus: applyStateAction(() => sttStatus, (v) => { sttStatus = v; }),
    setPttActive: applyStateAction(() => pttActive, (v) => { pttActive = v; pttActiveRef.current = v; }),
    setMicChoice: applyStateAction(() => micChoice, (v) => { micChoice = v; micChoiceRef.current = v; }),
    setMicDevices: applyStateAction(() => micDevices, (v) => { micDevices = v; micDevicesRef.current = v; }),
    setMicFault,
    startCapture: async () => {
      startCount += 1;
      return true;
    },
    enumerateDevices: async () => listedDevices,
    storage: testDouble<Storage>({
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: (k: string, v: string) => { saved.set(k, v); },
    }),
  });

  const mic = createVigilMicController(ctx);

  await mic.refreshMicDevices();
  expect(micDevices).toEqual([{ deviceId: 'mic-a', label: 'Desk Mic', kind: 'audioinput' }]);
  const staleGen = captureGeneration.current;
  captureGeneration.current += 1;
  listedDevices = [{ deviceId: 'mic-stale', label: 'Stale', kind: 'audioinput' }];
  await mic.refreshMicDevices(staleGen);
  expect(micDevices).toEqual([{ deviceId: 'mic-a', label: 'Desk Mic', kind: 'audioinput' }]);

  listeningActive.current = true;
  mic.chooseMic({ deviceId: 'mic-unknown', deviceLabel: 'Ghost', inputChannel: 1, rawCapture: false });
  expect(micChoice.deviceId).toBe('');
  expect(micStops).toBe(0);

  mic.chooseMic({ deviceId: 'mic-a', deviceLabel: 'Desk Mic', inputChannel: 1, rawCapture: true });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(micChoice.deviceId).toBe('mic-a');
  expect(inputLevel).toBe(0);
  expect(micStops).toBe(1);
  expect(saved.size).toBe(1);
  expect(traces).toContain('ui_mic_choice_changed');
  expect(traces).toContain('auto_mic_start');
  expect(startCount).toBe(1);

  mic.toggleAutoMic();
  expect(autoMicEnabled).toBe(false);
  expect(listeningActive.current).toBe(false);
  expect(sttStatus).toBe('Automatic microphone disabled');

  microphoneResumeNotBefore.current = monoMs + 400;
  mic.toggleAutoMic();
  expect(autoMicEnabled).toBe(true);
  expect(scheduledResume).not.toBeNull();
  expect(startCount).toBe(1);
  monoMs += 400;
  scheduledResume!();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(startCount).toBe(2);

  mic.holdMicrophone('gateway_mic_stopped_refused', { code: 'refused' }, 'Held by refusal');
  expect(microphoneHeldByRefusal.current).toBe(true);
  expect(listeningActive.current).toBe(false);
  expect(sttStatus).toBe('Held by refusal');
  await mic.startListening(false);
  expect(startCount).toBe(2);

  microphoneHeldByRefusal.current = false;
  micPermissionRef.current = 'denied';
  listeningActive.current = true;
  mic.chooseMic({ deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false });
  expect(micFault).toBe(MIC_BLOCKED);
  expect(startCount).toBe(2);
  expect(answers).toEqual([]);
  timers.dispose();
});

test('createReplyNoticeLifecycleController & createReplyNoticeCoordinator harden rehydrate, SW message, capability revocation, and rebind/unmount races', async () => {
  let perm: 'granted' | 'denied' = 'granted';
  const env = {
    isSecureContext: true,
    protocol: 'https:',
    hostname: 'vigil.example.test',
    userAgent: 'Mozilla/5.0 Chrome/131.0.0.0',
    hasServiceWorker: true,
    hasPushManager: true,
    hasNotification: true,
    get notificationPermission() {
      return perm;
    },
  };
  let releaseSub!: (sub: { endpoint: string } | null) => void;
  const store = new Map<string, string>([[REPLY_NOTICE_KEY, '1']]);
  const storage = testDouble<Storage>({
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
  });
  let registeredEndpoints: Array<string | null> = [];
  const stateHistory: string[] = [];
  const coord = createReplyNoticeCoordinator({
    storage,
    environment: env,
    readExistingSubscription: () => new Promise((resolve) => { releaseSub = resolve; }),
    registerWebPush: (ep) => {
      registeredEndpoints.push(ep);
      return true;
    },
    onStateChange: (snap) => stateHistory.push(snap.state),
  });
  const pendingRehydrate = coord.rehydrate();
  perm = 'denied';
  releaseSub({ endpoint: 'https://push.example/ep-1' });
  const revokedSnap = await pendingRehydrate;
  expect(revokedSnap.state).toBe('blocked');
  expect(revokedSnap.endpoint).toBeNull();
  expect(registeredEndpoints).toEqual([]);

  perm = 'granted';
  let releaseSub2!: (sub: { endpoint: string } | null) => void;
  const coord2 = createReplyNoticeCoordinator({
    storage,
    environment: env,
    readExistingSubscription: () => new Promise((resolve) => { releaseSub2 = resolve; }),
    registerWebPush: () => false,
  });
  const pending2 = coord2.rehydrate();
  expect(coord2.onSessionStarted().state).toBe('gateway_off');
  releaseSub2(null);
  expect((await pending2).state).toBe('gateway_off');

  coord2.dispose();
  let setEnabledCalls = 0;
  const disposedCoord = createReplyNoticeCoordinator({
    storage,
    environment: env,
    readExistingSubscription: async () => {
      setEnabledCalls += 1;
      return { endpoint: 'https://push.example/late' };
    },
    requestPermission: async () => {
      setEnabledCalls += 1;
      return 'granted';
    },
    registerWebPush: () => {
      setEnabledCalls += 1;
      return true;
    },
  });
  disposedCoord.dispose();
  await disposedCoord.rehydrate();
  await disposedCoord.setEnabled(false);
  await disposedCoord.setEnabled(true);
  expect(setEnabledCalls).toBe(0);

  const listeners = new Set<(event: MessageEvent) => void>();
  let throwOnRemove = false;
  const sw: ServiceWorkerMessageSource = {
    addEventListener: (_type, listener) => { listeners.add(listener); },
    removeEventListener: (_type, listener) => {
      listeners.delete(listener);
      if (throwOnRemove) throw new Error('sw remove failed');
    },
  };
  const resumes: Array<{ id: number; turnId: string | null }> = [];
  const disposedIds: number[] = [];
  let createdCount = 0;
  const coordinatorRef: { current: ReplyNoticeCoordinator | null } = { current: null };
  const ensureCoordinator = () => {
    if (!coordinatorRef.current) {
      const id = ++createdCount;
      const inner = createReplyNoticeCoordinator({
        storage,
        environment: env,
        readExistingSubscription: async () => {
          throw new Error('sw registration unavailable');
        },
        clearNotices: async () => 0,
        onResumeReplies: ({ turnId }) => resumes.push({ id, turnId }),
      });
      coordinatorRef.current = {
        ...inner,
        dispose: () => {
          disposedIds.push(id);
          inner.dispose();
        },
      };
    }
    return coordinatorRef.current;
  };

  const lifecycle = createReplyNoticeLifecycleController(ensureCoordinator, coordinatorRef, sw);
  lifecycle.start();
  expect(listeners.size).toBe(1);
  const firstListener = Array.from(listeners)[0]!;

  const hostileEvent = testDouble<MessageEvent>({
    get data() {
      throw new Error('poisoned sw data');
    },
  });
  expect(() => firstListener(hostileEvent)).not.toThrow();
  firstListener(testDouble<MessageEvent>({ data: { type: 'other_message' } }));
  firstListener(testDouble<MessageEvent>({ data: { type: 'reply_notice_click', turnId: 'turn-1' } }));
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(resumes).toEqual([{ id: 1, turnId: 'turn-1' }]);

  lifecycle.rebind();
  expect(disposedIds).toEqual([1]);
  expect(listeners.size).toBe(1);
  const secondListener = Array.from(listeners)[0]!;
  expect(secondListener).not.toBe(firstListener);
  firstListener(testDouble<MessageEvent>({ data: { type: 'reply_notice_click', turnId: 'stale-turn' } }));
  secondListener(testDouble<MessageEvent>({ data: { type: 'reply_notice_click', turnId: 'turn-2' } }));
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(resumes).toEqual([
    { id: 1, turnId: 'turn-1' },
    { id: 2, turnId: 'turn-2' },
  ]);

  throwOnRemove = true;
  expect(() => lifecycle.dispose()).not.toThrow();
  expect(disposedIds).toEqual([1, 2]);
  expect(coordinatorRef.current).toBeNull();
  secondListener(testDouble<MessageEvent>({ data: { type: 'reply_notice_click', turnId: 'after-dispose' } }));
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(resumes).toHaveLength(2);
});

test('createPlaybackLevelSamplerController fences stale ticks across player swap, missing player, bindGeneration, throwing getters, and dispose', () => {
  const levels: number[] = [];
  const mouths: MouthReading[] = [];
  type IntervalEntry = { id: number; fn: () => void; ms: number; cleared: boolean };
  const intervals: IntervalEntry[] = [];
  const clock = {
    setInterval: (fn: () => void, ms: number): IntervalEntry => {
      const entry: IntervalEntry = { id: intervals.length + 1, fn, ms, cleared: false };
      intervals.push(entry);
      return entry;
    },
    clearInterval: (handle: IntervalEntry) => {
      handle.cleared = true;
    },
  };

  const openMouth: MouthReading = { open: 0.8, wide: 0.4, round: 0.2 };
  const softMouth: MouthReading = { open: 0.3, wide: 0.2, round: 0.1 };
  let p1Level = 0.75;
  const player1 = {
    getLevel: () => p1Level,
    getMouth: () => openMouth,
  };
  const player2 = {
    getLevel: () => 0.25,
    getMouth: () => softMouth,
  };

  const sampler = createPlaybackLevelSamplerController(
    (level) => levels.push(level),
    (mouth) => mouths.push(mouth),
    clock,
  );

  sampler.sync(true, player1, 1);
  expect(levels).toEqual([0.75]);
  expect(mouths).toEqual([openMouth]);
  expect(intervals).toHaveLength(1);
  expect(intervals[0]!.ms).toBe(PLAYBACK_LEVEL_SAMPLE_MS);

  sampler.sync(true, player1, 1);
  expect(intervals).toHaveLength(1);

  sampler.sync(true, player2, 2);
  expect(intervals[0]!.cleared).toBe(true);
  expect(intervals).toHaveLength(2);
  expect(levels.at(-1)).toBe(0.25);
  expect(mouths.at(-1)).toEqual(softMouth);

  p1Level = 0.99;
  intervals[0]!.fn();
  expect(levels.at(-1)).toBe(0.25);
  expect(mouths.at(-1)).toEqual(softMouth);

  sampler.sync(true, undefined, 3);
  expect(intervals[1]!.cleared).toBe(true);
  expect(levels.at(-1)).toBe(0);
  expect(mouths.at(-1)).toEqual(CLOSED_MOUTH);

  const hostilePlayer = {
    getLevel: () => { throw new Error('closed AudioContext'); },
    getMouth: () => { throw new Error('closed AudioContext'); },
  };
  sampler.sync(true, hostilePlayer, 4);
  expect(levels.at(-1)).toBe(0);
  expect(mouths.at(-1)).toEqual(CLOSED_MOUTH);
  const nanPlayer = { getLevel: () => Number.NaN, getMouth: () => null };
  sampler.sync(true, nanPlayer, 5);
  expect(levels.at(-1)).toBe(0);
  expect(mouths.at(-1)).toEqual(CLOSED_MOUTH);

  const countBeforeDispose = levels.length;
  sampler.dispose();
  expect(intervals.every((entry) => entry.cleared)).toBe(true);
  intervals.at(-1)!.fn();
  sampler.sync(true, player1, 6);
  expect(levels).toHaveLength(countBeforeDispose);

  const reentrantIntervals: IntervalEntry[] = [];
  let reentrantSampler!: ReturnType<typeof createPlaybackLevelSamplerController>;
  reentrantSampler = createPlaybackLevelSamplerController(
    () => { reentrantSampler.dispose(); },
    () => {},
    {
      setInterval: (fn, ms): IntervalEntry => {
        const entry = { id: reentrantIntervals.length + 1, fn, ms, cleared: false };
        reentrantIntervals.push(entry);
        return entry;
      },
      clearInterval: (handle: IntervalEntry) => { handle.cleared = true; },
    },
  );
  reentrantSampler.sync(true, player1, 1);
  expect(reentrantIntervals).toHaveLength(0);
});

test('gatewaySignals enforces own-property reads and skips sparse state.chips holes without prototype leakage', () => {
  Object.defineProperty(Object.prototype, 'action', {
    value: 'run_as_turn',
    configurable: true,
    writable: true,
  });
  Object.defineProperty(Object.prototype, 'sessionConfirmed', {
    value: true,
    configurable: true,
    writable: true,
  });
  try {
    const notice = noticeFromChip({ id: 4, kind: 'radio', text_key: 'roger', tone: 'ok', seq: 1 });
    expect(notice).toEqual({ id: 4, kind: 'radio', tone: 'ok', text: 'Roger.' });
    expect(Object.hasOwn(notice!, 'action')).toBe(false);
    expect(vigilRefusal('tts_adapter_failed: disk full', {}).stopMicrophone).toBe(true);
  } finally {
    Reflect.deleteProperty(Object.prototype, 'action');
    Reflect.deleteProperty(Object.prototype, 'sessionConfirmed');
  }

  const sparseChips: unknown[] = [];
  sparseChips[2] = chip({ id: 21, kind: 'radio', text_key: 'roger', tone: 'ok', seq: 3 });
  expect(reduceVigilNotice(null, { type: 'state', state: { chips: sparseChips } })?.id).toBe(21);
  expect(reduceVigilNotice(null, Object.create({ type: 'chip', chip: chip({ id: 22 }) }))).toBeNull();
});
