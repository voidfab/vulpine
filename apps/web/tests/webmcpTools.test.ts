import { expect, test } from 'bun:test';
import type { ReadingAction } from '@voidfab/vulpine-protocol';
import { RustVoiceGatewayClient } from '../src/services/gatewayClient';
import {
  registerVigilWebMcpTools,
  type ModelContextLike,
  type ModelContextTool,
  type VigilWebMcpClient,
} from '../src/webmcp/vigilTools';
import { waitFor } from './dom/harness';
import { mountLiveVigilSession } from './dom/sessionHarness';

type RecordedCall = {
  method: string;
  args: unknown[];
};

function createMockClient(overrides?: Partial<VigilWebMcpClient>): {
  client: VigilWebMcpClient;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const client: VigilWebMcpClient = {
    sendUtterance(text, options) {
      calls.push({ method: 'sendUtterance', args: [text, options] });
      return true;
    },
    speakText(text, room) {
      calls.push({ method: 'speakText', args: [text, room] });
      return true;
    },
    startRead(source) {
      calls.push({ method: 'startRead', args: [source] });
      return true;
    },
    readingControl(action, requestId) {
      calls.push({ method: 'readingControl', args: [action, requestId] });
      return true;
    },
    interrupt() {
      calls.push({ method: 'interrupt', args: [] });
      return true;
    },
    requestState() {
      calls.push({ method: 'requestState', args: [] });
      return true;
    },
    newSession() {
      calls.push({ method: 'newSession', args: [] });
      return true;
    },
    ...overrides,
  };
  return { client, calls };
}

function createFakeModelContext(): {
  modelContext: ModelContextLike;
  tools: Map<string, ModelContextTool>;
  signals: Array<AbortSignal | undefined>;
} {
  const tools = new Map<string, ModelContextTool>();
  const signals: Array<AbortSignal | undefined> = [];
  const modelContext: ModelContextLike = {
    registerTool(tool, options) {
      tools.set(tool.name, tool);
      signals.push(options?.signal);
      return Promise.resolve();
    },
  };
  return { modelContext, tools, signals };
}

test('registerVigilWebMcpTools is a safe no-op when modelContext is missing', () => {
  const { client } = createMockClient();
  const cleanup = registerVigilWebMcpTools(client, undefined);
  expect(typeof cleanup).toBe('function');
  expect(() => cleanup()).not.toThrow();
});

test('registers all 7 tools with one shared AbortSignal, readOnlyHint on request_state, and aborts on cleanup', async () => {
  const { client, calls } = createMockClient();
  const { modelContext, tools, signals } = createFakeModelContext();

  const cleanup = registerVigilWebMcpTools(client, modelContext);
  expect(Array.from(tools.keys())).toEqual([
    'send_utterance',
    'speak_text',
    'start_read',
    'reading_control',
    'interrupt',
    'request_state',
    'new_session',
  ]);

  expect(signals).toHaveLength(7);
  const sharedSignal = signals[0];
  expect(sharedSignal).toBeInstanceOf(AbortSignal);
  expect(sharedSignal?.aborted).toBe(false);
  for (const signal of signals) {
    expect(signal).toBe(sharedSignal);
  }

  expect(tools.get('request_state')?.annotations).toEqual({ readOnlyHint: true });

  cleanup();
  expect(sharedSignal?.aborted).toBe(true);

  const afterCleanup = await tools.get('request_state')!.execute({});
  expect(afterCleanup).toEqual({ ok: false, accepted: false, error: 'aborted' });
  expect(calls).toHaveLength(0);
});

test('handles rejected registerTool promises on abort without unhandled rejections', async () => {
  const { client } = createMockClient();
  const modelContext: ModelContextLike = {
    registerTool(_tool, options) {
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    },
  };
  const cleanup = registerVigilWebMcpTools(client, modelContext);
  cleanup();
  await Promise.resolve();
});

test('delegates valid arguments for all 7 tools with normalized inputs', async () => {
  const { client, calls } = createMockClient();
  const { modelContext, tools } = createFakeModelContext();
  registerVigilWebMcpTools(client, modelContext);

  expect(await tools.get('send_utterance')!.execute({ text: '  hello fox  ', utteranceId: 'utt_1:a' })).toEqual({
    ok: true,
    accepted: true,
  });
  expect(await tools.get('speak_text')!.execute({ text: '  tea is ready  ', room: ' kitchen ' })).toEqual({
    ok: true,
    accepted: true,
  });
  expect(
    await tools.get('start_read')!.execute({
      url: ' https://example.com/article ',
      restart: true,
      requestId: 'req-1',
    }),
  ).toEqual({ ok: true, accepted: true });
  expect(await tools.get('start_read')!.execute({ text: '  read this passage  ' })).toEqual({
    ok: true,
    accepted: true,
  });
  expect(await tools.get('reading_control')!.execute({ action: 'pause' satisfies ReadingAction, requestId: 'r2' })).toEqual({
    ok: true,
    accepted: true,
  });
  expect(await tools.get('interrupt')!.execute({})).toEqual({ ok: true, accepted: true });
  expect(await tools.get('request_state')!.execute({})).toEqual({ ok: true, accepted: true });
  expect(await tools.get('new_session')!.execute({})).toEqual({ ok: true, accepted: true });

  expect(calls).toEqual([
    { method: 'sendUtterance', args: ['hello fox', { utteranceId: 'utt_1:a' }] },
    { method: 'speakText', args: ['tea is ready', 'kitchen'] },
    { method: 'startRead', args: [{ url: 'https://example.com/article', restart: true, requestId: 'req-1' }] },
    { method: 'startRead', args: [{ text: 'read this passage' }] },
    { method: 'readingControl', args: ['pause', 'r2'] },
    { method: 'interrupt', args: [] },
    { method: 'requestState', args: [] },
    { method: 'newSession', args: [] },
  ]);
});

test('returns not_authorized_or_disconnected when client returns false and supports void interrupt/newSession', async () => {
  const { client } = createMockClient({
    sendUtterance: () => false,
    speakText: () => false,
    startRead: () => false,
    readingControl: () => false,
    interrupt: () => false,
    requestState: () => false,
    newSession: () => false,
  });
  const { modelContext, tools } = createFakeModelContext();
  registerVigilWebMcpTools(client, modelContext);

  const rejected = { ok: false, accepted: false, error: 'not_authorized_or_disconnected' };
  expect(await tools.get('send_utterance')!.execute({ text: 'hi' })).toEqual(rejected);
  expect(await tools.get('speak_text')!.execute({ text: 'hi' })).toEqual(rejected);
  expect(await tools.get('start_read')!.execute({ text: 'hi' })).toEqual(rejected);
  expect(await tools.get('reading_control')!.execute({ action: 'resume' })).toEqual(rejected);
  expect(await tools.get('interrupt')!.execute({})).toEqual(rejected);
  expect(await tools.get('request_state')!.execute({})).toEqual(rejected);
  expect(await tools.get('new_session')!.execute({})).toEqual(rejected);

  const voidClient: VigilWebMcpClient = {
    ...client,
    interrupt: () => undefined,
    newSession: () => undefined,
  };
  const voidContext = createFakeModelContext();
  registerVigilWebMcpTools(voidClient, voidContext.modelContext);
  expect(await voidContext.tools.get('interrupt')!.execute({})).toEqual({ ok: true, accepted: true });
  expect(await voidContext.tools.get('new_session')!.execute({})).toEqual({ ok: true, accepted: true });
});

test('rejects invalid arguments without calling the client', async () => {
  const { client, calls } = createMockClient();
  const { modelContext, tools } = createFakeModelContext();
  registerVigilWebMcpTools(client, modelContext);

  const invalid = { ok: false, accepted: false, error: 'invalid_arguments' };

  for (const badArgs of [null, undefined, 'hello', 42, ['hello']]) {
    expect(await tools.get('send_utterance')!.execute(badArgs)).toEqual(invalid);
    expect(await tools.get('interrupt')!.execute(badArgs)).toEqual(invalid);
  }

  expect(await tools.get('send_utterance')!.execute({ text: '' })).toEqual(invalid);
  expect(await tools.get('send_utterance')!.execute({ text: '   \n\t  ' })).toEqual(invalid);
  expect(await tools.get('send_utterance')!.execute({ text: 'a'.repeat(4001) })).toEqual(invalid);
  expect(await tools.get('send_utterance')!.execute({ text: 'ok', utteranceId: 'bad id!' })).toEqual(invalid);

  expect(await tools.get('speak_text')!.execute({ text: '   ' })).toEqual(invalid);
  expect(await tools.get('speak_text')!.execute({ text: 'a'.repeat(4001) })).toEqual(invalid);
  expect(await tools.get('speak_text')!.execute({ text: 'ok', room: 'r'.repeat(129) })).toEqual(invalid);

  expect(await tools.get('start_read')!.execute({})).toEqual(invalid);
  expect(await tools.get('start_read')!.execute({ url: '  ', text: '' })).toEqual(invalid);
  expect(await tools.get('start_read')!.execute({ url: 'https://example.com', text: 'both' })).toEqual(invalid);
  expect(await tools.get('start_read')!.execute({ url: 'x'.repeat(2049) })).toEqual(invalid);
  expect(await tools.get('start_read')!.execute({ text: 'x'.repeat(20001) })).toEqual(invalid);
  expect(await tools.get('start_read')!.execute({ text: 'ok', restart: 'yes' })).toEqual(invalid);

  expect(await tools.get('reading_control')!.execute({ action: 'invalid_action' })).toEqual(invalid);
  expect(await tools.get('reading_control')!.execute({})).toEqual(invalid);
  expect(await tools.get('request_state')!.execute({ unexpected: true })).toEqual(invalid);

  expect(calls).toHaveLength(0);
});

test('wraps synchronous client errors cleanly', async () => {
  const { client } = createMockClient({
    requestState() {
      throw new Error('socket_write_failed');
    },
  });
  const { modelContext, tools } = createFakeModelContext();
  registerVigilWebMcpTools(client, modelContext);

  expect(await tools.get('request_state')!.execute({})).toEqual({
    ok: false,
    accepted: false,
    error: 'socket_write_failed',
  });
});

test('RustVoiceGatewayClient satisfies VigilWebMcpClient and useVigilSession wires cleanup', async () => {
  const clientTypeCheck = (realClient: RustVoiceGatewayClient): VigilWebMcpClient => realClient;
  expect(typeof clientTypeCheck).toBe('function');

  const fakeCtx = createFakeModelContext();
  const live = await mountLiveVigilSession({
    handshake: false,
    beforeMount: (dom) => {
      Object.defineProperty(dom.window.navigator, 'modelContext', {
        configurable: true,
        writable: true,
        value: fakeCtx.modelContext,
      });
    },
  });
  try {
    await waitFor(() => fakeCtx.tools.size === 7, 1500, 'WebMCP tools registered by useVigilSession');
    expect(Array.from(fakeCtx.tools.keys())).toEqual([
      'send_utterance',
      'speak_text',
      'start_read',
      'reading_control',
      'interrupt',
      'request_state',
      'new_session',
    ]);
    const signal = fakeCtx.signals[0];
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);

    live.mounted.unmount();
    await waitFor(() => signal?.aborted === true, 1500, 'WebMCP signal aborted on unmount');
    expect(signal?.aborted).toBe(true);
  } finally {
    await live.cleanup();
  }
});

test('blocks prototype leaks, symbol/non-enumerable keys, hostile getters, and poisoned strings/URLs', async () => {
  const { client, calls } = createMockClient();
  const { modelContext, tools } = createFakeModelContext();
  registerVigilWebMcpTools(client, modelContext);
  const invalid = { ok: false, accepted: false, error: 'invalid_arguments' };

  const nullProto = Object.assign(Object.create(null), { text: 'hello' });
  expect(await tools.get('send_utterance')!.execute(nullProto)).toEqual({ ok: true, accepted: true });
  expect(await tools.get('send_utterance')!.execute({ text: 'line1\n\t🦊\u200d🔥' })).toEqual({ ok: true, accepted: true });
  calls.length = 0;

  const inherited = Object.create(Object.assign(Object.create(null), { text: 'spoofed' }));
  const symObj = { text: 'hi', [Symbol('extra')]: 1 };
  const nonEnum = Object.defineProperty({ text: 'hi' }, 'extra', { value: 1, enumerable: false });
  const protoOwn: unknown = JSON.parse('{"__proto__":{"polluted":true},"text":"hi"}');
  let disallowedGetterCalled = false;
  const throwingDisallowed = {
    text: 'hi',
    get evil() {
      disallowedGetterCalled = true;
      throw new Error('boom');
    },
  };
  const throwingAllowed = {
    get text() {
      throw new Error('boom');
    },
  };

  for (const bad of [inherited, symObj, nonEnum, protoOwn, throwingDisallowed, throwingAllowed, new Date()]) {
    expect(await tools.get('send_utterance')!.execute(bad)).toEqual(invalid);
  }
  expect(disallowedGetterCalled).toBe(false);

  for (const badText of ['hi\u0000there', 'hi\u0085there', 'hi\u202ethere', 'hi\u0007there']) {
    expect(await tools.get('send_utterance')!.execute({ text: badText })).toEqual(invalid);
  }
  for (const badRoom of ['room\u0085a', 'room\u202ea', 'room\u200ba', 'room\u2028a']) {
    expect(await tools.get('speak_text')!.execute({ text: 'ok', room: badRoom })).toEqual(invalid);
  }
  for (const badUrl of [
    'https://user:pass@example.com/a',
    'https://user@example.com/a',
    'https://example.com/a b',
    'https://example.com\\evil',
    'https://example.com/\u202ea',
    'javascript:alert(1)',
    'file:///etc/passwd',
  ]) {
    expect(await tools.get('start_read')!.execute({ url: badUrl })).toEqual(invalid);
  }
  for (const badAction of ['toString', '__proto__', 'constructor']) {
    expect(await tools.get('reading_control')!.execute({ action: badAction })).toEqual(invalid);
  }
  expect(calls).toHaveLength(0);
});

test('isolates hostile Error.message getters, sanitizes error output, and guards hostile registerTool/client', async () => {
  const { client } = createMockClient({
    requestState() {
      const err = new Error('ignored');
      Object.defineProperty(err, 'message', {
        get() {
          throw new Error('getter_boom');
        },
      });
      throw err;
    },
    interrupt() {
      throw new Error(`\u001b[31mboom\u001b[0m\n\t\u202e${'x'.repeat(400)}`);
    },
  });
  const { modelContext, tools } = createFakeModelContext();
  registerVigilWebMcpTools(client, modelContext);

  expect(await tools.get('request_state')!.execute({})).toEqual({
    ok: false,
    accepted: false,
    error: 'execution_failed',
  });
  const sanitized = await tools.get('interrupt')!.execute({});
  expect(sanitized.ok).toBe(false);
  if (!sanitized.ok) {
    expect(sanitized.error.startsWith('boom ')).toBe(true);
    expect(sanitized.error.length).toBeLessThanOrEqual(256);
    expect(/[\p{Cc}\u202e]/u.test(sanitized.error)).toBe(false);
  }

  const hostileCtx: ModelContextLike = {
    get registerTool() {
      throw new Error('denied');
    },
  } as never;
  expect(() => registerVigilWebMcpTools(client, hostileCtx)()).not.toThrow();
  expect(() => registerVigilWebMcpTools( null as never, modelContext)()).not.toThrow();
});
