import { Data, Effect, Result, Schema } from 'effect';
import type { JsonValue } from '@voidfab/vulpine-protocol';
import {
  MEDIA_KIND_MIC,
  MEDIA_KIND_REPLY,
  ReplyFence,
  encodeMediaFrame,
  hex,
  pinsStatement,
  unhex,
  type Bytes,
  type DoorPins,
  type MediaHeader,
} from '@voidfab/vulpine-voice-client/reach/doorWire';
import {
  replyEpochAfter,
  type DoorRecord,
  type DoorVia,
  type VoiceAccept,
} from '@voidfab/vulpine-voice-client/reach/door';
import { OPUS_FRAME_SAMPLES } from '@voidfab/vulpine-voice-client/reach/doorOpus';
import { safeWallNowMs } from '../safeClock';

const PINS_FILE_VERSION = 1;
const PINS_MAX = 4;
export const ROTATION_INTERVAL_SECONDS = 7 * 86_400;
const DEFAULT_RENEWAL_LEAD_SECONDS = 7 * 86_400;
const URGENT_RENEWAL_LEAD_SECONDS = 2 * 86_400;
export const DEFAULT_RENEWAL_COOLDOWN_MS = 15 * 60_000;

export const VOICE_FRAME_SAMPLES = OPUS_FRAME_SAMPLES;
export const OPUS_LOOKAHEAD_SAMPLES = 156;

export type DoorRenewalErrorCode =
  | 'not_paired'
  | 'invalid_pins_file'
  | 'gateway_mismatch'
  | 'invalid_signature'
  | 'expired_pins'
  | 'stale_pins'
  | 'fetch_failed'
  | 'persist_failed'
  | 'voice_unsupported'
  | 'voice_session_failed';

class DoorRenewalError extends Data.TaggedError('DoorRenewalError')<{
  readonly code: DoorRenewalErrorCode;
  readonly reason: string;
}> {}

const PinRowWireSchema = Schema.Struct({
  sha256: Schema.String,
  not_after: Schema.Number,
});

const PinsFileWireSchema = Schema.Struct({
  v: Schema.Literal(1),
  gateway: Schema.String,
  port: Schema.Number,
  pins: Schema.Array(PinRowWireSchema),
  signature: Schema.String,
});

export type PinsFileWire = typeof PinsFileWireSchema.Type;

export interface ParsedPinsFile {
  readonly pins: DoorPins;
  readonly signature: Bytes;
}

export type Ed25519Verifier = (
  gatewayKey: Bytes,
  signature: Bytes,
  statement: Bytes,
) => Promise<boolean>;

const ED25519_ALGORITHM = { name: 'Ed25519' } as const;
const KEY_BYTES = 32;
const FINGERPRINT_BYTES = 32;
const SIGNATURE_BYTES = 64;

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return (
    a instanceof Uint8Array &&
    b instanceof Uint8Array &&
    a.length === b.length &&
    a.every((byte, idx) => byte === b[idx])
  );
}

function isByteArray(value: unknown, expectedBytes: number): value is Bytes {
  return value instanceof Uint8Array && value.length === expectedBytes;
}

function readProp(target: object, key: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: Reflect.get(target, key) };
  } catch {
    // REASON: Hostile property getters on untrusted pin records or payloads must fail closed.
    return { ok: false };
  }
}

function readOwnProp(target: object, key: string): { ok: true; value: unknown } | { ok: false } {
  try {
    if (!Object.hasOwn(target, key)) return { ok: false };
    return { ok: true, value: Reflect.get(target, key) };
  } catch {
    // REASON: Hostile Proxy traps or property getters on control frames must fail closed.
    return { ok: false };
  }
}

function invokeBridgeHandler(handlers: unknown, key: keyof DoorVoiceBridgeHandlers, args: unknown[]): void {
  if (typeof handlers !== 'object' || handlers === null) return;
  const prop = readProp(handlers, key);
  if (!prop.ok || typeof prop.value !== 'function') return;
  try {
    Reflect.apply(prop.value, handlers, args);
  } catch {
    // REASON: Subscriber callback errors must not abort control or media stream processing.
  }
}

function isPlainRecord(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStoredPinRow(value: unknown): DoorPins['pins'][number] | null {
  if (!isPlainRecord(value)) return null;
  const sha256 = readProp(value, 'sha256');
  const notAfter = readProp(value, 'notAfter');
  if (!sha256.ok || !notAfter.ok) return null;
  if (!isByteArray(sha256.value, FINGERPRINT_BYTES) || typeof notAfter.value !== 'number') return null;
  return { sha256: sha256.value, notAfter: notAfter.value };
}

function isStoredPinRow(value: unknown): value is DoorPins['pins'][number] {
  return readStoredPinRow(value) !== null;
}

function readStoredPinList(rows: unknown): DoorPins['pins'] | null {
  if (!Array.isArray(rows)) return null;
  const sanitizedRows: DoorPins['pins'] = [];
  for (let i = 0; i < rows.length; i += 1) {
    let rawRow: unknown;
    try {
      rawRow = rows[i];
    } catch {
      // REASON: Hostile array index getters on stored pin lists fail closed to null.
      return null;
    }
    const row = readStoredPinRow(rawRow);
    if (row === null) return null;
    sanitizedRows.push(row);
  }
  return sanitizedRows;
}

function readStoredPinsHeader(rawPins: object): { gateway: Bytes; port: number; rows: unknown } | null {
  const gatewayProp = readProp(rawPins, 'gateway');
  const portProp = readProp(rawPins, 'port');
  const rowsProp = readProp(rawPins, 'pins');
  if (!gatewayProp.ok || !portProp.ok || !rowsProp.ok) return null;
  const gateway = gatewayProp.value;
  const port = portProp.value;
  if (!isByteArray(gateway, KEY_BYTES) || typeof port !== 'number' || !isValidPort(port)) return null;
  return { gateway, port, rows: rowsProp.value };
}

function readStoredPins(record: unknown): DoorPins | null {
  if (!isPlainRecord(record)) return null;
  const rawPinsProp = readProp(record, 'pins');
  if (!rawPinsProp.ok || !isPlainRecord(rawPinsProp.value)) return null;
  const header = readStoredPinsHeader(rawPinsProp.value);
  if (header === null) return null;
  const sanitizedRows = readStoredPinList(header.rows);
  return sanitizedRows === null ? null : { gateway: header.gateway, port: header.port, pins: sanitizedRows };
}

function unhexExact(value: string, expectedBytes: number): Bytes | null {
  const bytes = unhex(value);
  return bytes !== null && bytes.length === expectedBytes ? bytes : null;
}

function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 0xffff;
}

function isValidNotAfter(notAfter: number): boolean {
  return Number.isInteger(notAfter) && notAfter >= 0 && Number.isSafeInteger(notAfter);
}

const decodePinsFileWire = Schema.decodeUnknownSync(PinsFileWireSchema);

const ALLOWED_PINS_TOP_KEYS = new Set(['v', 'gateway', 'port', 'pins', 'signature']);
const ALLOWED_PINS_ROW_KEYS = new Set(['sha256', 'not_after']);

function assertClosedOwnKeys(obj: object, allowed: ReadonlySet<string>, scope: string): void {
  let keys: string[];
  try {
    keys = Object.keys(obj);
  } catch {
    // REASON: Hostile Proxy ownKeys traps fail closed as an invalid pins payload.
    throw new DoorRenewalError({
      code: 'invalid_pins_file',
      reason: `Could not inspect fields in ${scope}.`,
    });
  }
  for (const key of keys) {
    if (!allowed.has(key)) {
      throw new DoorRenewalError({
        code: 'invalid_pins_file',
        reason: `Unexpected field "${key}" in ${scope}.`,
      });
    }
  }
  for (const required of allowed) {
    if (!Object.hasOwn(obj, required)) {
      throw new DoorRenewalError({
        code: 'invalid_pins_file',
        reason: `Missing own field "${required}" in ${scope}.`,
      });
    }
  }
}

function assertClosedPinRow(rows: readonly unknown[], index: number): void {
  let rawRow: unknown;
  try {
    rawRow = rows[index];
  } catch {
    // REASON: Hostile array index getters inside pins payloads fail closed as invalid pins files.
    throw new DoorRenewalError({ code: 'invalid_pins_file', reason: 'Pin entry could not be read.' });
  }
  if (!isPlainRecord(rawRow)) {
    throw new DoorRenewalError({ code: 'invalid_pins_file', reason: 'Pin entry must be an object.' });
  }
  assertClosedOwnKeys(rawRow, ALLOWED_PINS_ROW_KEYS, 'pin entry');
}

function assertClosedPinsFileShape(input: unknown): void {
  if (!isPlainRecord(input)) return;
  assertClosedOwnKeys(input, ALLOWED_PINS_TOP_KEYS, 'pins file');
  const rawPinsProp = readProp(input, 'pins');
  if (!rawPinsProp.ok) {
    throw new DoorRenewalError({ code: 'invalid_pins_file', reason: 'Pins list could not be read.' });
  }
  const rawPins = rawPinsProp.value;
  if (!Array.isArray(rawPins)) return;
  for (let i = 0; i < rawPins.length; i += 1) {
    assertClosedPinRow(rawPins, i);
  }
}

export function parsePinsFileSync(input: unknown): ParsedPinsFile {
  let wire: PinsFileWire;
  try {
    wire = decodePinsFileWire(input);
  } catch {
    throw new DoorRenewalError({
      code: 'invalid_pins_file',
      reason: 'Pins payload does not match pins v1 structure.',
    });
  }
  assertClosedPinsFileShape(input);

  const gateway = unhexExact(wire.gateway, KEY_BYTES);
  const signature = unhexExact(wire.signature, SIGNATURE_BYTES);
  if (gateway === null || signature === null || !isValidPort(wire.port)) {
    throw new DoorRenewalError({
      code: 'invalid_pins_file',
      reason: 'Pins payload has an invalid gateway key, port, or signature.',
    });
  }

  if (wire.pins.length === 0 || wire.pins.length > PINS_MAX) {
    throw new DoorRenewalError({
      code: 'invalid_pins_file',
      reason: 'Pins list must contain between 1 and 4 entries.',
    });
  }

  const parsedPins: DoorPins['pins'] = [];
  for (const row of wire.pins) {
    const sha256 = unhexExact(row.sha256, FINGERPRINT_BYTES);
    if (sha256 === null || !isValidNotAfter(row.not_after)) {
      throw new DoorRenewalError({
        code: 'invalid_pins_file',
        reason: 'Pin entry has an invalid SHA-256 hash or expiry timestamp.',
      });
    }
    parsedPins.push({ sha256, notAfter: row.not_after });
  }

  const pins: DoorPins = {
    gateway,
    port: wire.port,
    pins: parsedPins,
  };
  if (pinsStatement(pins) === null) {
    throw new DoorRenewalError({
      code: 'invalid_pins_file',
      reason: 'Pins statement could not be encoded.',
    });
  }

  return { pins, signature };
}

function parsePinsFile(input: unknown): Effect.Effect<ParsedPinsFile, DoorRenewalError> {
  return Effect.try({
    try: () => parsePinsFileSync(input),
    catch: (error) =>
      error instanceof DoorRenewalError
        ? error
        : new DoorRenewalError({ code: 'invalid_pins_file', reason: 'Invalid pins payload.' }),
  });
}

async function defaultVerifyEd25519(
  gatewayKey: Bytes,
  signature: Bytes,
  statement: Bytes,
): Promise<boolean> {
  if (
    !isByteArray(gatewayKey, KEY_BYTES) ||
    !isByteArray(signature, SIGNATURE_BYTES) ||
    !(statement instanceof Uint8Array)
  ) {
    return false;
  }
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return false;
  try {
    const key = await subtle.importKey('raw', gatewayKey, ED25519_ALGORITHM, false, ['verify']);
    return await subtle.verify(ED25519_ALGORITHM, key, signature, statement);
  } catch {
    // REASON: Invalid Ed25519 key material or restricted WebCrypto rejects verification cleanly.
    return false;
  }
}

function hasValidPinList(pins: DoorPins): boolean {
  return (
    pins.pins.length > 0 &&
    pins.pins.length <= PINS_MAX &&
    pins.pins.every((row) => isValidNotAfter(row.notAfter))
  );
}

function extractVerifiedPinsPayload(parsed: unknown): { pins: DoorPins; signature: Bytes } | null {
  const pins = readStoredPins(parsed);
  if (pins === null || !hasValidPinList(pins)) return null;
  if (!isPlainRecord(parsed)) return null;
  const sigProp = readProp(parsed, 'signature');
  if (!sigProp.ok || !isByteArray(sigProp.value, SIGNATURE_BYTES)) return null;
  return { pins, signature: sigProp.value };
}

function validateParsedPinsForVerify(
  parsed: unknown,
  expectedGateway: unknown,
): { ok: true; pins: DoorPins; signature: Bytes; statement: Bytes } | { ok: false; error: DoorRenewalError } {
  const payload = extractVerifiedPinsPayload(parsed);
  if (payload === null) {
    return {
      ok: false,
      error: new DoorRenewalError({
        code: 'invalid_pins_file',
        reason: 'Parsed pins payload has invalid gateway, pins, or signature bytes.',
      }),
    };
  }
  if (!isByteArray(expectedGateway, KEY_BYTES) || !sameBytes(payload.pins.gateway, expectedGateway)) {
    return {
      ok: false,
      error: new DoorRenewalError({
        code: 'gateway_mismatch',
        reason: 'Pins file was signed for a different gateway.',
      }),
    };
  }
  const statement = pinsStatement(payload.pins);
  if (statement === null) {
    return {
      ok: false,
      error: new DoorRenewalError({
        code: 'invalid_pins_file',
        reason: 'Pins list is empty or exceeds the maximum count.',
      }),
    };
  }
  return { ok: true, pins: payload.pins, signature: payload.signature, statement };
}

export function verifyPinsFile(
  parsed: ParsedPinsFile,
  expectedGateway: Bytes,
  verifier: Ed25519Verifier = defaultVerifyEd25519,
): Effect.Effect<DoorPins, DoorRenewalError> {
  return Effect.gen(function* () {
    const validated = validateParsedPinsForVerify(parsed, expectedGateway);
    if (!validated.ok) return yield* Effect.fail(validated.error);
    if (typeof verifier !== 'function') {
      return yield* Effect.fail(
        new DoorRenewalError({
          code: 'invalid_signature',
          reason: 'Signature verifier is unavailable.',
        }),
      );
    }
    const verified = yield* Effect.tryPromise({
      try: () => verifier(validated.pins.gateway, validated.signature, validated.statement),
      catch: () =>
        new DoorRenewalError({
          code: 'invalid_signature',
          reason: 'Signature verification failed.',
        }),
    });
    if (verified !== true) {
      return yield* Effect.fail(
        new DoorRenewalError({
          code: 'invalid_signature',
          reason: 'Pins signature did not verify under the paired gateway key.',
        }),
      );
    }
    return validated.pins;
  });
}

function latestValidExpiry(pins: DoorPins, nowSeconds: number): number | null {
  if (!Number.isFinite(nowSeconds)) return null;
  let latest: number | null = null;
  for (const pin of pins.pins) {
    if (Number.isFinite(pin.notAfter) && pin.notAfter > nowSeconds && (latest === null || pin.notAfter > latest)) {
      latest = pin.notAfter;
    }
  }
  return latest;
}

function sameValidPinSet(a: DoorPins, b: DoorPins, nowSeconds: number): boolean {
  if (!Number.isFinite(nowSeconds)) return false;
  const validA = a.pins.filter((pin) => Number.isFinite(pin.notAfter) && pin.notAfter > nowSeconds);
  const validB = b.pins.filter((pin) => Number.isFinite(pin.notAfter) && pin.notAfter > nowSeconds);
  if (a.port !== b.port || validA.length !== validB.length) return false;
  const used = Array.from({ length: validB.length }, () => false);
  return validA.every((pinA) => {
    const idx = validB.findIndex(
      (pinB, i) => !used[i] && pinB.notAfter === pinA.notAfter && sameBytes(pinA.sha256, pinB.sha256),
    );
    if (idx < 0) return false;
    used[idx] = true;
    return true;
  });
}

function resolveOptionVerifier(
  opts: object,
): { ok: true; verifier: Ed25519Verifier | undefined } | { ok: false; error: DoorRenewalError } {
  const rawVerifier = readProp(opts, 'verifier');
  if (!rawVerifier.ok) {
    return {
      ok: false,
      error: new DoorRenewalError({ code: 'invalid_signature', reason: 'Signature verifier could not be read.' }),
    };
  }
  if (rawVerifier.value === undefined) return { ok: true, verifier: undefined };
  if (typeof rawVerifier.value !== 'function') {
    return {
      ok: false,
      error: new DoorRenewalError({ code: 'invalid_signature', reason: 'Signature verifier is unavailable.' }),
    };
  }
  // SAFETY: checked typeof === 'function'; verifyPinsFile validates boolean return at runtime.
  return { ok: true, verifier: rawVerifier.value as Ed25519Verifier };
}

function resolveAcceptOptions(
  options: unknown,
): { ok: true; nowSeconds: number; verifier: Ed25519Verifier | undefined } | { ok: false; error: DoorRenewalError } {
  const opts = typeof options === 'object' && options !== null ? options : {};
  const rawNow = readProp(opts, 'nowSeconds');
  const nowSeconds = !rawNow.ok
    ? Number.NaN
    : rawNow.value === undefined
      ? Math.floor(safeWallNowMs(undefined, Number.NaN) / 1000)
      : typeof rawNow.value === 'number' && Number.isFinite(rawNow.value)
        ? rawNow.value
        : Number.NaN;
  const verifierRes = resolveOptionVerifier(opts);
  if (!verifierRes.ok) return verifierRes;
  return { ok: true, nowSeconds, verifier: verifierRes.verifier };
}

function checkRenewalFreshness(
  storedPins: DoorPins,
  verifiedPins: DoorPins,
  nowSeconds: number,
): { ok: true; renewed: boolean } | { ok: false; error: DoorRenewalError } {
  const incomingLatest = latestValidExpiry(verifiedPins, nowSeconds);
  if (incomingLatest === null) {
    return {
      ok: false,
      error: new DoorRenewalError({
        code: 'expired_pins',
        reason: 'Incoming pins list contains no valid certificate.',
      }),
    };
  }
  const currentLatest = latestValidExpiry(storedPins, nowSeconds);
  if (currentLatest !== null && incomingLatest < currentLatest) {
    return {
      ok: false,
      error: new DoorRenewalError({
        code: 'stale_pins',
        reason: 'Incoming pins expire sooner than the currently pinned certificates.',
      }),
    };
  }
  const unchanged =
    currentLatest === incomingLatest && sameValidPinSet(storedPins, verifiedPins, nowSeconds);
  return { ok: true, renewed: !unchanged };
}

function cloneRecordWithPins(record: DoorRecord, verifiedPins: DoorPins): DoorRecord | null {
  try {
    return { ...record, pins: verifiedPins };
  } catch {
    // REASON: Hostile property getters on DoorRecord during renewal clone must fail closed.
    return null;
  }
}

export function acceptRenewedPins(
  record: DoorRecord,
  rawPinsFile: unknown,
  options: { nowSeconds?: number; verifier?: Ed25519Verifier } = {},
): Effect.Effect<{ record: DoorRecord; pins: DoorPins; renewed: boolean }, DoorRenewalError> {
  return Effect.gen(function* () {
    const storedPins = readStoredPins(record);
    if (storedPins === null) {
      return yield* Effect.fail(
        new DoorRenewalError({
          code: 'invalid_pins_file',
          reason: 'Stored door record is missing valid pins or gateway key.',
        }),
      );
    }
    const resolvedOpts = resolveAcceptOptions(options);
    if (!resolvedOpts.ok) return yield* Effect.fail(resolvedOpts.error);

    const parsed = yield* parsePinsFile(rawPinsFile);
    const verifiedPins = yield* verifyPinsFile(parsed, storedPins.gateway, resolvedOpts.verifier);
    const freshness = checkRenewalFreshness(storedPins, verifiedPins, resolvedOpts.nowSeconds);
    if (!freshness.ok) return yield* Effect.fail(freshness.error);
    if (!freshness.renewed) return { record, pins: storedPins, renewed: false };

    const nextRecord = cloneRecordWithPins(record, verifiedPins);
    if (nextRecord === null) {
      return yield* Effect.fail(
        new DoorRenewalError({
          code: 'invalid_pins_file',
          reason: 'Stored door record could not be cloned with renewed pins.',
        }),
      );
    }
    return { record: nextRecord, pins: verifiedPins, renewed: true };
  });
}

export type PinRenewalStatus = 'unpaired' | 'fresh' | 'due' | 'urgent' | 'expired';

export interface PinRenewalPolicy {
  readonly leadSeconds?: number;
  readonly urgentLeadSeconds?: number;
}

export interface PinRenewalAssessment {
  readonly status: PinRenewalStatus;
  readonly needsRenewal: boolean;
  readonly requiresManualLink: boolean;
  readonly validPinCount: number;
  readonly totalPinCount: number;
  readonly earliestValidNotAfter: number | null;
  readonly latestValidNotAfter: number | null;
  readonly secondsRemaining: number;
  readonly message: string | null;
}

function finiteNonNegative(prop: { ok: true; value: unknown } | { ok: false }, fallback: number): number {
  return prop.ok && typeof prop.value === 'number' && Number.isFinite(prop.value) && prop.value >= 0
    ? prop.value
    : fallback;
}

function resolveRenewalPolicy(policy: unknown): { leadSeconds: number; urgentLeadSeconds: number } {
  const safePolicy = typeof policy === 'object' && policy !== null ? policy : {};
  return {
    leadSeconds: finiteNonNegative(readProp(safePolicy, 'leadSeconds'), DEFAULT_RENEWAL_LEAD_SECONDS),
    urgentLeadSeconds: finiteNonNegative(readProp(safePolicy, 'urgentLeadSeconds'), URGENT_RENEWAL_LEAD_SECONDS),
  };
}

function finiteSecondsRemaining(latest: number, nowSeconds: number): number {
  const diff = latest - nowSeconds;
  return Number.isFinite(diff) ? Math.max(0, diff) : Number.MAX_SAFE_INTEGER;
}

function expiredAssessment(totalPinCount: number, message: string): PinRenewalAssessment {
  return {
    status: 'expired',
    needsRenewal: false,
    requiresManualLink: true,
    validPinCount: 0,
    totalPinCount,
    earliestValidNotAfter: null,
    latestValidNotAfter: null,
    secondsRemaining: 0,
    message,
  };
}

export function evaluatePinRenewal(
  record: DoorRecord | null,
  nowSeconds: number = Math.floor(safeWallNowMs(undefined, Number.NaN) / 1000),
  policy: PinRenewalPolicy = {},
): PinRenewalAssessment {
  if (record == null) {
    return {
      status: 'unpaired',
      needsRenewal: false,
      requiresManualLink: false,
      validPinCount: 0,
      totalPinCount: 0,
      earliestValidNotAfter: null,
      latestValidNotAfter: null,
      secondsRemaining: 0,
      message: 'This browser is not paired with a reach door.',
    };
  }

  const storedPins = readStoredPins(record);
  if (storedPins === null) {
    return expiredAssessment(0, 'Stored door pins are invalid. Open a fresh link from `vulpine-reach door link`.');
  }

  const { leadSeconds, urgentLeadSeconds } = resolveRenewalPolicy(policy);
  const validRows = Number.isFinite(nowSeconds)
    ? storedPins.pins.filter((pin) => Number.isFinite(pin.notAfter) && pin.notAfter > nowSeconds)
    : [];
  const totalPinCount = storedPins.pins.length;

  if (validRows.length === 0) {
    return expiredAssessment(totalPinCount, 'Door pins expired. Open a fresh link from `vulpine-reach door link`.');
  }

  let earliest = validRows[0]!.notAfter;
  let latest = validRows[0]!.notAfter;
  for (const row of validRows) {
    if (row.notAfter < earliest) earliest = row.notAfter;
    if (row.notAfter > latest) latest = row.notAfter;
  }

  const secondsRemaining = finiteSecondsRemaining(latest, nowSeconds);
  const rotatedPastFirst = validRows.length < totalPinCount;

  if (secondsRemaining <= urgentLeadSeconds) {
    return {
      status: 'urgent',
      needsRenewal: true,
      requiresManualLink: false,
      validPinCount: validRows.length,
      totalPinCount,
      earliestValidNotAfter: earliest,
      latestValidNotAfter: latest,
      secondsRemaining,
      message: 'Door pins are close to expiry; renewing pins automatically.',
    };
  }

  if (rotatedPastFirst || validRows.length < 2 || secondsRemaining <= leadSeconds) {
    return {
      status: 'due',
      needsRenewal: true,
      requiresManualLink: false,
      validPinCount: validRows.length,
      totalPinCount,
      earliestValidNotAfter: earliest,
      latestValidNotAfter: latest,
      secondsRemaining,
      message: 'Door rotated certificates; fetching refreshed pins.',
    };
  }

  return {
    status: 'fresh',
    needsRenewal: false,
    requiresManualLink: false,
    validPinCount: validRows.length,
    totalPinCount,
    earliestValidNotAfter: earliest,
    latestValidNotAfter: latest,
    secondsRemaining,
    message: null,
  };
}

export type RenewalPhase = 'idle' | 'checking' | 'renewed' | 'up_to_date' | 'failed' | 'expired';

export interface DoorPinRenewalSnapshot {
  readonly phase: RenewalPhase;
  readonly assessment: PinRenewalAssessment;
  readonly lastAttemptAtMs: number | null;
  readonly lastRenewedAtMs: number | null;
  readonly lastError: { code: DoorRenewalErrorCode; reason: string } | null;
  readonly renewalCount: number;
}

export interface DoorPinRenewalDeps {
  readonly readRecord: () => Promise<DoorRecord | null>;
  readonly fetchPins: (record: DoorRecord) => Promise<unknown>;
  readonly persistRecord: (record: DoorRecord) => Promise<void>;
  readonly verifier?: Ed25519Verifier;
  readonly nowSeconds?: () => number;
  readonly nowMs?: () => number;
  readonly policy?: PinRenewalPolicy;
  readonly cooldownMs?: number;
  readonly onUpdate?: (snapshot: DoorPinRenewalSnapshot) => void;
}

export function canAttemptRenewal(
  lastAttemptAtMs: number | null,
  nowMs: number,
  cooldownMs: number = DEFAULT_RENEWAL_COOLDOWN_MS,
): boolean {
  if (!Number.isFinite(nowMs)) return false;
  if (lastAttemptAtMs === null) return true;
  if (!Number.isFinite(lastAttemptAtMs)) return false;
  const effectiveCooldown = Number.isFinite(cooldownMs) && cooldownMs >= 0 ? cooldownMs : DEFAULT_RENEWAL_COOLDOWN_MS;
  return nowMs - lastAttemptAtMs >= effectiveCooldown;
}

export function pinsFileToWire(pins: DoorPins, signature: Bytes): PinsFileWire {
  if (typeof pins !== 'object' || pins === null || Array.isArray(pins)) {
    throw new DoorRenewalError({
      code: 'invalid_pins_file',
      reason: 'Pins payload must be an object.',
    });
  }
  const gatewayProp = readProp(pins, 'gateway');
  const portProp = readProp(pins, 'port');
  const rowsProp = readProp(pins, 'pins');
  if (!gatewayProp.ok || !portProp.ok || !rowsProp.ok) {
    throw new DoorRenewalError({
      code: 'invalid_pins_file',
      reason: 'Pins payload has an unreadable gateway key, port, or pins list.',
    });
  }
  const gateway = gatewayProp.value;
  const port = portProp.value;
  const rows = rowsProp.value;
  if (
    !isByteArray(gateway, KEY_BYTES) ||
    typeof port !== 'number' ||
    !isValidPort(port) ||
    !isByteArray(signature, SIGNATURE_BYTES)
  ) {
    throw new DoorRenewalError({
      code: 'invalid_pins_file',
      reason: 'Pins payload has an invalid gateway key, port, or signature.',
    });
  }
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > PINS_MAX) {
    throw new DoorRenewalError({
      code: 'invalid_pins_file',
      reason: 'Pins list must contain between 1 and 4 entries.',
    });
  }
  const wirePins: Array<{ sha256: string; not_after: number }> = [];
  for (let i = 0; i < rows.length; i += 1) {
    let rawRow: unknown;
    try {
      rawRow = rows[i];
    } catch {
      // REASON: Hostile array index getters inside DoorPins.pins fail closed as invalid_pins_file.
      throw new DoorRenewalError({
        code: 'invalid_pins_file',
        reason: 'Pin entry could not be read.',
      });
    }
    const row = readStoredPinRow(rawRow);
    if (row === null || !isStoredPinRow(row) || !isValidNotAfter(row.notAfter)) {
      throw new DoorRenewalError({
        code: 'invalid_pins_file',
        reason: 'Pin entry has an invalid SHA-256 hash or expiry timestamp.',
      });
    }
    wirePins.push({ sha256: hex(row.sha256), not_after: row.notAfter });
  }
  return {
    v: PINS_FILE_VERSION,
    gateway: hex(gateway),
    port,
    pins: wirePins,
    signature: hex(signature),
  };
}

function safeClockSeconds(fn: () => number): number {
  try {
    const value = fn();
    return typeof value === 'number' && Number.isFinite(value) ? value : Number.NaN;
  } catch {
    // REASON: Broken wall-clock providers degrade to NaN so expiry checks fail closed.
    return Number.NaN;
  }
}

function safeClockMs(fn: () => number): number | null {
  try {
    const value = fn();
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  } catch {
    // REASON: Broken monotonic-clock providers return null instead of poisoning attempt timestamps with NaN.
    return null;
  }
}

export function createDoorPinRenewalCoordinator(deps: DoorPinRenewalDeps) {
  const rawNowSeconds = deps.nowSeconds ?? (() => Math.floor(safeWallNowMs(undefined, Number.NaN) / 1000));
  const rawNowMs = deps.nowMs ?? (() => safeWallNowMs(undefined, Number.NaN));
  const nowSeconds = () => safeClockSeconds(rawNowSeconds);
  const nowMs = () => safeClockMs(rawNowMs);
  const cooldownMs = deps.cooldownMs ?? DEFAULT_RENEWAL_COOLDOWN_MS;

  let phase: RenewalPhase = 'idle';
  let assessment: PinRenewalAssessment = evaluatePinRenewal(null, nowSeconds(), deps.policy);
  let lastAttemptAtMs: number | null = null;
  let lastRenewedAtMs: number | null = null;
  let lastError: { code: DoorRenewalErrorCode; reason: string } | null = null;
  let renewalCount = 0;
  let generation = 0;
  let inFlight: Promise<DoorPinRenewalSnapshot> | null = null;

  const snapshot = (): DoorPinRenewalSnapshot => ({
    phase,
    assessment,
    lastAttemptAtMs,
    lastRenewedAtMs,
    lastError,
    renewalCount,
  });

  const emit = (): DoorPinRenewalSnapshot => {
    const current = snapshot();
    try {
      deps.onUpdate?.(current);
    } catch {
      // REASON: Subscriber callback errors must not abort reset, assess, or renewal settlement.
    }
    return current;
  };

  const applyEffect = (record: DoorRecord, rawPins: unknown, activeGen: number) =>
    Effect.gen(function* () {
      const accepted = yield* acceptRenewedPins(record, rawPins, {
        nowSeconds: nowSeconds(),
        verifier: deps.verifier,
      });
      if (activeGen !== generation) {
        return accepted;
      }
      if (accepted.renewed) {
        yield* Effect.tryPromise({
          try: () => deps.persistRecord(accepted.record),
          catch: () =>
            new DoorRenewalError({
              code: 'persist_failed',
              reason: 'Could not save renewed door pins to browser storage.',
            }),
        });
      }
      return accepted;
    });

  const commitEffect = async (
    effect: Effect.Effect<{ record: DoorRecord; pins: DoorPins; renewed: boolean }, DoorRenewalError>,
    activeGen: number,
  ): Promise<DoorPinRenewalSnapshot> => {
    const outcome = await Effect.runPromise(Effect.result(effect));
    if (activeGen !== generation) {
      return snapshot();
    }
    if (Result.isFailure(outcome)) {
      phase = outcome.failure.code === 'expired_pins' ? 'expired' : 'failed';
      lastError = { code: outcome.failure.code, reason: outcome.failure.reason };
      return emit();
    }
    const updated = outcome.success;
    assessment = evaluatePinRenewal(updated.record, nowSeconds(), deps.policy);
    lastError = null;
    if (updated.renewed) {
      phase = 'renewed';
      lastRenewedAtMs = nowMs();
      renewalCount += 1;
    } else {
      phase = 'up_to_date';
    }
    return emit();
  };

  const readRecordErrorReason = (error: unknown): string =>
    error instanceof Error ? error.message : 'Could not read stored door pins.';

  const isCooldownBlocked = (force: boolean, ms: number | null): boolean =>
    !force && phase === 'failed' && !canAttemptRenewal(lastAttemptAtMs, ms ?? Number.NaN, cooldownMs);

  const shortCircuitRenewal = (
    record: DoorRecord | null,
    force: boolean,
    ms: number | null,
  ): DoorPinRenewalSnapshot | null => {
    if (record == null) {
      phase = 'idle';
      lastError = null;
      return emit();
    }
    if (assessment.requiresManualLink) {
      phase = 'expired';
      lastError = { code: 'expired_pins', reason: assessment.message ?? 'Door pins expired.' };
      return emit();
    }
    if (!force && !assessment.needsRenewal) {
      phase = 'up_to_date';
      lastError = null;
      return emit();
    }
    return isCooldownBlocked(force, ms) ? snapshot() : null;
  };

  const runRenewal = async (force: boolean, activeGen: number): Promise<DoorPinRenewalSnapshot> => {
    let record: DoorRecord | null;
    try {
      record = await deps.readRecord();
    } catch (error) {
      if (activeGen !== generation) return snapshot();
      phase = 'failed';
      lastAttemptAtMs = nowMs();
      lastError = { code: 'fetch_failed', reason: readRecordErrorReason(error) };
      return emit();
    }
    if (activeGen !== generation) return snapshot();
    const sec = nowSeconds();
    const ms = nowMs();
    assessment = evaluatePinRenewal(record, sec, deps.policy);

    const settled = shortCircuitRenewal(record, force, ms);
    if (settled !== null) return settled;

    const activeRecord = record!;
    const storedPins = readStoredPins(activeRecord);
    phase = 'checking';
    lastAttemptAtMs = ms;
    emit();

    const program = Effect.gen(function* () {
      const raw = yield* Effect.tryPromise({
        try: () => deps.fetchPins(activeRecord),
        catch: (error) =>
          new DoorRenewalError({
            code: 'fetch_failed',
            reason: error instanceof Error ? error.message : 'Could not fetch door pins.',
          }),
      });
      if (activeGen !== generation && storedPins !== null) {
        return { record: activeRecord, pins: storedPins, renewed: false };
      }
      return yield* applyEffect(activeRecord, raw, activeGen);
    });

    return commitEffect(program, activeGen);
  };

  return {
    getSnapshot: snapshot,

    async assess(): Promise<PinRenewalAssessment> {
      const activeGen = generation;
      let record: DoorRecord | null;
      try {
        record = await deps.readRecord();
      } catch {
        // REASON: Storage read failures keep the last known assessment instead of crashing passive polling.
        return assessment;
      }
      if (activeGen !== generation) return assessment;
      const prevPhase = phase;
      const prevErrorCode = lastError?.code;
      const wasManualLinkRequired = assessment.requiresManualLink;
      assessment = evaluatePinRenewal(record, nowSeconds(), deps.policy);
      if (assessment.requiresManualLink) {
        phase = 'expired';
        lastError = { code: 'expired_pins', reason: assessment.message ?? 'Door pins expired.' };
        if (prevPhase !== 'expired' || prevErrorCode !== 'expired_pins' || !wasManualLinkRequired) {
          emit();
        }
      }
      return assessment;
    },

    checkAndRenew(force = false): Promise<DoorPinRenewalSnapshot> {
      if (inFlight !== null) return inFlight;
      const activeGen = ++generation;
      const current = runRenewal(force, activeGen).finally(() => {
        if (inFlight === current) inFlight = null;
      });
      inFlight = current;
      return current;
    },

    async applyPinsFile(rawPins: unknown): Promise<DoorPinRenewalSnapshot> {
      const activeGen = ++generation;
      inFlight = null;
      let record: DoorRecord | null;
      try {
        record = await deps.readRecord();
      } catch (error) {
        if (activeGen !== generation) return snapshot();
        phase = 'failed';
        lastError = { code: 'fetch_failed', reason: readRecordErrorReason(error) };
        return emit();
      }
      if (activeGen !== generation) return snapshot();
      if (record == null) {
        phase = 'failed';
        lastError = { code: 'not_paired', reason: 'Browser is not paired with a reach door.' };
        return emit();
      }
      return commitEffect(applyEffect(record, rawPins, activeGen), activeGen);
    },

    reset(): void {
      generation += 1;
      inFlight = null;
      phase = 'idle';
      assessment = evaluatePinRenewal(null, nowSeconds(), deps.policy);
      lastAttemptAtMs = null;
      lastRenewedAtMs = null;
      lastError = null;
      renewalCount = 0;
      emit();
    },
  };
}

export type AudioEncodingKind = 'native_opus' | 'wasm_opus' | 'pcm_24k' | 'none';
export type VigilVoiceTransportMode = 'door_opus' | 'websocket_pcm' | 'unavailable';

export interface DoorVoiceCapabilityInput {
  readonly isSecureContext: boolean;
  readonly hasDoorTransport: boolean;
  readonly hasNativeOpus: boolean;
  readonly hasWasmOpus: boolean;
  readonly isPaired: boolean;
  readonly pinsValid: boolean;
  readonly preferDoor: boolean;
  readonly hasWebSocketFallback: boolean;
}

export interface VigilVoiceTransportPlan {
  readonly transport: VigilVoiceTransportMode;
  readonly audioEncoding: AudioEncodingKind;
  readonly canUseDoor: boolean;
  readonly fallbackReason: string | null;
  readonly reason: string;
}

function readBooleanFlag(input: unknown, key: string): boolean {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return false;
  try {
    return Reflect.get(input, key) === true;
  } catch {
    // REASON: Hostile or throwing capability getters fail closed to false.
    return false;
  }
}

export function selectVigilVoiceTransport(input: DoorVoiceCapabilityInput): VigilVoiceTransportPlan {
  const isSecureContext = readBooleanFlag(input, 'isSecureContext');
  const hasDoorTransport = readBooleanFlag(input, 'hasDoorTransport');
  const hasNativeOpus = readBooleanFlag(input, 'hasNativeOpus');
  const hasWasmOpus = readBooleanFlag(input, 'hasWasmOpus');
  const isPaired = readBooleanFlag(input, 'isPaired');
  const pinsValid = readBooleanFlag(input, 'pinsValid');
  const preferDoor = readBooleanFlag(input, 'preferDoor');
  const hasWebSocketFallback = readBooleanFlag(input, 'hasWebSocketFallback');

  const opusEncoding: AudioEncodingKind = hasNativeOpus
    ? 'native_opus'
    : hasWasmOpus
      ? 'wasm_opus'
      : 'none';

  const doorBlockReason = !isSecureContext
    ? 'Reach door requires https or localhost.'
    : !isPaired
      ? 'Browser is not paired with a reach door.'
      : !pinsValid
        ? 'Door certificate pins expired; manual re-link required.'
        : !hasDoorTransport
          ? 'Browser supports neither WebTransport nor WebRTC data channels.'
          : opusEncoding === 'none'
            ? 'Browser lacks native Opus and WASM Opus fallback.'
            : null;

  const canUseDoor = doorBlockReason === null;

  if (preferDoor && canUseDoor) {
    return {
      transport: 'door_opus',
      audioEncoding: opusEncoding,
      canUseDoor: true,
      fallbackReason: null,
      reason:
        opusEncoding === 'native_opus'
          ? 'Using reach door voice with native browser Opus.'
          : 'Using reach door voice with WASM Opus fallback.',
    };
  }

  if (hasWebSocketFallback) {
    const fallbackReason = preferDoor ? doorBlockReason : 'Door voice preference is off.';
    return {
      transport: 'websocket_pcm',
      audioEncoding: 'pcm_24k',
      canUseDoor,
      fallbackReason,
      reason: fallbackReason ?? 'Using gateway WebSocket PCM transport.',
    };
  }

  return {
    transport: 'unavailable',
    audioEncoding: 'none',
    canUseDoor,
    fallbackReason: doorBlockReason,
    reason: doorBlockReason ?? 'No voice transport is available.',
  };
}

function isValidU16Epoch(epoch: unknown): epoch is number {
  return typeof epoch === 'number' && Number.isInteger(epoch) && epoch >= 0 && epoch <= 0xffff;
}

export class ReplyLookaheadTrimmer {
  private currentEpoch: number | null = null;
  private remainingSkip = 0;

  trim(epoch: number, pcm: Float32Array): Float32Array {
    if (!(pcm instanceof Float32Array)) return new Float32Array(0);
    const normalizedEpoch =
      typeof epoch === 'number' && Number.isFinite(epoch) ? Math.trunc(epoch) & 0xffff : Number.NaN;
    if (!Object.is(this.currentEpoch, normalizedEpoch)) {
      this.currentEpoch = normalizedEpoch;
      this.remainingSkip = OPUS_LOOKAHEAD_SAMPLES;
    }
    if (this.remainingSkip <= 0) return pcm;
    if (pcm.length <= this.remainingSkip) {
      this.remainingSkip -= pcm.length;
      return new Float32Array(0);
    }
    const trimmed = pcm.subarray(this.remainingSkip);
    this.remainingSkip = 0;
    return trimmed;
  }
}

export interface MicAudioEncoder {
  encodeFrame(pcm: Int16Array, onPacket: (packet: Bytes) => void): void;
  close(): void;
}

export interface ReplyAudioDecoder {
  decodePacket(packet: Uint8Array, onPcm: (pcm: Float32Array) => void): void;
  close(): void;
}

export interface DoorVoiceSessionLike {
  readonly accept: VoiceAccept;
  readonly via: DoorVia;
  readonly relayed: boolean;
  sendControl(text: string): Promise<void>;
  sendMedia(frame: Uint8Array): Promise<void>;
  close(): void;
}

export type DoorProtocolFrame = {
  readonly type: string;
  readonly [key: string]: JsonValue | undefined;
};

export interface DoorVoiceBridgeHandlers {
  readonly onProtocolFrame?: (frame: DoorProtocolFrame, rawText: string) => void;
  readonly onReplyPcm?: (pcm: Float32Array, header: MediaHeader) => void;
  readonly onPinsUpdate?: (rawPins: unknown) => void;
}

function assertValidMicInput(pcm: unknown, flags: unknown): asserts pcm is Int16Array {
  if (!(pcm instanceof Int16Array)) {
    throw new DoorRenewalError({
      code: 'voice_session_failed',
      reason: `Mic frame must be an Int16Array of ${VOICE_FRAME_SAMPLES} samples.`,
    });
  }
  if (pcm.length !== VOICE_FRAME_SAMPLES) {
    throw new DoorRenewalError({
      code: 'voice_session_failed',
      reason: `Mic frame must have ${VOICE_FRAME_SAMPLES} samples, got ${pcm.length}.`,
    });
  }
  if (typeof flags !== 'number' || !Number.isInteger(flags) || flags < 0 || flags > 0xff) {
    throw new DoorRenewalError({
      code: 'voice_session_failed',
      reason: 'Mic frame flags must be an integer between 0 and 255.',
    });
  }
}

function encodeMicPacketFrame(
  packet: unknown,
  flags: number,
  epoch: number,
  seq: number,
  mediaTs: number,
): Uint8Array {
  if (!(packet instanceof Uint8Array)) {
    throw new DoorRenewalError({
      code: 'voice_session_failed',
      reason: 'Encoded mic packet must be a Uint8Array.',
    });
  }
  const frame = encodeMediaFrame({ kind: MEDIA_KIND_MIC, flags, epoch, seq, mediaTs }, packet);
  if (frame === null) {
    throw new DoorRenewalError({
      code: 'voice_session_failed',
      reason: 'Encoded mic packet exceeded datagram frame bounds.',
    });
  }
  return frame;
}

function isValidDecodedControl(decoded: unknown): boolean {
  if (!isPlainRecord(decoded)) return false;
  const decodedType = readOwnProp(decoded, 'type');
  return decodedType.ok && typeof decodedType.value === 'string' && decodedType.value.length > 0;
}

function serializeControlFrame(frame: unknown): string | null {
  if (!isPlainRecord(frame)) return null;
  try {
    const encoded = JSON.stringify(frame);
    if (typeof encoded !== 'string' || !encoded.startsWith('{')) return null;
    const decoded: unknown = JSON.parse(encoded);
    return isValidDecodedControl(decoded) ? encoded : null;
  } catch {
    // REASON: Circular, poisoned, or unserializable control frames fail closed before sending mic_mark.
    return null;
  }
}

function parseControlObject(rawText: unknown): object | null {
  if (typeof rawText !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(rawText);
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    // REASON: Malformed control text is ignored here; DoorVoice's stream reader owns protocol framing errors.
    return null;
  }
}

function readReplyMediaHeader(header: unknown): { kind: unknown; epoch: unknown } | null {
  if (!isPlainRecord(header)) return null;
  try {
    return { kind: Reflect.get(header, 'kind'), epoch: Reflect.get(header, 'epoch') };
  } catch {
    // REASON: Hostile media header getters fail closed without aborting the media receive loop.
    return null;
  }
}

export class DoorVoiceBridge {
  private micEpoch = 0;
  private micSeq = 0;
  private micSamplesInEpoch = 0;
  private replyEpoch: number;
  private replyStreamRequested = false;
  private readonly replyFence = new ReplyFence();
  private readonly lookahead = new ReplyLookaheadTrimmer();

  constructor(
    private readonly session: DoorVoiceSessionLike,
    private readonly encoder: MicAudioEncoder,
    private readonly decoder: ReplyAudioDecoder,
    private readonly handlers: DoorVoiceBridgeHandlers = {},
  ) {
    let initialEpoch: unknown = 0;
    try {
      initialEpoch = session?.accept?.epoch;
    } catch {
      // REASON: Hostile session accept getters fail closed to epoch 0.
      initialEpoch = 0;
    }
    this.replyEpoch = isValidU16Epoch(initialEpoch) ? initialEpoch : 0;
    this.replyFence.advance(this.replyEpoch);
  }

  get currentReplyEpoch(): number {
    return this.replyEpoch;
  }

  bumpMicEpoch(): number {
    this.micEpoch = (this.micEpoch + 1) & 0xffff;
    this.micSamplesInEpoch = 0;
    return this.micEpoch;
  }

  async sendMicPcmFrame(pcm: Int16Array, flags = 0): Promise<number> {
    assertValidMicInput(pcm, flags);
    const packets: Bytes[] = [];
    this.encoder.encodeFrame(pcm, (packet) => packets.push(packet));

    let sent = 0;
    for (const packet of packets) {
      const frame = encodeMicPacketFrame(
        packet,
        flags,
        this.micEpoch,
        this.micSeq >>> 0,
        this.micSamplesInEpoch >>> 0,
      );
      await this.session.sendMedia(frame);
      this.micSeq = (this.micSeq + 1) >>> 0;
      this.micSamplesInEpoch = (this.micSamplesInEpoch + VOICE_FRAME_SAMPLES) >>> 0;
      sent += 1;
    }
    return sent;
  }

  async sendMicMark(): Promise<number> {
    const seq = this.micSeq >>> 0;
    await this.session.sendControl(JSON.stringify({ voice: 'mic_mark', seq }));
    return seq;
  }

  async sendControlAfterMic(frame: DoorProtocolFrame): Promise<void> {
    const serialized = serializeControlFrame(frame);
    if (serialized === null) return;
    await this.sendMicMark();
    await this.session.sendControl(serialized);
  }

  async requestReplyStreamFallback(nextExpectedSeq: number): Promise<boolean> {
    if (
      this.replyStreamRequested ||
      typeof nextExpectedSeq !== 'number' ||
      !Number.isInteger(nextExpectedSeq) ||
      nextExpectedSeq < 0 ||
      nextExpectedSeq > 0xffff_ffff
    ) {
      return false;
    }
    this.replyStreamRequested = true;
    try {
      await this.session.sendControl(
        JSON.stringify({ voice: 'media_mode', dir: 'down', to: 'stream', seq: nextExpectedSeq >>> 0 }),
      );
      return true;
    } catch (error) {
      this.replyStreamRequested = false;
      throw error;
    }
  }

  private dispatchTypedControlFrame(parsed: object, frameType: string, rawText: string): void {
    this.replyEpoch = replyEpochAfter(frameType, this.replyEpoch);
    this.replyFence.advance(this.replyEpoch);
    if (frameType === 'door_pins') {
      const pinsProp = readOwnProp(parsed, 'pins');
      if (pinsProp.ok) invokeBridgeHandler(this.handlers, 'onPinsUpdate', [pinsProp.value]);
    }
    // SAFETY: `parsed` was checked to be a non-null JSON object with own string `type`, so its members are JSON values.
    invokeBridgeHandler(this.handlers, 'onProtocolFrame', [parsed as DoorProtocolFrame, rawText]);
  }

  handleControlText(rawText: string): void {
    const parsed = parseControlObject(rawText);
    if (parsed === null) return;
    const frameTypeProp = readOwnProp(parsed, 'type');
    if (frameTypeProp.ok && typeof frameTypeProp.value === 'string') {
      this.dispatchTypedControlFrame(parsed, frameTypeProp.value, rawText);
      return;
    }
    const doorPinsProp = readOwnProp(parsed, 'door_pins');
    if (doorPinsProp.ok) {
      invokeBridgeHandler(this.handlers, 'onPinsUpdate', [doorPinsProp.value]);
    }
  }

  handleReplyMedia(header: MediaHeader, packet: Uint8Array): void {
    if (!(packet instanceof Uint8Array)) return;
    const meta = readReplyMediaHeader(header);
    if (meta === null || meta.kind !== MEDIA_KIND_REPLY || !isValidU16Epoch(meta.epoch)) return;
    const epoch = meta.epoch;
    if (!this.replyFence.admit(epoch)) return;
    this.replyEpoch = epoch;
    try {
      this.decoder.decodePacket(packet, (pcm) => {
        const trimmed = this.lookahead.trim(epoch, pcm);
        if (trimmed.length > 0) invokeBridgeHandler(this.handlers, 'onReplyPcm', [trimmed, header]);
      });
    } catch {
      // REASON: Decoder errors on malformed reply packets must not tear down the transport receive loop.
    }
  }
}
