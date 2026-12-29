import React, { act } from 'react';
import { afterEach, describe, expect, test } from 'bun:test';
import type { ServerEvent } from '@voidfab/vulpine-protocol';
import type { useVigilSession as SessionHook } from '../src/session/useVigilSession';
import { transcriptToVerbatimText } from '../src/transcriptText';
import { startGatewayFixture, type GatewayFixture } from './gatewayFixture';
import { installDom, waitFor, type Dom } from './dom/harness';

type JsonValue = string | number | boolean | null | undefined | readonly JsonValue[] | { [key: string]: JsonValue };
type JsonRecord = Record<string, JsonValue>;

const ORIGIN = 'http://127.0.0.1:5998';
const GATEWAY = 'ws://127.0.0.1:1/burst-history-fixture';
const TYPED_REPLY = 'Typed **reply**.\n\n```ts\n  keepIndent();\n```';

const built = await Bun.build({
  entrypoints: [new URL('../src/session/useVigilSession.ts', import.meta.url).pathname],
  target: 'bun', packages: 'external', write: false, loader: { '.svg': 'text' },
  define: {
    'import.meta.glob': '__emptyViteGlob',
    'import.meta.env': JSON.stringify({ VITE_VULPINE_VIGIL_AUTO_MIC: 'false', VITE_VULPINE_GATEWAY_URL: GATEWAY }),
  },
  banner: 'const __emptyViteGlob = () => ({});',
  plugins: [{ name: 'external-absolute-imports', setup(build) {
    build.onResolve({ filter: /^[^./]/ }, (args) => ({ path: Bun.resolveSync(args.path, args.resolveDir), external: true }));
  } }],
});
if (!built.success) throw new AggregateError(built.logs, 'Could not compile the actual Vigil session hook');
const { useVigilSession } = /* SAFETY: test fixture narrows runtime value to asserted type */ await import(`data:text/javascript;base64,${Buffer.from(await built.outputs[0]!.text()).toString('base64')}`) as { useVigilSession: typeof SessionHook };
type Session = ReturnType<typeof useVigilSession>;

const nativeSocket = globalThis.WebSocket;
const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
const forbidden: string[] = [];
let dom: Dom | undefined;
let fixture: GatewayFixture | undefined;
let current: Session | undefined;
const sockets: WebSocket[] = [];
const received = new Map<string, number>();
let closed = 0;

const key = (event: { type: string; turn_id?: string }) => `${event.type}:${event.turn_id ?? ''}`;
function put(name: string, value: unknown) {
  if (!savedGlobals.has(name)) savedGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}
function blocked(name: string): never {
  forbidden.push(name);
  throw new Error(`Physical media/network forbidden in burst-history test: ${name}`);
}
const read = () => {
  if (!current) throw new Error('Session has not rendered');
  return current;
};
const dialog = () => read().transcript.filter((line) => line.speaker !== 'System');
const replies = () => dialog().filter((line) => line.speaker !== 'You').map((line) => line.text);
const copy = () => transcriptToVerbatimText(dialog());

async function batch(run: () => Promise<void>) {
  const previous = (/* SAFETY: test harness narrows host global for isolated check */ globalThis as JsonRecord).IS_REACT_ACT_ENVIRONMENT;
  put('IS_REACT_ACT_ENVIRONMENT', true);
  try { await act(run); } finally { put('IS_REACT_ACT_ENVIRONMENT', previous); }
}

async function receive(events: ServerEvent[]) {
  const last = key(events[events.length - 1]!);
  const target = (received.get(last) ?? 0) + events.filter((event) => key(event) === last).length;
  for (const event of events) expect(fixture!.push(event)).toBe(1);
  await waitFor(() => (received.get(last) ?? 0) >= target, 2000, 'loopback burst delivery');
}
const deliver = (events: ServerEvent[]) => batch(() => receive(events));

async function mount(search = '', inspectDom?: (dom: Dom) => void) {
  for (const name of ['WebSocket', 'AudioContext', 'webkitAudioContext', 'Audio', 'fetch', 'IS_REACT_ACT_ENVIRONMENT'])
    savedGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  dom = await installDom(`${ORIGIN}/${search}`);
  inspectDom?.(dom);
  fixture = startGatewayFixture({ origin: ORIGIN, lifetimeMs: 0, typedReply: TYPED_REPLY, features: ['observe_session'] });
  const OriginSocket = /* SAFETY: test double models host platform interface */ nativeSocket as typeof WebSocket & {
    new(url: string, options: { headers: Record<string, string> }): WebSocket;
  };
  class LoopbackSocket extends OriginSocket {
    constructor(url: string) {
      if (url !== GATEWAY) blocked('unowned WebSocket');
      super(fixture!.url, { headers: { Origin: ORIGIN } });
      sockets.push(this);
      this.addEventListener('message', (message) => {
        if (typeof message.data !== 'string') blocked('binary audio');
        const event = /* SAFETY: test fixture JSON matches target schema */ JSON.parse(message.data) as ServerEvent;
        const name = key(event);
        received.set(name, (received.get(name) ?? 0) + 1);
      });
      this.addEventListener('close', () => { closed += 1; });
    }
  }
  put('WebSocket', LoopbackSocket);
  for (const name of ['AudioContext', 'webkitAudioContext', 'Audio']) {
    const NoMedia = class { constructor() { blocked(name); } };
    put(name, NoMedia);
    Object.defineProperty(dom.window, name, { configurable: true, value: NoMedia });
  }
  const noFetch = () => blocked('fetch');
  put('fetch', noFetch);
  Object.defineProperty(dom.window, 'fetch', { configurable: true, value: noFetch });
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
    getUserMedia: () => blocked('getUserMedia'), getDisplayMedia: () => blocked('getDisplayMedia'),
    enumerateDevices: async () => [], addEventListener() {}, removeEventListener() {},
  } });
  Object.defineProperty(navigator, 'permissions', { configurable: true, value: undefined });
  function Probe() { current = useVigilSession(); return null; }
  await dom.render(<Probe />);
  await waitFor(() => !!current?.connected && !!current.sessionId, 2000, 'actual hook admission');
  expect(read().autoMicEnabled).toBe(false);
  expect(read().error).toBeNull();
}

afterEach(async () => {
  try {
    await dom?.uninstall();
    fixture?.stop();
  } finally {
    for (const [name, descriptor] of savedGlobals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    savedGlobals.clear();
    dom = undefined; fixture = undefined; current = undefined;
    sockets.length = 0; received.clear(); closed = 0;
    expect(forbidden.splice(0)).toEqual([]);
  }
});

function turn(n: number, text: string): ServerEvent[] {
  const turnId = `burst-turn-${n}`;
  const middle = Math.ceil(text.length / 2);
  return [
    { type: 'user_transcript', session_id: read().sessionId, text: `question-${n}`, final: true, confidence: null },
    { type: 'turn_started', turn_id: turnId, character: null, persona: null },
    { type: 'assistant_delta', turn_id: turnId, delta: text.slice(0, middle) },
    { type: 'assistant_delta', turn_id: turnId, delta: text.slice(middle) },
    { type: 'turn_completed', turn_id: turnId },
  ];
}
const BODIES = [
  'one **bold** answer',
  'two `inline code` answer',
  'three\n\n- first\n- second',
  'four\n\n```ts\n  indented();\n    deeper();\n```',
  'five\n\n| A | B |\n| - | - |\n| x | y |',
  'six  spaces\nand a hard break  \nnext line',
  'seven [link](https://example.invalid/seven) & <raw>',
  'eight\r\n\r\n> quote\r\n\r\nlast **answer**',
];

describe('completed history through the mounted Vigil session hook and actual Client Core', () => {
  test('idle and text-only replies never start physical output-mouth polling', async () => {
    const intervals: number[] = [];
    await mount('', ({ window }) => {
      const schedule = window.setInterval.bind(window);
      window.setInterval = (...args: Parameters<typeof schedule>) => {
        intervals.push(Number(args[1] ?? 0));
        return schedule(...args);
      };
    });
    expect(intervals).not.toContain(33);
    await batch(async () => {
      expect(read().sendTypedText('A controlled text-only reply.')).toBe(true);
    });
    await waitFor(() => replies().includes(TYPED_REPLY), 2000, 'text-only reply without playback');
    expect(intervals).not.toContain(33);
    expect(read().outputLevel).toBe(0);
  });

  for (const mode of ['burst', 'paced'] as const) {
    test(`${mode}: eight distinct completed bodies survive queued updates and verbatim Copy`, async () => {
      await mount();
      const turns = BODIES.map((text, n) => turn(n + 1, text));
      if (mode === 'burst') await deliver(turns.flat());
      else for (const events of turns) await deliver(events);
      expect(read().turnLog.turns.filter((entry) => entry.replyDone).map((entry) => entry.reply)).toEqual(BODIES);
      expect(replies()).toEqual(BODIES);
      expect(dialog().map((line) => line.text)).toEqual(BODIES.flatMap((text, n) => [`question-${n + 1}`, text]));
      expect(copy()).toBe(BODIES.map((text, n) => `YOU\nquestion-${n + 1}\n\nOPERATOR\n${text}`).join('\n\n'));
      expect(read().assistantResponse).toBe(BODIES[BODIES.length - 1]!);
    });
  }

  test('streaming remains incremental, ignores empty deltas, and keeps inner Markdown bytes on completion', async () => {
    await mount();
    const turnId = 'streaming-turn';
    await deliver([{ type: 'turn_started', turn_id: turnId, character: null, persona: null }]);
    expect(replies()).toEqual(['']);
    expect(read().assistantResponse).toBe('...');
    await deliver([{ type: 'assistant_delta', turn_id: turnId, delta: '' }]);
    expect(replies()).toEqual(['']);
    expect(read().assistantResponse).toBe('...');
    const first = ' \nfirst **chunk**';
    await deliver([{ type: 'assistant_delta', turn_id: turnId, delta: first }]);
    expect(replies()).toEqual([first.trimStart()]);
    expect(read().assistantResponse).toBe(first);
    const rest = '\n\n```ts\n  nested();\n    deeper();\n```  \n';
    await deliver([{ type: 'assistant_delta', turn_id: turnId, delta: rest }]);
    expect(replies()).toEqual([(first + rest).trimStart()]);
    const before = dialog();
    await deliver([{ type: 'turn_completed', turn_id: turnId }]);
    expect(replies()).toEqual([(first + rest).trim()]);
    expect(before[0]!.text).toBe((first + rest).trimStart());
    expect(copy()).toBe(`OPERATOR\n${(first + rest).trim()}`);
  });

  test('a completed body is not replaced by the next turn\'s empty buffer or unfinished stream', async () => {
    await mount();
    await deliver([
      ...turn(1, BODIES[3]!),
      { type: 'turn_started', turn_id: 'unfinished-turn', character: null, persona: null },
    ]);
    expect(replies()).toEqual([BODIES[3]!, '']);
    const completed = dialog()[1]!;
    await deliver([
      { type: 'assistant_delta', turn_id: 'unfinished-turn', delta: 'unfinished **stream**' },
      { type: 'assistant_delta', turn_id: 'unfinished-turn', delta: '' },
    ]);
    expect(replies()).toEqual([BODIES[3]!, 'unfinished **stream**']);
    expect(completed.text).toBe(BODIES[3]!);
    await deliver([
      { type: 'turn_completed', turn_id: 'unfinished-turn' },
      { type: 'turn_started', turn_id: 'empty-turn', character: null, persona: null },
      { type: 'assistant_delta', turn_id: 'empty-turn', delta: '' },
      { type: 'turn_completed', turn_id: 'empty-turn' },
    ]);
    expect(replies()).toEqual([BODIES[3]!, 'unfinished **stream**', '']);
  });

  test('typed echoes stay id-correlated around mixed partial/final users and System rows in a burst', async () => {
    await mount();
    const send = async () => {
      const completion = `turn_completed:fixture-text-${fixture!.state().typedSends.length + 1}`;
      await batch(async () => {
        expect(read().sendTypedText('  same words  ')).toBe(true);
        await waitFor(() => received.has(completion), 2000, 'typed echo/reply through actual Core');
      });
    };
    await send();
    await deliver([
      { type: 'turn_started', turn_id: 'mixed-turn', character: null, persona: null },
      { type: 'assistant_delta', turn_id: 'mixed-turn', delta: 'spoken **first**' },
      { type: 'user_transcript', session_id: read().sessionId, text: 'partial only', final: false, confidence: null },
      { type: 'model_changed', model: 'fixture-model' },
      { type: 'user_transcript', session_id: read().sessionId, text: 'spoken final', final: true, confidence: null },
      { type: 'assistant_delta', turn_id: 'mixed-turn', delta: '\n\n  second line' },
      { type: 'turn_completed', turn_id: 'mixed-turn' },
      ...turn(3, BODIES[4]!),
    ]);
    await send();
    expect(replies()).toEqual([TYPED_REPLY, 'spoken **first**\n\n  second line', BODIES[4]!, TYPED_REPLY]);
    expect(dialog().filter((line) => line.speaker === 'You').map((line) => line.text)).toEqual(['same words', 'spoken final', 'question-3', 'same words']);
    expect(copy()).not.toContain('partial only');
    const sends = fixture!.state().typedSends;
    expect(sends.map((entry) => entry.text)).toEqual(['same words', 'same words']);
    expect(new Set(sends.map((entry) => entry.utteranceId)).size).toBe(2);
    expect(sends.every((entry) => !entry.hasSttSource)).toBe(true);
    const typed = read().turnLog.turns.flatMap((entry) => entry.user?.typed ? [entry.user] : []);
    expect(typed).toHaveLength(2);
    expect(typed.map((entry) => entry.utteranceId)).toEqual(sends.map((entry) => entry.utteranceId));
    expect(typed.every((entry) => !entry.pending)).toBe(true);
    expect(read().llmModel).toBe('fixture-model');
  });

  for (const oldPhase of ['thinking', 'speaking'] as const) {
    test(`${oldPhase}: completion queued before loss survives buffer retirement and quiet automatic reconnect`, async () => {
      await mount();
      const original = read().sessionId;
      const oldSocket = sockets[sockets.length - 1]!;
      const lateMessage = oldSocket.onmessage;
      await batch(async () => {
        await receive([
          ...turn(1, BODIES[3]!),
          ...turn(2, BODIES[4]!),
          { type: 'phase', phase: oldPhase },
          { type: 'user_transcript', session_id: original, text: 'retired partial', final: false, confidence: null },
        ]);
        const beforeClose = closed;
        expect(fixture!.closeClients(1001, 'going_away')).toBe(1);
        await waitFor(() => closed > beforeClose, 2000, 'actual transport loss');
      });
      expect(replies()).toEqual([BODIES[3]!, BODIES[4]!]);
      expect(read().phase).toBe('idle');
      expect(read().liveCaption).toBe('');
      expect(read().assistantResponse).toBe('');
      expect(read().sessionId).toBe('');
      expect(read().turnLog.partial).toBeNull();
      expect(read().sendTypedText('offline draft must not queue')).toBe(false);
      const history = copy();
      const phases = received.get('phase:');
      await waitFor(() => read().connected && !!read().sessionId && read().sessionId !== original, 3000, 'quiet automatic resume');
      expect(received.get('phase:')).toBe(phases);
      expect(read().phase).toBe('idle');
      expect(read().liveCaption).toBe('');
      expect(read().assistantResponse).toBe('');
      expect(copy()).toBe(history);
      expect(fixture!.state().admissions.map((entry) => entry.ownerMode)).toEqual(['fresh', 'resume']);
      expect(fixture!.state().admissions.map((entry) => entry.leaseGeneration)).toEqual([1, 2]);
      expect(fixture!.state().typedSends).toEqual([]);
      await batch(async () => {
        lateMessage?.call(oldSocket, new MessageEvent('message', { data: JSON.stringify({ type: 'assistant_delta', turn_id: 'burst-turn-2', delta: 'STALE BODY' }) }));
        lateMessage?.call(oldSocket, new MessageEvent('message', { data: JSON.stringify({ type: 'phase', phase: oldPhase }) }));
        await Promise.resolve();
      });
      expect(copy()).toBe(history);
      expect(read().phase).toBe('idle');
      await batch(async () => {
        expect(read().sendTypedText('deliberate after resume')).toBe(true);
        await waitFor(() => received.has('turn_completed:fixture-text-1'), 2000, 'post-resume deliberate reply');
      });
      expect(replies()).toEqual([BODIES[3]!, BODIES[4]!, TYPED_REPLY]);
      expect(fixture!.state().typedSends.map((entry) => entry.text)).toEqual(['deliberate after resume']);
    });
  }

  test('explicit rebind preserves queued completed history and does not leak an unfinished reply into its successor', async () => {
    await mount();
    const original = read().sessionId;
    await batch(async () => {
      await receive([
        ...turn(1, BODIES[0]!),
        { type: 'turn_started', turn_id: 'retired-unfinished', character: null, persona: null },
        { type: 'assistant_delta', turn_id: 'retired-unfinished', delta: 'unfinished old response' },
      ]);
      read().reconnect();
    });
    await waitFor(() => read().connected && !!read().sessionId && read().sessionId !== original, 2000, 'explicit rebind admission');
    expect(replies()).toEqual([BODIES[0]!, 'unfinished old response']);
    expect(read().assistantResponse).toBe('');
    expect(read().phase).toBe('idle');
    const history = dialog();
    await deliver(turn(2, BODIES[1]!));
    expect(replies()).toEqual([BODIES[0]!, 'unfinished old response', BODIES[1]!]);
    expect(history.map((line) => line.text)).toEqual(['question-1', BODIES[0]!, 'unfinished old response']);
    expect(fixture!.state().typedSends).toEqual([]);
  });

  test('text-only observation keeps burst bodies marked and separate, without capture or mutation sends', async () => {
    await mount('?observe=qa-observed');
    await waitFor(() => read().observing === 'qa-observed', 2000, 'read-only observation');
    const bodies = BODIES.slice(3, 5);
    await deliver(bodies.flatMap((body, n) => turn(n + 1, body)).map((event): ServerEvent => ({
      type: 'observed', session_id: 'qa-observed', event,
    })));
    const observed = dialog().filter((line) => line.observed);
    expect(observed.filter((line) => line.turnId).map((line) => line.text)).toEqual(bodies);
    expect(observed.every((line) => line.speaker.startsWith('◦ '))).toBe(true);
    expect(copy()).toContain(`◦ FOX\n${bodies[0]}`);
    expect(read().sessionId).not.toBe('qa-observed');
    expect(read().assistantResponse).toBe('Awaiting frequency activation.');
    expect(read().phase).toBe('idle');
    expect(fixture!.state().admissions[0]?.binaryAudio).toBe(false);
    expect(fixture!.state().typedSends).toEqual([]);
  });
});
