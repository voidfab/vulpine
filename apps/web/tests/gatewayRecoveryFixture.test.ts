import { afterEach, describe, expect, test } from 'bun:test';
import { VoiceGatewayClient, type VoiceClientEvent } from '@voidfab/vulpine-voice-client';
import type { ClientOwnerReceipt, ServerEvent } from '@voidfab/vulpine-protocol';
import { declaredExpressions, startGatewayFixture, type GatewayFixture } from './gatewayFixture';

const ORIGIN = 'http://127.0.0.1:5999';
const NativeSocket = globalThis.WebSocket;
const clients: VoiceGatewayClient[] = [];
const fixtures: GatewayFixture[] = [];
const globals = new Map<string, PropertyDescriptor | undefined>();
afterEach(() => {
  for (const client of clients.splice(0)) client.dispose();
  for (const fixture of fixtures.splice(0)) fixture.stop();
  for (const [name, descriptor] of globals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  globals.clear();
});
function put(name: string, value: unknown) {
  if (!globals.has(name)) globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, value });
}
const fixture = () => {
  const result = startGatewayFixture({ origin: ORIGIN, lifetimeMs: 0, features: ['observe_session'] });
  fixtures.push(result);
  return result;
};
async function until(predicate: () => boolean, what: string, timeout = 2000) {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await Bun.sleep(5);
  }
}
function core(f: GatewayFixture, observer = false) {
  put('window', { addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout });
  put('document', { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' });
  const OriginNative = NativeSocket as typeof NativeSocket & {
    new(url: string, options: { headers: Record<string, string> }): WebSocket;
  };
  class OriginSocket extends OriginNative {
    constructor(url: string) { super(url, { headers: { Origin: ORIGIN } }); }
  }
  put('WebSocket', OriginSocket);
  let saved: ClientOwnerReceipt | null = null;
  const leases: number[] = [];
  const events: VoiceClientEvent[] = [];
  const client = new VoiceGatewayClient({
    url: f.url, clientId: 'vigil-first-use-fixture', agent: 'operator',
    ownerStore: { load: () => saved, save: (_url, receipt) => { saved = receipt; leases.push(receipt.lease_generation); } },
    avatarVocabulary: { set_expression: ['fixture-calm'] },
    reconnectInitialDelayMs: 10, reconnectMaxDelayMs: 20, livenessProbeIdleMs: 0,
    ...(observer ? { kind: 'vigil', role: 'ui', audio: null } : {}),
  });
  clients.push(client);
  client.onEvent((event) => { events.push(event); });
  client.connect();
  return { client, events, leases };
}

describe('truthful reusable first-use gateway fixture', () => {
  test('hello vocabulary is nested in capabilities, as the real Client Core sends it', () => {
    expect(declaredExpressions({ type: 'hello', capabilities: { avatar_vocabulary: { set_expression: ['calm', 'curious'] } } })).toEqual(['calm', 'curious']);
    expect(declaredExpressions({ type: 'avatar_redeclare', vocabulary: { set_expression: ['later'] } })).toEqual(['later']);
  });

  test('quiet admission and get_state send State, not a fabricated idle Phase', async () => {
    const f = fixture();
    const { client, events } = core(f);
    await until(() => events.some((event) => event.type === 'session'), 'first admission');
    expect(client.requestState()).toBe(true);
    await until(() => events.some((event) => event.type === 'state'), 'redraw');
    expect(events.some((event) => event.type === 'phase')).toBe(false);
    expect(f.state().expressions).toEqual(['fixture-calm']);
    const state = events.find((event) => event.type === 'state');
    expect(state?.type === 'state' && state.state.chips).toEqual([]);
  });

  test('ordinary typed send/reply echoes correlation, streams text, completes, and records no owner credentials', async () => {
    const f = fixture();
    const { client, events } = core(f);
    await until(() => events.some((event) => event.type === 'session'), 'admission');
    expect(client.sendUtterance('custom first request', { utteranceId: 'vigil-typed-1' })).toBe(true);
    await until(() => events.some((event) => event.type === 'turn_completed'), 'typed reply');
    const echo = events.find((event) => event.type === 'user_transcript');
    expect(echo).toMatchObject({ type: 'user_transcript', text: 'custom first request', final: true, utteranceId: 'vigil-typed-1' });
    expect(events.filter((event) => event.type === 'assistant_delta').map((event) => event.type === 'assistant_delta' ? event.delta : '').join('')).toBe('Fixture reply received.');
    expect(f.state().typedSends).toEqual([{
      connection: 1, sessionId: 'fixture-1', text: 'custom first request', utteranceId: 'vigil-typed-1', hasSttSource: false,
    }]);
    const httpState = await (await fetch(f.url.replace('ws:', 'http:') + '/state')).text();
    expect(/resume_token|owner_id/.test(httpState)).toBe(false);
  });

  test('closeClients keeps listener/owner leases alive across two actual Core automatic resumes', async () => {
    const f = fixture();
    const { client, events, leases } = core(f);
    await until(() => events.filter((event) => event.type === 'session').length === 1, 'first admission');
    for (const total of [2, 3]) {
      const closedAt = events.length;
      expect(f.closeClients(4408, 'heartbeat_timeout')).toBe(1);
      await until(() => events.slice(closedAt).some((event) => event.type === 'disconnected'), 'actual close handling');
      await until(() => events.filter((event) => event.type === 'session').length === total, 'quiet automatic resume');
      expect(f.state().connections).toBe(1);
      expect(events.slice(closedAt).some((event) => event.type === 'phase')).toBe(false);
    }
    expect(leases).toEqual([1, 2, 3]);
    expect(f.state().admissions.map((entry) => entry.ownerMode)).toEqual(['fresh', 'resume', 'resume']);
    expect(f.state().admissions.map((entry) => entry.leaseGeneration)).toEqual([1, 2, 3]);
    expect(events.filter((event) => event.type === 'error')).toEqual([]);
    expect(client.sendUtterance('after resume', { utteranceId: 'vigil-typed-2' })).toBe(true);
    await until(() => f.state().typedSends.length === 1, 'send on resumed session');
  });

  test('text-only observer negotiates binary_audio false; generic text still addresses its own session', async () => {
    const f = fixture();
    const { client, events } = core(f, true);
    await until(() => events.some((event) => event.type === 'session'), 'observer admission');
    expect(f.state().admissions[0]?.binaryAudio).toBe(false);
    expect(client.observeSession('another-session')).toBe(true);
    await until(() => events.some((event) => event.type === 'observe_started'), 'observe subscription');
    expect(client.sendUtterance('own session only', { utteranceId: 'vigil-own-1' })).toBe(true);
    await until(() => events.some((event) => event.type === 'turn_completed'), 'own typed reply');
    expect(f.state().typedSends[0]?.sessionId).toBe('fixture-1');
    expect(events.some((event) => event.type === 'observed')).toBe(false);
  });

  test('typed event injection targets admitted sockets and HTTP close preserves the listener', async () => {
    const f = fixture();
    const { events } = core(f);
    await until(() => events.some((event) => event.type === 'session'), 'admission');
    const phase: ServerEvent = { type: 'phase', phase: 'thinking' };
    expect(f.push(phase)).toBe(1);
    await until(() => events.some((event) => event.type === 'phase' && event.phase === 'thinking'), 'injected phase');
    const control = f.url.replace('ws:', 'http:');
    expect((await fetch(control + '/close', { method: 'POST' })).status).toBe(200);
    expect((await fetch(control + '/state')).status).toBe(200);
  });
});
