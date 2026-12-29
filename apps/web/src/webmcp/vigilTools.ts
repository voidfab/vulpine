import type { ReadingAction } from '@voidfab/vulpine-protocol';
import {
  hasLoneSurrogate,
  hasUnsafeControlOrInvisible,
  hasUnsafeMultilineControlOrInvisible,
  stripUnsafeEscapesAndInvisibles,
} from '@voidfab/vulpine-voice-client';

const MAX_UTTERANCE_CHARS = 4000;
const MAX_SPEAK_CHARS = 4000;
const MAX_ROOM_CHARS = 128;
const MAX_READ_URL_CHARS = 2048;
const MAX_READ_TEXT_CHARS = 20000;
const MAX_REQUEST_ID_CHARS = 64;
const MAX_ERROR_CHARS = 256;
const UTTERANCE_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const EMOJI_ZWJ_RE = /(?<=\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}]|\uFE0F)\u200d(?=\p{Extended_Pictographic})/gu;

const READING_ACTIONS = ['pause', 'resume', 'next', 'previous', 'restart', 'stop', 'where'] as const satisfies readonly ReadingAction[];
const _EXHAUSTIVE_READING_ACTIONS: Record<ReadingAction, true> = {
  pause: true,
  resume: true,
  next: true,
  previous: true,
  restart: true,
  stop: true,
  where: true,
};
void _EXHAUSTIVE_READING_ACTIONS;

const READING_ACTION_MAP: ReadonlyMap<string, ReadingAction> = new Map(
  READING_ACTIONS.map((action) => [action, action]),
);

const ALLOWED_EMPTY_KEYS: readonly string[] = [];
const ALLOWED_SEND_UTTERANCE_KEYS: readonly string[] = ['text', 'utteranceId'];
const ALLOWED_SPEAK_TEXT_KEYS: readonly string[] = ['text', 'room'];
const ALLOWED_START_READ_KEYS: readonly string[] = ['url', 'text', 'restart', 'requestId'];
const ALLOWED_READING_CONTROL_KEYS: readonly string[] = ['action', 'requestId'];

export interface WebMcpInputSchema {
  readonly type: 'object';
  readonly properties: object;
  readonly required?: readonly string[];
  readonly additionalProperties: false;
}

export interface WebMcpToolAnnotations {
  readonly readOnlyHint?: boolean;
}

export type WebMcpToolResult =
  | { readonly ok: true; readonly accepted: true }
  | { readonly ok: false; readonly accepted: false; readonly error: string };

export interface ModelContextTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: WebMcpInputSchema;
  readonly annotations?: WebMcpToolAnnotations;
  execute(input: unknown): Promise<WebMcpToolResult>;
}

export interface ModelContextLike {
  registerTool(tool: ModelContextTool, options?: { signal?: AbortSignal }): Promise<void> | void;
}

export interface VigilWebMcpClient {
  sendUtterance(text: string, options?: { utteranceId?: string }): boolean;
  speakText(text: string, room?: string): boolean;
  startRead(source: { url?: string; text?: string; restart?: boolean; requestId?: string }): boolean;
  readingControl(action: ReadingAction, requestId?: string): boolean;
  interrupt(): boolean | void;
  requestState(): boolean;
  newSession(): boolean | void;
}

function invalidArgs(): WebMcpToolResult {
  return { ok: false, accepted: false, error: 'invalid_arguments' };
}

function abortedResult(): WebMcpToolResult {
  return { ok: false, accepted: false, error: 'aborted' };
}

function isPlainPrototype(proto: unknown): boolean {
  if (proto === null || proto === Object.prototype) return true;
  if (typeof proto !== 'object' || Object.getPrototypeOf(proto) !== null) return false;
  return Object.hasOwn(proto, 'hasOwnProperty');
}

function readOwnAllowedEntries(input: object, allowed: ReadonlySet<string>): Map<string, unknown> | null {
  const out = new Map<string, unknown>();
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== 'string' || !allowed.has(key)) return null;
    if (!Object.prototype.propertyIsEnumerable.call(input, key)) return null;
    out.set(key, Reflect.get(input, key, input));
  }
  return out;
}

function parsePlainObject(input: unknown, allowedKeys: readonly string[]): Map<string, unknown> | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
  try {
    if (!isPlainPrototype(Object.getPrototypeOf(input))) return null;
    return readOwnAllowedEntries(input, new Set(allowedKeys));
  } catch {
    // REASON: Hostile proxies or throwing getters must resolve as invalid_arguments rather than throwing synchronously.
    return null;
  }
}

function parseTrimmedString(value: unknown, maxChars: number): string | null {
  if (typeof value !== 'string' || value.length > maxChars || hasLoneSurrogate(value)) return null;
  const candidate = value.includes('\u200d') ? value.replace(EMOJI_ZWJ_RE, '') : value;
  if (hasUnsafeMultilineControlOrInvisible(candidate)) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseSafeIdentifier(value: unknown, maxChars: number): string | null {
  if (typeof value !== 'string' || value.length > maxChars || hasUnsafeControlOrInvisible(value) || hasLoneSurrogate(value)) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseUtteranceId(value: unknown): string | null {
  return typeof value === 'string' && UTTERANCE_ID_RE.test(value) ? value : null;
}

function parseBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function tryParseUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    // REASON: Non-URL strings are rejected cleanly as invalid_arguments.
    return null;
  }
}

function isAllowedHttpUrl(parsed: URL): boolean {
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (!parsed.hostname || parsed.username || parsed.password) return false;
  return true;
}

function parseHttpUrl(value: unknown, maxChars: number): string | null {
  const trimmed = parseSafeIdentifier(value, maxChars);
  if (!trimmed || /\s/.test(trimmed) || trimmed.includes('\\')) return null;
  const parsed = tryParseUrl(trimmed);
  return parsed && isAllowedHttpUrl(parsed) ? trimmed : null;
}

function parseReadingAction(value: unknown): ReadingAction | null {
  return typeof value === 'string' ? READING_ACTION_MAP.get(value) ?? null : null;
}

function parseOptional<T>(
  args: ReadonlyMap<string, unknown>,
  key: string,
  parser: (value: unknown) => T | null,
): { readonly ok: true; readonly value: T | undefined } | { readonly ok: false } {
  const raw = args.get(key);
  if (raw === undefined) return { ok: true, value: undefined };
  const parsed = parser(raw);
  return parsed === null ? { ok: false } : { ok: true, value: parsed };
}

function readErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return '';
  try {
    return typeof error.message === 'string' ? error.message : '';
  } catch {
    // REASON: Hostile Error subclasses with throwing message getters must not escape executeGuarded.
    return '';
  }
}

function sanitizeErrorMessage(raw: string): string {
  const cleaned = stripUnsafeEscapesAndInvisibles(raw.slice(0, MAX_ERROR_CHARS * 4), 'space')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ERROR_CHARS)
    .trim();
  return cleaned || 'execution_failed';
}

function executeGuarded(
  signal: AbortSignal,
  run: () => boolean | void,
): Promise<WebMcpToolResult> {
  if (signal.aborted) {
    return Promise.resolve(abortedResult());
  }
  try {
    const result = run();
    if (result === false) {
      return Promise.resolve({ ok: false, accepted: false, error: 'not_authorized_or_disconnected' });
    }
    return Promise.resolve({ ok: true, accepted: true });
  } catch (error) {
    return Promise.resolve({ ok: false, accepted: false, error: sanitizeErrorMessage(readErrorMessage(error)) });
  }
}

function runValidatedTool<T>(
  signal: AbortSignal,
  input: unknown,
  allowedKeys: readonly string[],
  parseArgs: (args: ReadonlyMap<string, unknown>) => T | null,
  run: (parsed: T) => boolean | void,
): Promise<WebMcpToolResult> {
  if (signal.aborted) return Promise.resolve(abortedResult());
  const args = parsePlainObject(input, allowedKeys);
  if (!args) return Promise.resolve(invalidArgs());
  const parsed = parseArgs(args);
  if (parsed === null) return Promise.resolve(invalidArgs());
  return executeGuarded(signal, () => run(parsed));
}

function parseSendUtteranceArgs(
  args: ReadonlyMap<string, unknown>,
): { readonly text: string; readonly utteranceId?: string } | null {
  const text = parseTrimmedString(args.get('text'), MAX_UTTERANCE_CHARS);
  if (!text) return null;
  const utteranceId = parseOptional(args, 'utteranceId', parseUtteranceId);
  if (!utteranceId.ok) return null;
  return utteranceId.value !== undefined ? { text, utteranceId: utteranceId.value } : { text };
}

function parseSpeakTextArgs(
  args: ReadonlyMap<string, unknown>,
): { readonly text: string; readonly room?: string } | null {
  const text = parseTrimmedString(args.get('text'), MAX_SPEAK_CHARS);
  if (!text) return null;
  const room = parseOptional(args, 'room', (raw) => parseSafeIdentifier(raw, MAX_ROOM_CHARS));
  if (!room.ok) return null;
  return room.value !== undefined ? { text, room: room.value } : { text };
}

function parseStartReadPayload(
  args: ReadonlyMap<string, unknown>,
): { readonly url?: string; readonly text?: string } | null {
  const url = parseOptional(args, 'url', (raw) => parseHttpUrl(raw, MAX_READ_URL_CHARS));
  const text = parseOptional(args, 'text', (raw) => parseTrimmedString(raw, MAX_READ_TEXT_CHARS));
  if (!url.ok || !text.ok) return null;
  if (Boolean(url.value) === Boolean(text.value)) return null;
  return url.value !== undefined ? { url: url.value } : { text: text.value };
}

function parseStartReadOptions(
  args: ReadonlyMap<string, unknown>,
): { readonly restart?: boolean; readonly requestId?: string } | null {
  const restart = parseOptional(args, 'restart', parseBoolean);
  const requestId = parseOptional(args, 'requestId', (raw) => parseSafeIdentifier(raw, MAX_REQUEST_ID_CHARS));
  if (!restart.ok || !requestId.ok) return null;
  return {
    ...(restart.value !== undefined ? { restart: restart.value } : {}),
    ...(requestId.value !== undefined ? { requestId: requestId.value } : {}),
  };
}

function parseStartReadArgs(
  args: ReadonlyMap<string, unknown>,
): { url?: string; text?: string; restart?: boolean; requestId?: string } | null {
  const payload = parseStartReadPayload(args);
  if (!payload) return null;
  const options = parseStartReadOptions(args);
  if (!options) return null;
  return { ...payload, ...options };
}

function parseReadingControlArgs(
  args: ReadonlyMap<string, unknown>,
): { readonly action: ReadingAction; readonly requestId?: string } | null {
  const action = parseReadingAction(args.get('action'));
  if (!action) return null;
  const requestId = parseOptional(args, 'requestId', (raw) => parseSafeIdentifier(raw, MAX_REQUEST_ID_CHARS));
  if (!requestId.ok) return null;
  return requestId.value !== undefined ? { action, requestId: requestId.value } : { action };
}

function emptyObjectTool(
  name: string,
  description: string,
  signal: AbortSignal,
  run: () => boolean | void,
  annotations?: WebMcpToolAnnotations,
): ModelContextTool {
  return {
    name,
    description,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    ...(annotations ? { annotations } : {}),
    execute(input) {
      return runValidatedTool(signal, input, ALLOWED_EMPTY_KEYS, () => true, () => run());
    },
  };
}

function buildVigilWebMcpTools(client: VigilWebMcpClient, signal: AbortSignal): readonly ModelContextTool[] {
  return [
    {
      name: 'send_utterance',
      description: 'Send a text utterance turn through the active Vigil gateway session.',
      inputSchema: {
        type: 'object',
        properties: {
          text: {
            type: 'string',
            description: 'Non-empty utterance text to send to the assistant.',
            minLength: 1,
            maxLength: MAX_UTTERANCE_CHARS,
          },
          utteranceId: {
            type: 'string',
            description: 'Optional client-supplied utterance identifier.',
            minLength: 1,
            maxLength: MAX_REQUEST_ID_CHARS,
            pattern: '^[A-Za-z0-9._:-]{1,64}$',
          },
        },
        required: ['text'],
        additionalProperties: false,
      },
      execute(input) {
        return runValidatedTool(signal, input, ALLOWED_SEND_UTTERANCE_KEYS, parseSendUtteranceArgs, (parsed) =>
          parsed.utteranceId !== undefined
            ? client.sendUtterance(parsed.text, { utteranceId: parsed.utteranceId })
            : client.sendUtterance(parsed.text),
        );
      },
    },
    {
      name: 'speak_text',
      description: 'Speak text directly via gateway TTS in the active session or a target room.',
      inputSchema: {
        type: 'object',
        properties: {
          text: {
            type: 'string',
            description: 'Non-empty text to speak aloud.',
            minLength: 1,
            maxLength: MAX_SPEAK_CHARS,
          },
          room: {
            type: 'string',
            description: 'Optional target room name.',
            minLength: 1,
            maxLength: MAX_ROOM_CHARS,
          },
        },
        required: ['text'],
        additionalProperties: false,
      },
      execute(input) {
        return runValidatedTool(signal, input, ALLOWED_SPEAK_TEXT_KEYS, parseSpeakTextArgs, (parsed) =>
          parsed.room !== undefined ? client.speakText(parsed.text, parsed.room) : client.speakText(parsed.text),
        );
      },
    },
    {
      name: 'start_read',
      description: 'Start or resume reading a URL or provided text aloud through the gateway.',
      inputSchema: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: 'URL to fetch and read aloud.',
            minLength: 1,
            maxLength: MAX_READ_URL_CHARS,
          },
          text: {
            type: 'string',
            description: 'Inline text passage to read aloud.',
            minLength: 1,
            maxLength: MAX_READ_TEXT_CHARS,
          },
          restart: {
            type: 'boolean',
            description: 'Restart from the beginning instead of resuming.',
          },
          requestId: {
            type: 'string',
            description: 'Optional correlation request identifier.',
            minLength: 1,
            maxLength: MAX_REQUEST_ID_CHARS,
          },
        },
        additionalProperties: false,
      },
      execute(input) {
        return runValidatedTool(signal, input, ALLOWED_START_READ_KEYS, parseStartReadArgs, (source) =>
          client.startRead(source),
        );
      },
    },
    {
      name: 'reading_control',
      description: 'Control an active gateway reading session.',
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            description: 'Reading control action.',
            enum: READING_ACTIONS,
          },
          requestId: {
            type: 'string',
            description: 'Optional correlation request identifier.',
            minLength: 1,
            maxLength: MAX_REQUEST_ID_CHARS,
          },
        },
        required: ['action'],
        additionalProperties: false,
      },
      execute(input) {
        return runValidatedTool(signal, input, ALLOWED_READING_CONTROL_KEYS, parseReadingControlArgs, (parsed) =>
          parsed.requestId !== undefined
            ? client.readingControl(parsed.action, parsed.requestId)
            : client.readingControl(parsed.action),
        );
      },
    },
    emptyObjectTool(
      'interrupt',
      'Interrupt the current assistant reply or speech output.',
      signal,
      () => client.interrupt(),
    ),
    emptyObjectTool(
      'request_state',
      'Request the current gateway session state snapshot.',
      signal,
      () => client.requestState(),
      { readOnlyHint: true },
    ),
    emptyObjectTool(
      'new_session',
      'End the current gateway session and start a fresh one.',
      signal,
      () => client.newSession(),
    ),
  ];
}

function resolveRegisterTool(candidate: unknown): ModelContextLike | undefined {
  if (typeof candidate !== 'object' || candidate === null) return undefined;
  try {
    const registerTool: unknown = Reflect.get(candidate, 'registerTool');
    if (typeof registerTool !== 'function') return undefined;
    return {
      registerTool: (tool, options) => Reflect.apply(registerTool, candidate, [tool, options]),
    };
  } catch {
    // REASON: Hostile or restricted modelContext objects with throwing registerTool getters degrade to no-op.
    return undefined;
  }
}

function readNavigatorModelContext(): ModelContextLike | undefined {
  try {
    if (typeof navigator === 'undefined' || !('modelContext' in navigator)) return undefined;
    return resolveRegisterTool(navigator.modelContext);
  } catch {
    // REASON: Restricted frames may deny navigator.modelContext property access; degrade to no-op.
    return undefined;
  }
}

export function registerVigilWebMcpTools(
  client: VigilWebMcpClient,
  modelContext?: ModelContextLike,
): () => void {
  if (typeof client !== 'object' || client === null) {
    return () => {};
  }
  const target = arguments.length >= 2 ? resolveRegisterTool(modelContext) : readNavigatorModelContext();
  if (!target) {
    return () => {};
  }

  const controller = new AbortController();
  const tools = buildVigilWebMcpTools(client, controller.signal);
  const registrations = tools.map((tool) => {
    try {
      return Promise.resolve(target.registerTool(tool, { signal: controller.signal }));
    } catch (error) {
      return Promise.reject(error);
    }
  });

  void Promise.allSettled(registrations);

  return () => {
    controller.abort();
  };
}
