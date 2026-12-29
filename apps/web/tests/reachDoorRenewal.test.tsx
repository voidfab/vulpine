import { describe, expect, test } from 'bun:test';
import { Effect, Result } from 'effect';
import { initialLinkClockAnchor } from '@voidfab/vulpine-voice-ui-state';
import {
  decodeMediaFrame,
  MEDIA_KIND_MIC,
  MEDIA_KIND_REPLY,
  pinsStatement,
  type Bytes,
  type DoorPins,
} from '@voidfab/vulpine-voice-client/reach/doorWire';
import type { DoorRecord } from '@voidfab/vulpine-voice-client/reach/door';
import {
  acceptRenewedPins,
  canAttemptRenewal,
  createDoorPinRenewalCoordinator,
  DEFAULT_RENEWAL_COOLDOWN_MS,
  DoorVoiceBridge,
  evaluatePinRenewal,
  OPUS_LOOKAHEAD_SAMPLES,
  parsePinsFileSync,
  pinsFileToWire,
  ReplyLookaheadTrimmer,
  ROTATION_INTERVAL_SECONDS,
  selectVigilVoiceTransport,
  verifyPinsFile,
  VOICE_FRAME_SAMPLES,
  type DoorVoiceSessionLike,
} from '../src/session/reachDoorRenewal';

const BASE_TIME = 1_764_000_000;

function filled(byte: number, length: number): Bytes {
  return new Uint8Array(length).fill(byte);
}

async function makeGatewayIdentity() {
  const generated = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  if (!('privateKey' in generated && 'publicKey' in generated)) {
    throw new Error('expected Ed25519 CryptoKeyPair');
  }
  const gateway = new Uint8Array(await crypto.subtle.exportKey('raw', generated.publicKey));
  return { pair: generated, gateway };
}

async function signPins(pair: CryptoKeyPair, pins: DoorPins) {
  const statement = pinsStatement(pins);
  if (statement === null) throw new Error('invalid pins fixture');
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, pair.privateKey, statement));
  return pinsFileToWire(pins, signature);
}

function makeRecord(gateway: Bytes, pins: DoorPins['pins'], port = 28844): DoorRecord {
  return {
    label: 'laptop',
    pins: { gateway, port, pins },
    hosts: ['192.0.2.10', 'localhost'],
    rtcPort: 28845,
    passkey: null,
    relay: null,
  };
}

describe('reach door pin renewal & Vigil voice bridge', () => {
  test('evaluates fresh, due, urgent, expired, and unpaired pin schedules', () => {
    const gateway = filled(1, 32);
    const twoPins = [
      { sha256: filled(2, 32), notAfter: BASE_TIME + 6 * 86_400 },
      { sha256: filled(3, 32), notAfter: BASE_TIME + 13 * 86_400 },
    ];
    const record = makeRecord(gateway, twoPins);

    expect(evaluatePinRenewal(null, BASE_TIME).status).toBe('unpaired');

    const fresh = evaluatePinRenewal(record, BASE_TIME);
    expect(fresh.status).toBe('fresh');
    expect(fresh.needsRenewal).toBe(false);
    expect(fresh.validPinCount).toBe(2);
    expect(fresh.message).toBeNull();

    const dueRotated = evaluatePinRenewal(record, BASE_TIME + ROTATION_INTERVAL_SECONDS);
    expect(dueRotated.status).toBe('due');
    expect(dueRotated.needsRenewal).toBe(true);
    expect(dueRotated.validPinCount).toBe(1);

    const urgent = evaluatePinRenewal(record, BASE_TIME + 12 * 86_400);
    expect(urgent.status).toBe('urgent');
    expect(urgent.needsRenewal).toBe(true);
    expect(urgent.requiresManualLink).toBe(false);

    const expired = evaluatePinRenewal(record, BASE_TIME + 13 * 86_400);
    expect(expired.status).toBe('expired');
    expect(expired.needsRenewal).toBe(false);
    expect(expired.requiresManualLink).toBe(true);
  });

  test('verifies real Ed25519 pins signatures and rejects tampered, mismatched, or stale pins', async () => {
    const gatewayOne = await makeGatewayIdentity();
    const gw2 = await makeGatewayIdentity();

    const currentPins = {
      gateway: gatewayOne.gateway,
      port: 28844,
      pins: [
        { sha256: filled(0x10, 32), notAfter: BASE_TIME + 5 * 86_400 },
        { sha256: filled(0x20, 32), notAfter: BASE_TIME + 12 * 86_400 },
      ],
    };
    const nextPins = {
      gateway: gatewayOne.gateway,
      port: 28844,
      pins: [
        { sha256: filled(0x20, 32), notAfter: BASE_TIME + 12 * 86_400 },
        { sha256: filled(0x30, 32), notAfter: BASE_TIME + 19 * 86_400 },
      ],
    };

    const record = makeRecord(gatewayOne.gateway, currentPins.pins);
    const signedNext = await signPins(gatewayOne.pair, nextPins);

    const accepted = await Effect.runPromise(
      acceptRenewedPins(record, signedNext, { nowSeconds: BASE_TIME + 6 * 86_400 }),
    );
    expect(accepted.renewed).toBe(true);
    expect(accepted.record.pins.pins).toEqual(nextPins.pins);

    const idempotent = await Effect.runPromise(
      acceptRenewedPins(accepted.record, signedNext, { nowSeconds: BASE_TIME + 6 * 86_400 }),
    );
    expect(idempotent.renewed).toBe(false);

    const tampered = { ...signedNext, port: 29999 };
    const tamperedExit = await Effect.runPromise(
      Effect.result(verifyPinsFile(parsePinsFileSync(tampered), gatewayOne.gateway)),
    );
    expect(Result.isFailure(tamperedExit)).toBe(true);
    if (Result.isFailure(tamperedExit)) {
      expect(tamperedExit.failure.code).toBe('invalid_signature');
    }

    const otherSigned = await signPins(gw2.pair, { ...nextPins, gateway: gw2.gateway });
    const mismatchExit = await Effect.runPromise(
      Effect.result(acceptRenewedPins(record, otherSigned, { nowSeconds: BASE_TIME + 6 * 86_400 })),
    );
    expect(Result.isFailure(mismatchExit)).toBe(true);
    if (Result.isFailure(mismatchExit)) {
      expect(mismatchExit.failure.code).toBe('gateway_mismatch');
    }

    const olderPins = {
      gateway: gatewayOne.gateway,
      port: 28844,
      pins: [{ sha256: filled(0x05, 32), notAfter: BASE_TIME + 8 * 86_400 }],
    };
    const signedOlder = await signPins(gatewayOne.pair, olderPins);
    const staleExit = await Effect.runPromise(
      Effect.result(acceptRenewedPins(record, signedOlder, { nowSeconds: BASE_TIME + 6 * 86_400 })),
    );
    expect(Result.isFailure(staleExit)).toBe(true);
    if (Result.isFailure(staleExit)) {
      expect(staleExit.failure.code).toBe('stale_pins');
    }
  });

  test('coordinator renews pins when due, enforces cooldown on failure, and deduplicates in-flight checks', async () => {
    const gw = await makeGatewayIdentity();
    let clockSeconds = BASE_TIME + ROTATION_INTERVAL_SECONDS;
    let clockMs = 1_000_000;
    let stored: DoorRecord | null = makeRecord(gw.gateway, [
      { sha256: filled(0x11, 32), notAfter: BASE_TIME + 6 * 86_400 },
      { sha256: filled(0x22, 32), notAfter: BASE_TIME + 13 * 86_400 },
    ]);

    const rotatedWire = await signPins(gw.pair, {
      gateway: gw.gateway,
      port: 28844,
      pins: [
        { sha256: filled(0x22, 32), notAfter: BASE_TIME + 13 * 86_400 },
        { sha256: filled(0x33, 32), notAfter: BASE_TIME + 20 * 86_400 },
      ],
    });

    let fetchCount = 0;
    let shouldFailFetch = true;
    const coordinator = createDoorPinRenewalCoordinator({
      readRecord: async () => stored,
      persistRecord: async (next) => {
        stored = next;
      },
      fetchPins: async () => {
        fetchCount += 1;
        if (shouldFailFetch) throw new Error('network down');
        return rotatedWire;
      },
      nowSeconds: () => clockSeconds,
      nowMs: () => clockMs,
    });

    const failed = await coordinator.checkAndRenew();
    expect(failed.phase).toBe('failed');
    expect(failed.lastError?.code).toBe('fetch_failed');
    expect(fetchCount).toBe(1);
    expect(canAttemptRenewal(failed.lastAttemptAtMs, clockMs + 60_000)).toBe(false);

    clockMs += 60_000;
    await coordinator.checkAndRenew();
    expect(fetchCount).toBe(1);

    shouldFailFetch = false;
    clockMs += DEFAULT_RENEWAL_COOLDOWN_MS;
    const [first, second] = await Promise.all([
      coordinator.checkAndRenew(),
      coordinator.checkAndRenew(),
    ]);
    expect(fetchCount).toBe(2);
    expect(first.phase).toBe('renewed');
    expect(second.phase).toBe('renewed');
    expect(first.renewalCount).toBe(1);
    expect(first.assessment.status).toBe('fresh');
    expect(stored?.pins.pins[1]?.notAfter).toBe(BASE_TIME + 20 * 86_400);

    const steady = await coordinator.checkAndRenew();
    expect(steady.phase).toBe('up_to_date');
    expect(fetchCount).toBe(2);
    clockSeconds += 1;
  });

  test('selects door Opus (native or WASM fallback) when viable and falls back to WebSocket PCM otherwise', () => {
    const base = {
      isSecureContext: true,
      hasDoorTransport: true,
      hasNativeOpus: true,
      hasWasmOpus: false,
      isPaired: true,
      pinsValid: true,
      preferDoor: true,
      hasWebSocketFallback: true,
    };

    expect(selectVigilVoiceTransport(base)).toMatchObject({
      transport: 'door_opus',
      audioEncoding: 'native_opus',
      canUseDoor: true,
      fallbackReason: null,
    });

    expect(
      selectVigilVoiceTransport({ ...base, hasNativeOpus: false, hasWasmOpus: true }),
    ).toMatchObject({
      transport: 'door_opus',
      audioEncoding: 'wasm_opus',
      canUseDoor: true,
    });

    expect(
      selectVigilVoiceTransport({ ...base, hasNativeOpus: false, hasWasmOpus: false }),
    ).toMatchObject({
      transport: 'websocket_pcm',
      audioEncoding: 'pcm_24k',
      canUseDoor: false,
    });

    expect(
      selectVigilVoiceTransport({ ...base, pinsValid: false }),
    ).toMatchObject({
      transport: 'websocket_pcm',
      audioEncoding: 'pcm_24k',
      canUseDoor: false,
    });
  });

  test('trims 156-sample Opus lookahead once per reply epoch and bridges DoorVoice mic/control/pin frames', async () => {
    const trimmer = new ReplyLookaheadTrimmer();
    const first = trimmer.trim(0, new Float32Array(VOICE_FRAME_SAMPLES).fill(0.5));
    expect(first.length).toBe(VOICE_FRAME_SAMPLES - OPUS_LOOKAHEAD_SAMPLES);
    const second = trimmer.trim(0, new Float32Array(VOICE_FRAME_SAMPLES).fill(0.25));
    expect(second.length).toBe(VOICE_FRAME_SAMPLES);
    const nextEpoch = trimmer.trim(1, new Float32Array(VOICE_FRAME_SAMPLES).fill(0.75));
    expect(nextEpoch.length).toBe(VOICE_FRAME_SAMPLES - OPUS_LOOKAHEAD_SAMPLES);

    const sentControl: string[] = [];
    const sentMedia: Uint8Array[] = [];
    const receivedReplyPcm: number[] = [];
    const receivedPinUpdates: unknown[] = [];

    const session: DoorVoiceSessionLike = {
      accept: { media: 'datagram', epoch: 0, uplinkKbps: 24, replyKbps: 32 },
      via: 'webtransport',
      relayed: false,
      sendControl: async (text) => {
        sentControl.push(text);
      },
      sendMedia: async (frame) => {
        sentMedia.push(frame);
      },
      close: () => undefined,
    };

    const bridge = new DoorVoiceBridge(
      session,
      {
        encodeFrame: (_pcm, onPacket) => onPacket(Uint8Array.of(0xf8, 0xff, 0xfe)),
        close: () => undefined,
      },
      {
        decodePacket: (_packet, onPcm) => onPcm(new Float32Array(VOICE_FRAME_SAMPLES).fill(0.1)),
        close: () => undefined,
      },
      {
        onReplyPcm: (pcm) => receivedReplyPcm.push(pcm.length),
        onPinsUpdate: (raw) => receivedPinUpdates.push(raw),
      },
    );

    const micFrame = new Int16Array(VOICE_FRAME_SAMPLES);
    await bridge.sendMicPcmFrame(micFrame);
    await bridge.sendControlAfterMic({ type: 'vad_hint', active: false });

    const decodedMic = decodeMediaFrame(sentMedia[0]!);
    expect(decodedMic?.header).toEqual({
      kind: MEDIA_KIND_MIC,
      flags: 0,
      epoch: 0,
      seq: 0,
      mediaTs: 0,
    });
    expect(JSON.parse(sentControl[0]!)).toEqual({ voice: 'mic_mark', seq: 1 });
    expect(JSON.parse(sentControl[1]!)).toEqual({ type: 'vad_hint', active: false });

    expect(bridge.bumpMicEpoch()).toBe(1);
    await bridge.sendMicPcmFrame(micFrame);
    const bargeMic = decodeMediaFrame(sentMedia[1]!);
    expect(bargeMic?.header).toEqual({
      kind: MEDIA_KIND_MIC,
      flags: 0,
      epoch: 1,
      seq: 1,
      mediaTs: 0,
    });

    bridge.handleReplyMedia(
      { kind: MEDIA_KIND_REPLY, flags: 0, epoch: 0, seq: 0, mediaTs: 0 },
      Uint8Array.of(1, 2, 3),
    );
    expect(receivedReplyPcm).toEqual([VOICE_FRAME_SAMPLES - OPUS_LOOKAHEAD_SAMPLES]);

    bridge.handleControlText(JSON.stringify({ type: 'turn_started' }));
    expect(bridge.currentReplyEpoch).toBe(1);

    bridge.handleControlText(JSON.stringify({ door_pins: { v: 1 } }));
    expect(receivedPinUpdates).toEqual([{ v: 1 }]);

    expect(await bridge.requestReplyStreamFallback(42)).toBe(true);
    expect(await bridge.requestReplyStreamFallback(43)).toBe(false);
    expect(JSON.parse(sentControl[2]!)).toEqual({
      voice: 'media_mode',
      dir: 'down',
      to: 'stream',
      seq: 42,
    });
  });

  test('coordinator fails closed when readRecord rejects instead of leaking uncaught storage errors', async () => {
    let failRead = true;
    const coordinator = createDoorPinRenewalCoordinator({
      readRecord: async () => {
        if (failRead) throw new Error('IndexedDB unavailable');
        return null;
      },
      fetchPins: async () => {
        throw new Error('should not fetch');
      },
      persistRecord: async () => undefined,
      nowSeconds: () => BASE_TIME,
      nowMs: () => BASE_TIME * 1000,
    });

    const failedRenew = await coordinator.checkAndRenew(true);
    expect(failedRenew.phase).toBe('failed');
    expect(failedRenew.lastError).toEqual({ code: 'fetch_failed', reason: 'IndexedDB unavailable' });

    const failedApply = await coordinator.applyPinsFile({ v: 1 });
    expect(failedApply.phase).toBe('failed');
    expect(failedApply.lastError).toEqual({ code: 'fetch_failed', reason: 'IndexedDB unavailable' });

    failRead = false;
    const recovered = await coordinator.checkAndRenew(true);
    expect(recovered.phase).toBe('idle');
    expect(recovered.lastError).toBeNull();
  });

  test('coordinator fences stale generation immediately after fetchPins resolves, skipping verification and persistence', async () => {
    const gw = await makeGatewayIdentity();
    const record = makeRecord(gw.gateway, [
      { sha256: filled(0x11, 32), notAfter: BASE_TIME + 6 * 86_400 },
      { sha256: filled(0x22, 32), notAfter: BASE_TIME + 13 * 86_400 },
    ]);
    const rotatedWire = await signPins(gw.pair, {
      gateway: gw.gateway,
      port: 28844,
      pins: [
        { sha256: filled(0x22, 32), notAfter: BASE_TIME + 13 * 86_400 },
        { sha256: filled(0x33, 32), notAfter: BASE_TIME + 20 * 86_400 },
      ],
    });

    let resolveFetch: ((value: unknown) => void) | null = null;
    let verifyCalls = 0;
    let persistCalls = 0;
    const phases: string[] = [];

    const coordinator = createDoorPinRenewalCoordinator({
      readRecord: async () => record,
      fetchPins: () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
      persistRecord: async () => {
        persistCalls += 1;
      },
      verifier: async () => {
        verifyCalls += 1;
        return true;
      },
      onUpdate: (snap) => {
        phases.push(snap.phase);
      },
      nowSeconds: () => BASE_TIME + ROTATION_INTERVAL_SECONDS,
      nowMs: () => 50_000,
    });

    const pending = coordinator.checkAndRenew(true);
    await Promise.resolve();
    expect(resolveFetch).not.toBeNull();
    expect(phases).toEqual(['checking']);

    coordinator.reset();
    resolveFetch!(rotatedWire);
    const snap = await pending;

    expect(verifyCalls).toBe(0);
    expect(persistCalls).toBe(0);
    expect(phases).toEqual(['checking', 'idle']);
    expect(snap.phase).toBe('idle');
    expect(snap.renewalCount).toBe(0);
    expect(snap.lastError).toBeNull();
  });

  test('coordinator fences stale generation when fetchPins rejects after reset, leaving phase, lastError, and storage untouched', async () => {
    const gw = await makeGatewayIdentity();
    const initialRecord = makeRecord(gw.gateway, [
      { sha256: filled(0x11, 32), notAfter: BASE_TIME + 6 * 86_400 },
      { sha256: filled(0x22, 32), notAfter: BASE_TIME + 13 * 86_400 },
    ]);
    let stored = initialRecord;
    let rejectFetch: ((reason: Error) => void) | null = null;
    let verifyCalls = 0;
    let persistCalls = 0;
    const phases: string[] = [];

    const coordinator = createDoorPinRenewalCoordinator({
      readRecord: async () => stored,
      fetchPins: () =>
        new Promise((_resolve, reject) => {
          rejectFetch = reject;
        }),
      persistRecord: async (next) => {
        persistCalls += 1;
        stored = next;
      },
      verifier: async () => {
        verifyCalls += 1;
        return true;
      },
      onUpdate: (snap) => {
        phases.push(snap.phase);
      },
      nowSeconds: () => BASE_TIME + ROTATION_INTERVAL_SECONDS,
      nowMs: () => 60_000,
    });

    const pending = coordinator.checkAndRenew(true);
    await Promise.resolve();
    expect(rejectFetch).not.toBeNull();
    expect(phases).toEqual(['checking']);

    coordinator.reset();
    rejectFetch!(new Error('stale network failure'));
    const snap = await pending;
    const current = coordinator.getSnapshot();

    expect(verifyCalls).toBe(0);
    expect(persistCalls).toBe(0);
    expect(stored).toBe(initialRecord);
    expect(phases).toEqual(['checking', 'idle']);
    expect(snap.phase).toBe('idle');
    expect(snap.lastError).toBeNull();
    expect(snap.lastAttemptAtMs).toBeNull();
    expect(snap.renewalCount).toBe(0);
    expect(current.phase).toBe('idle');
    expect(current.lastError).toBeNull();
  });

  test('coordinator fences applyPinsFile against persist and error mutations after reset', async () => {
    const gw = await makeGatewayIdentity();
    const initialRecord = makeRecord(gw.gateway, [
      { sha256: filled(0x11, 32), notAfter: BASE_TIME + 6 * 86_400 },
      { sha256: filled(0x22, 32), notAfter: BASE_TIME + 13 * 86_400 },
    ]);
    const rotatedWire = await signPins(gw.pair, {
      gateway: gw.gateway,
      port: 28844,
      pins: [
        { sha256: filled(0x22, 32), notAfter: BASE_TIME + 13 * 86_400 },
        { sha256: filled(0x33, 32), notAfter: BASE_TIME + 20 * 86_400 },
      ],
    });

    let resolveVerify: ((valid: boolean) => void) | null = null;
    let persistCalls = 0;
    const updates1: string[] = [];
    const coord1 = createDoorPinRenewalCoordinator({
      readRecord: async () => initialRecord,
      fetchPins: async () => rotatedWire,
      persistRecord: async () => {
        persistCalls += 1;
      },
      verifier: () =>
        new Promise((resolve) => {
          resolveVerify = resolve;
        }),
      onUpdate: (snap) => {
        updates1.push(snap.phase);
      },
      nowSeconds: () => BASE_TIME + ROTATION_INTERVAL_SECONDS,
      nowMs: () => 70_000,
    });

    const pendingVerify = coord1.applyPinsFile(rotatedWire);
    await Promise.resolve();
    await Promise.resolve();
    expect(resolveVerify).not.toBeNull();

    coord1.reset();
    resolveVerify!(true);
    const snap1 = await pendingVerify;

    expect(persistCalls).toBe(0);
    expect(updates1).toEqual(['idle']);
    expect(snap1.phase).toBe('idle');
    expect(snap1.renewalCount).toBe(0);
    expect(snap1.lastError).toBeNull();

    let rejectRead: ((reason: Error) => void) | null = null;
    let rejectPersist: ((reason: Error) => void) | null = null;
    const updates2: string[] = [];
    let readAttempt = 0;
    const coord2 = createDoorPinRenewalCoordinator({
      readRecord: () => {
        readAttempt += 1;
        if (readAttempt === 1) {
          return new Promise((_resolve, reject) => {
            rejectRead = reject;
          });
        }
        return Promise.resolve(initialRecord);
      },
      fetchPins: async () => rotatedWire,
      persistRecord: () =>
        new Promise((_resolve, reject) => {
          rejectPersist = reject;
        }),
      verifier: async () => true,
      onUpdate: (snap) => {
        updates2.push(snap.phase);
      },
      nowSeconds: () => BASE_TIME + ROTATION_INTERVAL_SECONDS,
      nowMs: () => 80_000,
    });

    const pendingReadErr = coord2.applyPinsFile(rotatedWire);
    expect(rejectRead).not.toBeNull();
    coord2.reset();
    rejectRead!(new Error('stale storage read failure'));
    const snapReadErr = await pendingReadErr;
    expect(snapReadErr.phase).toBe('idle');
    expect(snapReadErr.lastError).toBeNull();
    expect(updates2).toEqual(['idle']);

    const pendingPersistErr = coord2.applyPinsFile(rotatedWire);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(rejectPersist).not.toBeNull();
    coord2.reset();
    rejectPersist!(new Error('stale storage write failure'));
    const snapPersistErr = await pendingPersistErr;
    expect(snapPersistErr.phase).toBe('idle');
    expect(snapPersistErr.lastError).toBeNull();
    expect(updates2).toEqual(['idle', 'idle']);
  });

  test('coordinator fences assess when a stale readRecord resolves after reset', async () => {
    const gw = await makeGatewayIdentity();
    const expiredRecord = makeRecord(gw.gateway, [
      { sha256: filled(0x11, 32), notAfter: BASE_TIME - 10 },
    ]);

    let resolveRead: ((record: DoorRecord | null) => void) | null = null;
    const coordinator = createDoorPinRenewalCoordinator({
      readRecord: () =>
        new Promise((resolve) => {
          resolveRead = resolve;
        }),
      fetchPins: async () => {
        throw new Error('should not fetch');
      },
      persistRecord: async () => undefined,
      nowSeconds: () => BASE_TIME,
      nowMs: () => 90_000,
    });

    const before = coordinator.getSnapshot();
    expect(before.phase).toBe('idle');
    expect(before.assessment.status).toBe('unpaired');

    const pendingAssess = coordinator.assess();
    expect(resolveRead).not.toBeNull();

    coordinator.reset();
    resolveRead!(expiredRecord);
    const result = await pendingAssess;
    const after = coordinator.getSnapshot();

    expect(result.status).toBe('unpaired');
    expect(result.requiresManualLink).toBe(false);
    expect(after.phase).toBe('idle');
    expect(after.assessment.status).toBe('unpaired');
  });

  test('coordinator reset clears cached paired assessment back to unpaired immediately', async () => {
    const gw = await makeGatewayIdentity();
    const freshRecord = makeRecord(gw.gateway, [
      { sha256: filled(0x11, 32), notAfter: BASE_TIME + 10 * 86_400 },
      { sha256: filled(0x22, 32), notAfter: BASE_TIME + 17 * 86_400 },
    ]);
    const expiredRecord = makeRecord(gw.gateway, [
      { sha256: filled(0x11, 32), notAfter: BASE_TIME - 10 },
    ]);
    let currentRecord: DoorRecord | null = freshRecord;

    const coordinator = createDoorPinRenewalCoordinator({
      readRecord: async () => currentRecord,
      fetchPins: async () => {
        throw new Error('should not fetch');
      },
      persistRecord: async () => undefined,
      nowSeconds: () => BASE_TIME,
      nowMs: () => 95_000,
    });

    const freshAssessment = await coordinator.assess();
    expect(freshAssessment.status).toBe('fresh');
    expect(freshAssessment.validPinCount).toBe(2);
    expect(freshAssessment.latestValidNotAfter).toBe(BASE_TIME + 17 * 86_400);

    coordinator.reset();
    const afterFreshReset = coordinator.getSnapshot();
    expect(afterFreshReset.phase).toBe('idle');
    expect(afterFreshReset.assessment).toEqual({
      status: 'unpaired',
      needsRenewal: false,
      requiresManualLink: false,
      validPinCount: 0,
      totalPinCount: 0,
      earliestValidNotAfter: null,
      latestValidNotAfter: null,
      secondsRemaining: 0,
      message: 'This browser is not paired with a reach door.',
    });

    currentRecord = expiredRecord;
    const expiredAssessment = await coordinator.assess();
    expect(expiredAssessment.status).toBe('expired');
    expect(expiredAssessment.requiresManualLink).toBe(true);
    expect(coordinator.getSnapshot().phase).toBe('expired');

    coordinator.reset();
    const afterExpiredReset = coordinator.getSnapshot();
    expect(afterExpiredReset.phase).toBe('idle');
    expect(afterExpiredReset.assessment.status).toBe('unpaired');
    expect(afterExpiredReset.assessment.requiresManualLink).toBe(false);
    expect(afterExpiredReset.assessment.totalPinCount).toBe(0);
  });

  test('coordinator reset notifies onUpdate subscribers with cleared unpaired snapshot', async () => {
    const gw = await makeGatewayIdentity();
    const freshRecord = makeRecord(gw.gateway, [
      { sha256: filled(0x11, 32), notAfter: BASE_TIME + 10 * 86_400 },
      { sha256: filled(0x22, 32), notAfter: BASE_TIME + 17 * 86_400 },
    ]);
    const observed: Array<{ phase: string; status: string; renewalCount: number; lastError: unknown }> = [];

    const coordinator = createDoorPinRenewalCoordinator({
      readRecord: async () => freshRecord,
      fetchPins: async () => {
        throw new Error('network down');
      },
      persistRecord: async () => undefined,
      onUpdate: (snap) => {
        observed.push({
          phase: snap.phase,
          status: snap.assessment.status,
          renewalCount: snap.renewalCount,
          lastError: snap.lastError,
        });
      },
      nowSeconds: () => BASE_TIME,
      nowMs: () => 100_000,
    });

    await coordinator.checkAndRenew(true);
    expect(observed.at(-1)?.phase).toBe('failed');

    coordinator.reset();
    expect(observed.at(-1)).toEqual({
      phase: 'idle',
      status: 'unpaired',
      renewalCount: 0,
      lastError: null,
    });
  });

  test('evaluatePinRenewal, acceptRenewedPins, and coordinator fail closed on corrupted stored DoorRecord', async () => {
    const gw = await makeGatewayIdentity();
    const signed = await signPins(gw.pair, {
      gateway: gw.gateway,
      port: 28844,
      pins: [{ sha256: filled(0x22, 32), notAfter: BASE_TIME + 14 * 86_400 }],
    });

    const corruptedRecords: unknown[] = [
      {},
      { pins: null },
      { pins: 'not-an-object' },
      { pins: { gateway: 'not-bytes', port: 28844, pins: [] } },
      { pins: { gateway: filled(1, 16), port: 28844, pins: [] } },
      { pins: { gateway: gw.gateway, port: 0, pins: [] } },
      { pins: { gateway: gw.gateway, port: 28844, pins: null } },
      { pins: { gateway: gw.gateway, port: 28844, pins: 'not-an-array' } },
      { pins: { gateway: gw.gateway, port: 28844, pins: [null] } },
      { pins: { gateway: gw.gateway, port: 28844, pins: [{ sha256: 'bad', notAfter: BASE_TIME + 1000 }] } },
    ];

    for (const bad of corruptedRecords) {
      const malformedRecord = bad as DoorRecord;
      const assessed = evaluatePinRenewal(malformedRecord, BASE_TIME);
      expect(assessed.status).toBe('expired');
      expect(assessed.needsRenewal).toBe(false);
      expect(assessed.requiresManualLink).toBe(true);
      expect(assessed.validPinCount).toBe(0);
      expect(assessed.totalPinCount).toBe(0);

      const exit = await Effect.runPromise(
        Effect.result(acceptRenewedPins(malformedRecord, signed, { nowSeconds: BASE_TIME })),
      );
      expect(Result.isFailure(exit)).toBe(true);
      if (Result.isFailure(exit)) {
        expect(exit.failure.code).toBe('invalid_pins_file');
      }
    }

    let fetchCalls = 0;
    const corruptedStored = corruptedRecords[1] as DoorRecord;
    const coordinator = createDoorPinRenewalCoordinator({
      readRecord: async () => corruptedStored,
      fetchPins: async () => {
        fetchCalls += 1;
        return signed;
      },
      persistRecord: async () => undefined,
      nowSeconds: () => BASE_TIME,
      nowMs: () => 110_000,
    });

    const checkSnap = await coordinator.checkAndRenew(true);
    expect(fetchCalls).toBe(0);
    expect(checkSnap.phase).toBe('expired');
    expect(checkSnap.assessment.requiresManualLink).toBe(true);

    const applySnap = await coordinator.applyPinsFile(signed);
    expect(applySnap.phase).toBe('failed');
    expect(applySnap.lastError?.code).toBe('invalid_pins_file');
  });

  test('coordinator isolates onUpdate throws and emits when assess() transitions to expired', async () => {
    const gw = await makeGatewayIdentity();
    let currentRecord: DoorRecord | null = makeRecord(gw.gateway, [
      { sha256: filled(0x11, 32), notAfter: BASE_TIME + 10 * 86_400 },
      { sha256: filled(0x22, 32), notAfter: BASE_TIME + 17 * 86_400 },
    ]);
    const rotatedWire = await signPins(gw.pair, {
      gateway: gw.gateway,
      port: 28844,
      pins: [
        { sha256: filled(0x22, 32), notAfter: BASE_TIME + 17 * 86_400 },
        { sha256: filled(0x33, 32), notAfter: BASE_TIME + 24 * 86_400 },
      ],
    });
    let shouldThrow = false;
    const observed: Array<{ phase: string; status: string; requiresManualLink: boolean }> = [];

    const coordinator = createDoorPinRenewalCoordinator({
      readRecord: async () => currentRecord,
      fetchPins: async () => rotatedWire,
      persistRecord: async (next) => {
        currentRecord = next;
      },
      onUpdate: (snap) => {
        observed.push({
          phase: snap.phase,
          status: snap.assessment.status,
          requiresManualLink: snap.assessment.requiresManualLink,
        });
        if (shouldThrow) throw new Error('subscriber exploded');
      },
      nowSeconds: () => BASE_TIME,
      nowMs: () => 120_000,
    });

    expect((await coordinator.assess()).status).toBe('fresh');
    expect(observed).toEqual([]);

    currentRecord = makeRecord(gw.gateway, [{ sha256: filled(0x11, 32), notAfter: BASE_TIME - 1 }]);
    expect((await coordinator.assess()).requiresManualLink).toBe(true);
    expect(observed).toEqual([{ phase: 'expired', status: 'expired', requiresManualLink: true }]);

    await coordinator.assess();
    expect(observed).toHaveLength(1);

    shouldThrow = true;
    expect(() => coordinator.reset()).not.toThrow();
    expect(coordinator.getSnapshot().phase).toBe('idle');

    expect((await coordinator.assess()).requiresManualLink).toBe(true);
    expect(coordinator.getSnapshot().phase).toBe('expired');

    currentRecord = makeRecord(gw.gateway, [
      { sha256: filled(0x11, 32), notAfter: BASE_TIME + 6 * 86_400 },
    ]);
    const renewed = await coordinator.checkAndRenew(true);
    expect(renewed.phase).toBe('renewed');
    expect(renewed.renewalCount).toBe(1);
  });

  test('verifyPinsFile, ReplyLookaheadTrimmer, and DoorVoiceBridge fail closed on malformed direct-caller inputs', async () => {
    const gw = await makeGatewayIdentity();
    const validPins = {
      gateway: gw.gateway,
      port: 28844,
      pins: [{ sha256: filled(0x11, 32), notAfter: BASE_TIME + 10 * 86_400 }],
    };
    const validParsed = parsePinsFileSync(await signPins(gw.pair, validPins));

    const badParsedInputs: unknown[] = [
      null,
      undefined,
      'bad',
      [],
      {},
      { pins: null, signature: filled(1, 64) },
      { pins: { gateway: 'bad', port: 28844, pins: validPins.pins }, signature: filled(1, 64) },
      { pins: { ...validPins, pins: [] }, signature: filled(1, 64) },
      { pins: { ...validPins, pins: [{ sha256: filled(1, 32), notAfter: Number.NaN }] }, signature: filled(1, 64) },
      { pins: validPins, signature: 'not-bytes' },
      { pins: validPins, signature: filled(1, 32) },
    ];
    for (const bad of badParsedInputs) {
      const exit = await Effect.runPromise(Effect.result(verifyPinsFile(bad as typeof validParsed, gw.gateway)));
      expect(Result.isFailure(exit)).toBe(true);
      if (Result.isFailure(exit)) expect(exit.failure.code).toBe('invalid_pins_file');
    }

    for (const badGateway of [null, 'bad', filled(1, 16)]) {
      const exit = await Effect.runPromise(Effect.result(verifyPinsFile(validParsed, badGateway as Bytes)));
      expect(Result.isFailure(exit)).toBe(true);
      if (Result.isFailure(exit)) expect(exit.failure.code).toBe('gateway_mismatch');
    }

    const untypedBadArgs: readonly unknown[] = [
      async () => 1,
      null,
      'not-bytes',
      new Uint8Array(VOICE_FRAME_SAMPLES),
    ];
    const truthyVerifier = untypedBadArgs[0] as (k: Bytes, s: Bytes, m: Bytes) => Promise<boolean>;
    const truthyVerifierExit = await Effect.runPromise(
      Effect.result(verifyPinsFile(validParsed, gw.gateway, truthyVerifier)),
    );
    expect(Result.isFailure(truthyVerifierExit)).toBe(true);
    if (Result.isFailure(truthyVerifierExit)) expect(truthyVerifierExit.failure.code).toBe('invalid_signature');

    const trimmer = new ReplyLookaheadTrimmer();
    const nullPcm = untypedBadArgs[1] as Float32Array;
    expect(trimmer.trim(0, nullPcm).length).toBe(0);
    expect(trimmer.trim(0, new Float32Array(VOICE_FRAME_SAMPLES)).length).toBe(
      VOICE_FRAME_SAMPLES - OPUS_LOOKAHEAD_SAMPLES,
    );

    let decodeCalls = 0;
    let fallbackControls = 0;
    const bridge = new DoorVoiceBridge(
      {
        accept: { media: 'datagram', epoch: Number.NaN, uplinkKbps: 24, replyKbps: 32 },
        via: 'webtransport',
        relayed: false,
        sendControl: async () => {
          fallbackControls += 1;
        },
        sendMedia: async () => undefined,
        close: () => undefined,
      },
      { encodeFrame: () => undefined, close: () => undefined },
      {
        decodePacket: () => {
          decodeCalls += 1;
        },
        close: () => undefined,
      },
    );
    expect(bridge.currentReplyEpoch).toBe(0);

    for (const badEpoch of [Number.NaN, Number.POSITIVE_INFINITY, -1, 0x10000, 1.5]) {
      bridge.handleReplyMedia(
        { kind: MEDIA_KIND_REPLY, flags: 0, epoch: badEpoch, seq: 0, mediaTs: 0 },
        Uint8Array.of(1, 2, 3),
      );
    }
    const nullHeader = untypedBadArgs[1] as Parameters<DoorVoiceBridge['handleReplyMedia']>[0];
    bridge.handleReplyMedia(nullHeader, Uint8Array.of(1));
    const stringPacket = untypedBadArgs[2] as Uint8Array;
    bridge.handleReplyMedia({ kind: MEDIA_KIND_REPLY, flags: 0, epoch: 1, seq: 0, mediaTs: 0 }, stringPacket);
    expect(decodeCalls).toBe(0);
    expect(bridge.currentReplyEpoch).toBe(0);

    for (const badSeq of [Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5, 0x1_0000_0000]) {
      expect(await bridge.requestReplyStreamFallback(badSeq)).toBe(false);
    }
    expect(fallbackControls).toBe(0);
    expect(await bridge.requestReplyStreamFallback(7)).toBe(true);
    expect(fallbackControls).toBe(1);

    const badMicFrame = untypedBadArgs[3] as Int16Array;
    await expect(bridge.sendMicPcmFrame(badMicFrame)).rejects.toThrow();
    const nullControl = untypedBadArgs[1] as string;
    expect(() => bridge.handleControlText(nullControl)).not.toThrow();
  });

  test('DoorVoiceBridge resets replyStreamRequested on sendControl rejection and isolates handleControlText throws', async () => {
    const sentControl: string[] = [];
    let failNextControl = true;
    const seenFrames: string[] = [];
    let pinsThrows = true;
    let protocolThrows = false;

    const bridge = new DoorVoiceBridge(
      {
        accept: { media: 'datagram', epoch: 0, uplinkKbps: 24, replyKbps: 32 },
        via: 'webtransport',
        relayed: false,
        sendControl: async (text) => {
          if (failNextControl) {
            failNextControl = false;
            throw new Error('transient control failure');
          }
          sentControl.push(text);
        },
        sendMedia: async () => undefined,
        close: () => undefined,
      },
      { encodeFrame: () => undefined, close: () => undefined },
      { decodePacket: () => undefined, close: () => undefined },
      {
        onPinsUpdate: () => {
          if (pinsThrows) throw new Error('pins subscriber failed');
        },
        onProtocolFrame: (frame) => {
          seenFrames.push(frame.type);
          if (protocolThrows) throw new Error('protocol subscriber failed');
        },
      },
    );

    await expect(bridge.requestReplyStreamFallback(10)).rejects.toThrow('transient control failure');
    expect(await bridge.requestReplyStreamFallback(11)).toBe(true);
    expect(await bridge.requestReplyStreamFallback(12)).toBe(false);
    expect(sentControl.map((s) => JSON.parse(s))).toEqual([
      { voice: 'media_mode', dir: 'down', to: 'stream', seq: 11 },
    ]);

    expect(() =>
      bridge.handleControlText(JSON.stringify({ type: 'door_pins', pins: { v: 1 } })),
    ).not.toThrow();
    expect(seenFrames).toEqual(['door_pins']);

    protocolThrows = true;
    expect(() => bridge.handleControlText(JSON.stringify({ type: 'turn_started' }))).not.toThrow();
    expect(bridge.currentReplyEpoch).toBe(1);
    expect(seenFrames).toEqual(['door_pins', 'turn_started']);

    expect(() => bridge.handleControlText(JSON.stringify({ door_pins: { v: 1 } }))).not.toThrow();
    pinsThrows = false;
  });

  test('pinsFileToWire validates buffers and ports, and sendControlAfterMic fails closed on malformed or circular frames', async () => {
    const validPins: DoorPins = {
      gateway: filled(0x11, 32),
      port: 28844,
      pins: [{ sha256: filled(0x22, 32), notAfter: BASE_TIME + 86_400 }],
    };
    const validSig = filled(0x33, 64);

    const invalidWireCases: Array<[unknown, unknown]> = [
      [null, validSig],
      [[], validSig],
      [{ ...validPins, gateway: 'not-bytes' }, validSig],
      [{ ...validPins, gateway: filled(0x11, 16) }, validSig],
      [{ ...validPins, port: 0 }, validSig],
      [{ ...validPins, port: 65_536 }, validSig],
      [{ ...validPins, port: 443.5 }, validSig],
      [{ ...validPins, port: Number.NaN }, validSig],
      [{ ...validPins, pins: [] }, validSig],
      [
        {
          ...validPins,
          pins: Array.from({ length: 5 }, (_, i) => ({ sha256: filled(i + 1, 32), notAfter: BASE_TIME + 100 })),
        },
        validSig,
      ],
      [{ ...validPins, pins: [{ sha256: 'bad', notAfter: BASE_TIME + 100 }] }, validSig],
      [{ ...validPins, pins: [{ sha256: filled(0x22, 16), notAfter: BASE_TIME + 100 }] }, validSig],
      [{ ...validPins, pins: [{ sha256: filled(0x22, 32), notAfter: -1 }] }, validSig],
      [{ ...validPins, pins: [{ sha256: filled(0x22, 32), notAfter: 12.5 }] }, validSig],
      [validPins, 'not-bytes'],
      [validPins, filled(0x33, 32)],
    ];

    for (const [badPins, badSig] of invalidWireCases) {
      expect(() => pinsFileToWire(badPins as DoorPins, badSig as Bytes)).toThrow();
    }

    const sentControl: string[] = [];
    const bridge = new DoorVoiceBridge(
      {
        accept: { media: 'datagram', epoch: 0, uplinkKbps: 24, replyKbps: 32 },
        via: 'webtransport',
        relayed: false,
        sendControl: async (text) => {
          sentControl.push(text);
        },
        sendMedia: async () => undefined,
        close: () => undefined,
      },
      { encodeFrame: () => undefined, close: () => undefined },
      { decodePacket: () => undefined, close: () => undefined },
    );

    const circular: { type: string; self?: unknown } = { type: 'vad_hint' };
    circular.self = circular;
    const throwingToJson = {
      type: 'vad_hint',
      toJSON() {
        throw new Error('poisoned toJSON');
      },
    };
    const badFrames: unknown[] = [
      null,
      undefined,
      'vad_hint',
      42,
      [],
      {},
      { type: '' },
      { type: 123 },
      circular,
      { type: 'vad_hint', n: 1n },
      throwingToJson,
      Object.assign(new Date(), { type: 'vad_hint' }),
    ];

    for (const badFrame of badFrames) {
      await expect(
        bridge.sendControlAfterMic(badFrame as Parameters<DoorVoiceBridge['sendControlAfterMic']>[0]),
      ).resolves.toBeUndefined();
    }
    expect(sentControl).toEqual([]);

    await bridge.sendControlAfterMic({ type: 'vad_hint', active: true });
    expect(sentControl.map((s) => JSON.parse(s))).toEqual([
      { voice: 'mic_mark', seq: 0 },
      { type: 'vad_hint', active: true },
    ]);
  });

  test('DoorVoiceBridge isolates MEDIA_KIND_REPLY/onReplyPcm throws and enforces MEDIA_KIND_REPLY', () => {
    const delivered: number[] = [];
    let failFirst = true;
    let decoderThrows = false;
    let decodeCalls = 0;

    const bridge = new DoorVoiceBridge(
      {
        accept: { media: 'datagram', epoch: 0, uplinkKbps: 24, replyKbps: 32 },
        via: 'webtransport',
        relayed: false,
        sendControl: async () => undefined,
        sendMedia: async () => undefined,
        close: () => undefined,
      },
      { encodeFrame: () => undefined, close: () => undefined },
      {
        decodePacket: (_packet, onPcm) => {
          decodeCalls += 1;
          if (decoderThrows) throw new Error('corrupt opus packet');
          onPcm(new Float32Array(VOICE_FRAME_SAMPLES));
          onPcm(new Float32Array(VOICE_FRAME_SAMPLES));
        },
        close: () => undefined,
      },
      {
        onReplyPcm: (pcm, header) => {
          if (failFirst) {
            failFirst = false;
            throw new Error('audio worklet fault');
          }
          delivered.push(header.seq * 1000 + pcm.length);
        },
      },
    );

    bridge.handleReplyMedia({ kind: MEDIA_KIND_MIC, flags: 0, epoch: 9, seq: 1, mediaTs: 0 }, Uint8Array.of(1));
    expect(decodeCalls).toBe(0);
    expect(bridge.currentReplyEpoch).toBe(0);

    const poisonedHeader = {
      get kind() {
        throw new Error('poisoned kind');
      },
      get epoch() {
        throw new Error('poisoned epoch');
      },
      flags: 0,
      seq: 0,
      mediaTs: 0,
    };
    expect(() =>
      bridge.handleReplyMedia(
        poisonedHeader as Parameters<DoorVoiceBridge['handleReplyMedia']>[0],
        Uint8Array.of(1),
      ),
    ).not.toThrow();
    expect(decodeCalls).toBe(0);

    expect(() =>
      bridge.handleReplyMedia({ kind: MEDIA_KIND_REPLY, flags: 0, epoch: 2, seq: 3, mediaTs: 0 }, Uint8Array.of(7)),
    ).not.toThrow();
    expect(bridge.currentReplyEpoch).toBe(2);
    expect(delivered).toEqual([3000 + VOICE_FRAME_SAMPLES]);

    decoderThrows = true;
    expect(() =>
      bridge.handleReplyMedia({ kind: MEDIA_KIND_REPLY, flags: 0, epoch: 3, seq: 4, mediaTs: 0 }, Uint8Array.of(8)),
    ).not.toThrow();
    expect(bridge.currentReplyEpoch).toBe(3);

    decoderThrows = false;
    bridge.handleReplyMedia({ kind: MEDIA_KIND_REPLY, flags: 0, epoch: 3, seq: 5, mediaTs: 0 }, Uint8Array.of(9));
    expect(delivered).toEqual([3000 + VOICE_FRAME_SAMPLES, 5000 + (VOICE_FRAME_SAMPLES - OPUS_LOOKAHEAD_SAMPLES), 5000 + VOICE_FRAME_SAMPLES]);
  });

  test('selectVigilVoiceTransport fails closed on null, truthy non-booleans, and hostile or flipping getters', () => {
    const badInputs: readonly unknown[] = [
      null,
      undefined,
      42,
      'true',
      [],
      {
        isSecureContext: 'false',
        hasDoorTransport: 1,
        hasNativeOpus: {},
        hasWasmOpus: [],
        isPaired: 'yes',
        pinsValid: 1,
        preferDoor: 'true',
        hasWebSocketFallback: 'false',
      },
    ];
    for (const badInput of badInputs) {
      const plan = selectVigilVoiceTransport(badInput as Parameters<typeof selectVigilVoiceTransport>[0]);
      expect(plan.transport).toBe('unavailable');
      expect(plan.canUseDoor).toBe(false);
    }

    const hostileInput = {
      get isSecureContext(): boolean {
        throw new Error('poisoned secure context');
      },
      hasDoorTransport: true,
      hasNativeOpus: true,
      hasWasmOpus: false,
      isPaired: true,
      pinsValid: true,
      preferDoor: true,
      hasWebSocketFallback: true,
    };
    const hostilePlan = selectVigilVoiceTransport(hostileInput);
    expect(hostilePlan.transport).toBe('websocket_pcm');
    expect(hostilePlan.canUseDoor).toBe(false);
    expect(hostilePlan.fallbackReason).toBe('Reach door requires https or localhost.');

    let preferReads = 0;
    const flippingPrefer = {
      isSecureContext: true,
      hasDoorTransport: true,
      hasNativeOpus: false,
      hasWasmOpus: false,
      isPaired: true,
      pinsValid: true,
      get preferDoor(): boolean {
        preferReads += 1;
        return preferReads === 1;
      },
      hasWebSocketFallback: true,
    };
    const flipPlan = selectVigilVoiceTransport(flippingPrefer);
    expect(preferReads).toBe(1);
    expect(flipPlan.transport).toBe('websocket_pcm');
    expect(flipPlan.fallbackReason).toBe('Browser lacks native Opus and WASM Opus fallback.');
  });

  test('DoorVoiceBridge fences stale reply epochs and coordinator prevents applyPinsFile/checkAndRenew pin downgrades', async () => {
    const deliveredEpochs: number[] = [];
    const bridge = new DoorVoiceBridge(
      {
        accept: { media: 'datagram', epoch: 0, uplinkKbps: 24, replyKbps: 32 },
        via: 'webtransport',
        relayed: false,
        sendControl: async () => undefined,
        sendMedia: async () => undefined,
        close: () => undefined,
      },
      { encodeFrame: () => undefined, close: () => undefined },
      {
        decodePacket: (_packet, onPcm) => onPcm(new Float32Array(VOICE_FRAME_SAMPLES)),
        close: () => undefined,
      },
      { onReplyPcm: (_pcm, header) => deliveredEpochs.push(header.epoch) },
    );

    bridge.handleControlText(JSON.stringify({ type: 'turn_started' }));
    expect(bridge.currentReplyEpoch).toBe(1);
    bridge.handleReplyMedia({ kind: MEDIA_KIND_REPLY, flags: 0, epoch: 0, seq: 1, mediaTs: 0 }, Uint8Array.of(1));
    expect(bridge.currentReplyEpoch).toBe(1);
    expect(deliveredEpochs).toEqual([]);
    bridge.handleReplyMedia({ kind: MEDIA_KIND_REPLY, flags: 0, epoch: 1, seq: 2, mediaTs: 0 }, Uint8Array.of(2));
    expect(deliveredEpochs).toEqual([1]);

    const gw = await makeGatewayIdentity();
    let stored = makeRecord(gw.gateway, [{ sha256: filled(0x11, 32), notAfter: BASE_TIME + 5 * 86_400 }]);
    const v2Wire = await signPins(gw.pair, {
      gateway: gw.gateway,
      port: 28844,
      pins: [{ sha256: filled(0x22, 32), notAfter: BASE_TIME + 12 * 86_400 }],
    });
    const v3Wire = await signPins(gw.pair, {
      gateway: gw.gateway,
      port: 28844,
      pins: [
        { sha256: filled(0x22, 32), notAfter: BASE_TIME + 12 * 86_400 },
        { sha256: filled(0x33, 32), notAfter: BASE_TIME + 20 * 86_400 },
      ],
    });
    let resolveFetch: ((value: unknown) => void) | null = null;
    const coordinator = createDoorPinRenewalCoordinator({
      readRecord: async () => stored,
      fetchPins: () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
      persistRecord: async (next) => {
        stored = next;
      },
      nowSeconds: () => BASE_TIME,
      nowMs: () => 200_000,
    });

    const pendingCheck = coordinator.checkAndRenew(true);
    await Promise.resolve();
    expect(resolveFetch).not.toBeNull();
    const applied = await coordinator.applyPinsFile(v3Wire);
    expect(applied.phase).toBe('renewed');
    expect(stored.pins.pins.at(-1)?.notAfter).toBe(BASE_TIME + 20 * 86_400);

    resolveFetch!(v2Wire);
    await pendingCheck;
    expect(stored.pins.pins.at(-1)?.notAfter).toBe(BASE_TIME + 20 * 86_400);
    expect(coordinator.getSnapshot().phase).toBe('renewed');
  });

  test('pin-record helpers isolate hostile getters, Proxy ownKeys traps, and TOCTOU flipping rows', async () => {
    const gw = await makeGatewayIdentity();
    const validSig = filled(0x33, 64);
    const validPins: DoorPins = {
      gateway: gw.gateway,
      port: 28844,
      pins: [{ sha256: filled(0x22, 32), notAfter: BASE_TIME + 14 * 86_400 }],
    };
    const signedWire = await signPins(gw.pair, validPins);

    const throwingRecord = {
      get pins() {
        throw new Error('poisoned record.pins');
      },
    };
    const throwingRowList: unknown[] = [];
    Object.defineProperty(throwingRowList, '0', {
      enumerable: true,
      get() {
        throw new Error('poisoned pin row index');
      },
    });
    throwingRowList.length = 1;

    const throwingPinRow = {
      get sha256() {
        throw new Error('poisoned sha256');
      },
      get notAfter() {
        throw new Error('poisoned notAfter');
      },
    };

    const hostileRecords: unknown[] = [
      throwingRecord,
      { pins: { get gateway() { throw new Error('poisoned gateway'); }, port: 28844, pins: validPins.pins } },
      { pins: { gateway: gw.gateway, get port() { throw new Error('poisoned port'); }, pins: validPins.pins } },
      { pins: { gateway: gw.gateway, port: 28844, pins: throwingRowList } },
      { pins: { gateway: gw.gateway, port: 28844, pins: [throwingPinRow] } },
    ];
    for (const hostile of hostileRecords) {
      const assessed = evaluatePinRenewal(hostile as DoorRecord, BASE_TIME);
      expect(assessed.status).toBe('expired');
      expect(assessed.requiresManualLink).toBe(true);
      const exit = await Effect.runPromise(Effect.result(acceptRenewedPins(hostile as DoorRecord, signedWire, { nowSeconds: BASE_TIME })));
      expect(Result.isFailure(exit)).toBe(true);
      if (Result.isFailure(exit)) expect(exit.failure.code).toBe('invalid_pins_file');
    }

    let shaReads = 0;
    const flippingRow = {
      get sha256() {
        shaReads += 1;
        if (shaReads > 1) throw new Error('TOCTOU sha256');
        return filled(0x22, 32);
      },
      notAfter: BASE_TIME + 14 * 86_400,
    };
    const wireFromFlip = pinsFileToWire({ gateway: gw.gateway, port: 28844, pins: [flippingRow] }, validSig);
    expect(shaReads).toBe(1);
    expect(wireFromFlip.pins).toHaveLength(1);

    const hostileWireInputs: unknown[] = [
      { get gateway() { throw new Error('poisoned gateway'); }, port: 28844, pins: validPins.pins },
      { gateway: gw.gateway, port: 28844, pins: throwingRowList },
      { gateway: gw.gateway, port: 28844, pins: [throwingPinRow] },
    ];
    for (const hostile of hostileWireInputs) {
      let caught: unknown;
      try {
        pinsFileToWire(hostile as DoorPins, validSig);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeDefined();
      expect(typeof caught === 'object' && caught !== null && Reflect.get(caught, 'code')).toBe('invalid_pins_file');
    }

    const ownKeysProxy = new Proxy(signedWire, {
      ownKeys() {
        throw new Error('poisoned ownKeys');
      },
    });
    let proxyErr: unknown;
    try {
      parsePinsFileSync(ownKeysProxy);
    } catch (err) {
      proxyErr = err;
    }
    expect(typeof proxyErr === 'object' && proxyErr !== null && Reflect.get(proxyErr, 'code')).toBe('invalid_pins_file');

    const hostileParsed = {
      pins: validPins,
      get signature(): Bytes {
        throw new Error('poisoned signature');
      },
    };
    const sigExit = await Effect.runPromise(Effect.result(verifyPinsFile(hostileParsed, gw.gateway)));
    expect(Result.isFailure(sigExit)).toBe(true);
    if (Result.isFailure(sigExit)) expect(sigExit.failure.code).toBe('invalid_pins_file');
  });

  test('DoorVoiceBridge.sendControlAfterMic and handleControlText isolate hostile getters, flipping type, and prototype properties', async () => {
    const sentControl: string[] = [];
    const seenFrames: string[] = [];
    const bridge = new DoorVoiceBridge(
      {
        accept: { media: 'datagram', epoch: 0, uplinkKbps: 24, replyKbps: 32 },
        via: 'webtransport',
        relayed: false,
        sendControl: async (text) => {
          sentControl.push(text);
        },
        sendMedia: async () => undefined,
        close: () => undefined,
      },
      { encodeFrame: () => undefined, close: () => undefined },
      { decodePacket: () => undefined, close: () => undefined },
      {
        get onPinsUpdate() {
          throw new Error('poisoned onPinsUpdate getter');
        },
        onProtocolFrame: (frame) => {
          seenFrames.push(frame.type);
        },
      },
    );

    const throwingType = {
      get type(): string {
        throw new Error('poisoned type');
      },
    };
    const throwingField = {
      type: 'vad_hint',
      get payload(): string {
        throw new Error('poisoned payload');
      },
    };
    const toJsonDropsType = {
      type: 'vad_hint',
      toJSON() {
        return { other: 1 };
      },
    };
    const inheritedType = Object.create({ type: 'vad_hint' });
    const ownKeysProxy = new Proxy(
      { type: 'vad_hint' },
      {
        ownKeys() {
          throw new Error('poisoned ownKeys');
        },
      },
    );
    for (const hostileFrame of [throwingType, throwingField, toJsonDropsType, inheritedType, ownKeysProxy]) {
      await expect(
        bridge.sendControlAfterMic(hostileFrame as Parameters<DoorVoiceBridge['sendControlAfterMic']>[0]),
      ).resolves.toBeUndefined();
    }
    expect(sentControl).toEqual([]);

    let typeReads = 0;
    const singleReadFrame = {
      get type(): string {
        typeReads += 1;
        if (typeReads > 1) throw new Error('TOCTOU type read');
        return 'vad_hint';
      },
    };
    await bridge.sendControlAfterMic(singleReadFrame);
    expect(typeReads).toBe(1);
    expect(sentControl.map((s) => JSON.parse(s))).toEqual([
      { voice: 'mic_mark', seq: 0 },
      { type: 'vad_hint' },
    ]);

    expect(() => bridge.handleControlText(JSON.stringify({ type: 'door_pins', pins: { v: 1 } }))).not.toThrow();
    expect(() => bridge.handleControlText(JSON.stringify({ door_pins: { v: 1 } }))).not.toThrow();
    expect(seenFrames).toEqual(['door_pins']);
  });

  test('rejects prototype-inherited pins payloads, non-function verifiers, throwing record spreads, extreme clock overflow, and NaN coordinator clocks', async () => {
    const gw = await makeGatewayIdentity();
    const currentPins = {
      gateway: gw.gateway,
      port: 28844,
      pins: [{ sha256: filled(0x11, 32), notAfter: BASE_TIME + 5 * 86_400 }],
    };
    const nextPins = {
      gateway: gw.gateway,
      port: 28844,
      pins: [{ sha256: filled(0x22, 32), notAfter: BASE_TIME + 14 * 86_400 }],
    };
    const signedWire = await signPins(gw.pair, nextPins);

    expect(() => parsePinsFileSync(Object.create(signedWire))).toThrow();
    expect(() =>
      parsePinsFileSync({ ...signedWire, pins: [Object.create(signedWire.pins[0]!)] }),
    ).toThrow();

    const record = makeRecord(gw.gateway, currentPins.pins);
    const badVerifiers: readonly unknown[] = ['not-a-fn'];
    const badVerifierExit = await Effect.runPromise(
      Effect.result(
        acceptRenewedPins(record, signedWire, {
          nowSeconds: BASE_TIME,
          verifier: badVerifiers[0] as (k: Bytes, s: Bytes, m: Bytes) => Promise<boolean>,
        }),
      ),
    );
    expect(Result.isFailure(badVerifierExit)).toBe(true);
    if (Result.isFailure(badVerifierExit)) expect(badVerifierExit.failure.code).toBe('invalid_signature');

    const hostileCloneRecord = {
      ...record,
      get extra() {
        throw new Error('poisoned spread');
      },
    };
    const hostileCloneExit = await Effect.runPromise(
      Effect.result(acceptRenewedPins(hostileCloneRecord, signedWire, { nowSeconds: BASE_TIME, verifier: async () => true })),
    );
    expect(Result.isFailure(hostileCloneExit)).toBe(true);
    if (Result.isFailure(hostileCloneExit)) expect(hostileCloneExit.failure.code).toBe('invalid_pins_file');

    const badAcceptOpts: Array<{ opts: unknown; code: 'expired_pins' | 'invalid_signature' }> = [
      { opts: { nowSeconds: Number.NaN, verifier: async () => true }, code: 'expired_pins' },
      { opts: { nowSeconds: Number.POSITIVE_INFINITY, verifier: async () => true }, code: 'expired_pins' },
      { opts: { nowSeconds: 'bad', verifier: async () => true }, code: 'expired_pins' },
      { opts: { get nowSeconds() { throw new Error('poisoned clock'); }, verifier: async () => true }, code: 'expired_pins' },
      { opts: { nowSeconds: BASE_TIME, verifier: null }, code: 'invalid_signature' },
      { opts: { nowSeconds: BASE_TIME, verifier: 'bad' }, code: 'invalid_signature' },
      { opts: { nowSeconds: BASE_TIME, verifier: 123 }, code: 'invalid_signature' },
      { opts: { nowSeconds: BASE_TIME, get verifier() { throw new Error('poisoned verifier'); } }, code: 'invalid_signature' },
    ];
    for (const { opts, code } of badAcceptOpts) {
      const badExit = await Effect.runPromise(
        Effect.result(acceptRenewedPins(record, signedWire, opts as { nowSeconds?: number; verifier?: () => Promise<boolean> })),
      );
      expect(Result.isFailure(badExit)).toBe(true);
      if (Result.isFailure(badExit)) expect(badExit.failure.code).toBe(code);
    }

    for (const primitiveOpts of [null, 42, 'bad']) {
      const primExit = await Effect.runPromise(
        Effect.result(acceptRenewedPins(record, signedWire, primitiveOpts as { nowSeconds?: number })),
      );
      expect(Result.isSuccess(primExit) || Result.isFailure(primExit)).toBe(true);
    }

    const twoFreshRecord = makeRecord(gw.gateway, [
      { sha256: filled(0x11, 32), notAfter: BASE_TIME + 14 * 86_400 },
      { sha256: filled(0x22, 32), notAfter: BASE_TIME + 21 * 86_400 },
    ]);
    for (const badPolicy of [
      { leadSeconds: Number.NaN, urgentLeadSeconds: Number.NaN },
      { leadSeconds: Number.POSITIVE_INFINITY, urgentLeadSeconds: Number.POSITIVE_INFINITY },
      { leadSeconds: -1, urgentLeadSeconds: -1 },
    ]) {
      expect(evaluatePinRenewal(twoFreshRecord, BASE_TIME, badPolicy).status).toBe('fresh');
    }

    const hugeNotAfterRecord = makeRecord(gw.gateway, [{ sha256: filled(0x11, 32), notAfter: 1e308 }]);
    const extremeAssess = evaluatePinRenewal(hugeNotAfterRecord, -1e308);
    expect(Number.isFinite(extremeAssess.secondsRemaining)).toBe(true);

    let clockMsVal = Number.NaN;
    let clockSecThrows = false;
    let stored: DoorRecord | null = record;
    const coord = createDoorPinRenewalCoordinator({
      readRecord: async () => stored,
      fetchPins: async () => signedWire,
      persistRecord: async (next) => { stored = next; },
      nowSeconds: () => {
        if (clockSecThrows) throw new Error('clock broken');
        return BASE_TIME;
      },
      nowMs: () => clockMsVal,
    });
    const nanRenew = await coord.checkAndRenew(true);
    expect(nanRenew.phase).toBe('renewed');
    expect(nanRenew.lastAttemptAtMs).toBeNull();
    expect(nanRenew.lastRenewedAtMs).toBeNull();

    clockSecThrows = true;
    clockMsVal = Number.POSITIVE_INFINITY;
    const brokenClockAssess = await coord.assess();
    expect(brokenClockAssess.status).toBe('expired');
    expect(brokenClockAssess.requiresManualLink).toBe(true);
    expect(coord.getSnapshot().phase).toBe('expired');
    expect(coord.getSnapshot().lastError?.code).toBe('expired_pins');

    let nowSec = BASE_TIME + ROTATION_INTERVAL_SECONDS;
    const dueCoord = createDoorPinRenewalCoordinator({
      readRecord: async () => makeRecord(gw.gateway, [
        { sha256: filled(0x11, 32), notAfter: BASE_TIME + 6 * 86_400 },
        { sha256: filled(0x22, 32), notAfter: BASE_TIME + 13 * 86_400 },
      ]),
      fetchPins: async () => { throw new Error('offline'); },
      persistRecord: async () => {},
      nowSeconds: () => nowSec,
      nowMs: () => 1_000,
    });
    const failedSnap = await dueCoord.checkAndRenew(true);
    expect(failedSnap.phase).toBe('failed');
    expect(failedSnap.lastError?.code).toBe('fetch_failed');
    nowSec = BASE_TIME + 14 * 86_400;
    await dueCoord.assess();
    expect(dueCoord.getSnapshot().phase).toBe('expired');
    expect(dueCoord.getSnapshot().lastError?.code).toBe('expired_pins');

    const sentinelRows: Array<{ input: number; renewalMs: number | null; linkMonoMs: number }> = [
      { input: Number.NaN, renewalMs: null, linkMonoMs: 0 },
      { input: Number.POSITIVE_INFINITY, renewalMs: null, linkMonoMs: 0 },
      { input: Number.NEGATIVE_INFINITY, renewalMs: null, linkMonoMs: 0 },
      { input: -5, renewalMs: -5, linkMonoMs: -5 },
    ];
    for (const row of sentinelRows) {
      expect(initialLinkClockAnchor(row.input).monoMs).toBe(row.linkMonoMs);
      const c = createDoorPinRenewalCoordinator({
        readRecord: async () => record,
        fetchPins: async () => signedWire,
        persistRecord: async () => {},
        nowSeconds: () => BASE_TIME,
        nowMs: () => row.input,
      });
      const snap = await c.checkAndRenew(true);
      expect(snap.lastAttemptAtMs).toBe(row.renewalMs);
    }

    const origDateNow = Date.now;
    try {
      Date.now = () => Number.NaN;
      expect(evaluatePinRenewal(record).status).toBe('expired');
      const nanDefaultExit = await Effect.runPromise(Effect.result(acceptRenewedPins(record, signedWire)));
      expect(Result.isFailure(nanDefaultExit)).toBe(true);
      if (Result.isFailure(nanDefaultExit)) expect(nanDefaultExit.failure.code).toBe('expired_pins');
      const defaultCoord = createDoorPinRenewalCoordinator({
        readRecord: async () => record,
        fetchPins: async () => signedWire,
        persistRecord: async () => {},
      });
      const defaultSnap = await defaultCoord.checkAndRenew(true);
      expect(defaultSnap.phase).toBe('expired');
      expect(defaultSnap.lastAttemptAtMs).toBeNull();
    } finally {
      Date.now = origDateNow;
    }
  });
});
