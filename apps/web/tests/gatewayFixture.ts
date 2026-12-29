import type { ServerWebSocket } from 'bun';
import { PROTOCOL_VERSION, type ClientControl, type ServerEvent } from '@voidfab/vulpine-protocol';

type JsonValue = string | number | boolean | null | undefined | readonly JsonValue[] | { [key: string]: JsonValue };
type JsonRecord = Record<string, JsonValue>;

export const FIXTURE_PROTOCOL_VERSION = PROTOCOL_VERSION;

export type FixtureMode = 'admit' | 'hold' | 'stt-fault';

export const FIXTURE_MODES: readonly FixtureMode[] = ['admit', 'hold', 'stt-fault'];

export type FixtureOptions = {
  mode?: FixtureMode;
  port?: number;
  origin: string;
  sessionId?: (n: { connection: number; generation: number; total: number }) => string;
  lifetimeMs?: number;
  features?: readonly string[];
  typedReply?: string;
};

export type FixtureTypedSend = {
  connection: number; sessionId: string; text: string; utteranceId: string | null; hasSttSource: boolean;
};
export type FixtureAdmission = {
  connection: number; ownerMode: 'fresh' | 'resume'; leaseGeneration: number; binaryAudio: boolean;
};
export type FixtureState = {
  mode: FixtureMode; connections: number; opened: number; sessions: number; received: string[];
  expressions: string[]; avatarReceipts: string[];
  typedSends: FixtureTypedSend[]; admissions: FixtureAdmission[];
  activeSessions: { connection: number; sessionId: string }[];
  published: { connection: number; type: ServerEvent['type'] }[];
};

export function replyPcm(ms: number, rate = 24_000): Uint8Array {
  const samples = Math.max(1, Math.round((ms / 1000) * rate));
  const pcm = new Int16Array(samples);
  for (let i = 0; i < samples; i += 1) {
    const t = i / rate;
    pcm[i] = Math.round(0.45 * Math.abs(Math.sin(2 * Math.PI * 2 * t)) * Math.sin(2 * Math.PI * 220 * t) * 32767);
  }
  return new Uint8Array(pcm.buffer);
}

export function replyExpression(declared: readonly string[], asked: string | null): string | null {
  if (asked) return declared.includes(asked) ? asked : null;
  return declared[0] ?? null;
}

export function replyFrames(turn: string, expression: string, actionId: string, bytes: number): ServerEvent[] {
  return [
    { type: 'turn_started', turn_id: turn, character: null, persona: null },
    { type: 'phase', phase: 'speaking' },
    { type: 'avatar_action', action_id: actionId, action: { type: 'set_expression', expression, intensity: 1, hold_ms: 4000, source: 'decision_model' } },
    { type: 'audio_chunk', turn_id: turn, index: '1', byte_len: bytes, sample_rate_hz: 24000, channels: 1 },
  ];
}

export function declaredExpressions(event: { type?: string; capabilities?: { avatar_vocabulary?: unknown }; vocabulary?: unknown }): string[] | null {
  const vocabulary = event.type === 'hello' ? event.capabilities?.avatar_vocabulary : event.type === 'avatar_redeclare' ? event.vocabulary : undefined;
  const names = ( vocabulary as { set_expression?: unknown } | undefined)?.set_expression;
  return Array.isArray(names) ? names.filter((name): name is string => typeof name === 'string') : null;
}

export type GatewayFixture = {
  port: number;
  url: string;
  mode: FixtureMode;
  state(): FixtureState;
  push(event: ServerEvent, connection?: number): number;
  closeClients(code?: number, reason?: string): number;
  stop(): void;
};

type Claim = { mode?: string; owner_id?: string; resume_token?: string } | undefined;
type SocketData = { connection: number; sessionId?: string; binaryAudio?: boolean };
type Socket = ServerWebSocket<SocketData>;

const hex64 = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');

export function ownerReceipt(claim: Claim, leases: Map<string, number>): { owner_id: string; resume_token: string; lease_generation: number } {
  if (claim?.mode === 'resume' && claim.owner_id && claim.resume_token) {
    const lease = (leases.get(claim.owner_id) ?? 1) + 1;
    leases.set(claim.owner_id, lease);
    return { owner_id: claim.owner_id, resume_token: claim.resume_token, lease_generation: lease };
  }
  const id = crypto.randomUUID();
  leases.set(id, 1);
  return { owner_id: id, resume_token: hex64(), lease_generation: 1 };
}

export function startGatewayFixture(options: FixtureOptions): GatewayFixture {
  const mode = options.mode ?? 'admit';
  const sockets = new Set<Socket>();
  const received: string[] = [];
  const leases = new Map<string, number>();
  const generations = new WeakMap<Socket, number>();
  const name = options.sessionId ?? ((n) => `fixture-${n.total}`);
  const features = [...(options.features ?? [])];
  const typedSends: FixtureTypedSend[] = [];
  const admissions: FixtureAdmission[] = [];
  const published: FixtureState['published'] = [];
  let opened = 0;
  let sessions = 0;
  let snapshotSeq = 0;
  let expressions: string[] = [];
  const avatarReceipts: string[] = [];
  const replyTimers = new Set<ReturnType<typeof setTimeout>>();
  let replies = 0;
  const bounded = <T>(list: T[], value: T, limit = 200) => {
    list.push(value);
    if (list.length > limit) list.shift();
  };
  const send = (socket: Socket, event: ServerEvent) => {
    if (socket.readyState !== 1) return;
    bounded(published, { connection: socket.data.connection, type: event.type });
    socket.send(JSON.stringify(event));
  };
  const push = (event: ServerEvent, connection?: number) => {
    let sent = 0;
    for (const socket of sockets) {
      if (!socket.data.sessionId || socket.readyState !== 1 || (connection !== undefined && socket.data.connection !== connection)) continue;
      send(socket, event);
      sent += 1;
    }
    return sent;
  };
  const closeClients = (code = 4408, reason = 'heartbeat_timeout') => {
    let closed = 0;
    for (const socket of sockets) {
      if (socket.readyState !== 1) continue;
      socket.close(code, reason);
      closed += 1;
    }
    return closed;
  };
  const hello: ServerEvent = { type: 'hello', protocol_version: FIXTURE_PROTOCOL_VERSION, binary_audio: true, features };
  const session = (socket: Socket): Extract<ServerEvent, { type: 'session_started' }> => {
    const generation = (generations.get(socket) ?? 0) + 1;
    generations.set(socket, generation);
    sessions += 1;
    socket.data.sessionId = name({ connection: socket.data.connection, generation, total: sessions });
    return {
      type: 'session_started', session_id: socket.data.sessionId, continuity_id: 'fixture-continuity', model: null,
      interaction_mode: {
        requested: null, effective: 'radio', live: 'radio', schema_version: 1,
        policy_digest: 'ab'.repeat(32), source: 'builtin_default', apply_class: 'session_rebind', generation,
      },
    };
  };
  const textReply = (socket: Socket, event: Extract<ClientControl, { type: 'text_utterance' }>) => {
    const sessionId = socket.data.sessionId;
    if (!sessionId || typeof event.text !== 'string' || !event.text.trim()) return;
    const text = event.text.trim();
    const utteranceId = typeof event.utterance_id === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(event.utterance_id) ? event.utterance_id : null;
    bounded(typedSends, { connection: socket.data.connection, sessionId, text: text.slice(0, 4096), utteranceId, hasSttSource: Object.hasOwn(event, 'stt_source') });
    const turn = `fixture-text-${++replies}`;
    send(socket, { type: 'user_transcript', session_id: sessionId, text, final: true, confidence: null, ...(utteranceId === null ? {} : { utterance_id: utteranceId }) });
    send(socket, { type: 'turn_started', turn_id: turn, character: null, persona: null });
    send(socket, { type: 'phase', phase: 'thinking' });
    const reply = options.typedReply ?? 'Fixture reply received.';
    const middle = Math.ceil(reply.length / 2);
    for (const delta of [reply.slice(0, middle), reply.slice(middle)]) {
      if (delta) send(socket, { type: 'assistant_delta', turn_id: turn, delta });
    }
    send(socket, { type: 'turn_completed', turn_id: turn });
    send(socket, { type: 'phase', phase: 'idle' });
  };
  const answer = (socket: Socket, event: ClientControl) => {
    if (event.type === 'hello') {
      const owner = ownerReceipt(event.owner, leases);
      const binaryAudio = event.capabilities?.audio !== null;
      socket.data.binaryAudio = binaryAudio;
      bounded(admissions, { connection: socket.data.connection, ownerMode: event.owner?.mode === 'resume' ? 'resume' : 'fresh', leaseGeneration: owner.lease_generation, binaryAudio });
      send(socket, { type: 'capabilities_accepted', input_sample_rate_hz: 24000, input_channels: 1, binary_audio: binaryAudio,
        features: features.filter((feature) => event.capabilities?.features?.includes(feature)), owner });
    }
    if (event.type === 'start_session') {
      const started = session(socket);
      send(socket, started);
      if (mode === 'stt-fault') send(socket, { type: 'stt_error', reason: 'transport_closed', recoverable: true, session_id: started.session_id });
    }
    if (event.type === 'get_state') send(socket, {
      type: 'state', presence: null, chips: [], mood_current: null, features, seq: ++snapshotSeq, at_ms: Date.now(),
    });
    if (event.type === 'text_utterance') textReply(socket, event);
    if (event.type === 'observe_session' && socket.data.sessionId && features.includes('observe_session')) {
      send(socket, { type: 'observe_started', session_id: event.session_id ?? 'fixture-observed' });
    }
  };
  const state = (): FixtureState => ({ mode, connections: sockets.size, opened, sessions, received: [...received], expressions: [...expressions], avatarReceipts: [...avatarReceipts],
    typedSends: typedSends.map((entry) => ({ ...entry })), admissions: admissions.map((entry) => ({ ...entry })),
    activeSessions: [...sockets].flatMap((socket) => socket.data.sessionId ? [{ connection: socket.data.connection, sessionId: socket.data.sessionId }] : []),
    published: published.map((entry) => ({ ...entry })) });
  const reply = (url: URL): Response => {
    if (mode === 'hold') return Response.json({ error: 'hold mode answers nothing' }, { status: 409 });
    const expression = replyExpression(expressions, url.searchParams.get('expression'));
    if (!expression) return Response.json({ error: 'the page declared no such set_expression name', declared: expressions }, { status: 409 });
    const ms = Math.min(5000, Math.max(200, Number(url.searchParams.get('ms') ?? 1200) || 1200));
    replies += 1;
    const turn = `fixture-reply-${replies}`;
    const pcm = replyPcm(ms);
    const targets = [...sockets].filter((socket) => socket.data.sessionId && socket.data.binaryAudio && socket.readyState === 1).map((socket) => ({ socket, sessionId: socket.data.sessionId }));
    for (const { socket } of targets) {
      for (const frame of replyFrames(turn, expression, `fixture-action-${replies}`, pcm.byteLength)) send(socket, frame);
      socket.send(pcm);
    }
    const timer = setTimeout(() => {
      replyTimers.delete(timer);
      for (const { socket, sessionId } of targets) {
        if (socket.data.sessionId !== sessionId) continue;
        send(socket, { type: 'turn_completed', turn_id: turn });
        send(socket, { type: 'phase', phase: 'idle' });
      }
    }, ms);
    replyTimers.add(timer);
    return Response.json({ expression, turn, ms, sockets: targets.length });
  };
  const server = Bun.serve<SocketData>({
    hostname: '127.0.0.1',
    port: options.port ?? 0,
    async fetch(request, srv) {
      const path = new URL(request.url).pathname;
      if (path === '/state' && request.method === 'GET') return Response.json(state());
      if (path === '/reply' && request.method === 'POST') return reply(new URL(request.url));
      if (path === '/close' && request.method === 'POST') return Response.json({ closed: closeClients() });
      if (path === '/event' && request.method === 'POST') {
        let input: unknown;
        try { input = await request.json(); } catch (error) {
          if (error instanceof SyntaxError) return new Response('Invalid JSON', { status: 400 });
          throw error;
        }
        const event = fixtureControlEvent(input);
        if (!event) return new Response('Unsupported fixture event', { status: 400 });
        return Response.json({ sent: push(event) });
      }
      if (request.headers.get('origin') !== options.origin) return new Response('Forbidden', { status: 403 });
      if (path === '/' || path === '/voice') {
        opened += 1;
        if (srv.upgrade(request, { data: { connection: opened } })) return undefined;
        return new Response('Expected WebSocket', { status: 400 });
      }
      return new Response('Not found', { status: 404 });
    },
    websocket: {
      open(socket) {
        sockets.add(socket);
        if (mode !== 'hold') send(socket, hello);
      },
      close(socket) { sockets.delete(socket); },
      message(socket, message) {
        if (typeof message !== 'string') return;
        let event: ClientControl;
        try { event = JSON.parse(message) as ClientControl; } catch (error) {
          if (error instanceof SyntaxError) return;
          throw error;
        }
        if (!event || typeof event !== 'object' || typeof event.type !== 'string') return;
        bounded(received, event.type);
        expressions = declaredExpressions(event) ?? expressions;
        if (event.type === 'avatar_receipt') bounded(avatarReceipts, String(event.outcome), 50);
        if (mode !== 'hold') answer(socket, event);
      },
    },
  });
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = () => {
    if (timer) clearTimeout(timer);
    for (const timer of replyTimers) clearTimeout(timer);
    replyTimers.clear();
    server.stop(true);
  };
  if (options.lifetimeMs) timer = setTimeout(stop, options.lifetimeMs);
  const port = server.port ?? 0;
  return { port, url: `ws://127.0.0.1:${port}`, mode, state, push, closeClients, stop };
}

function fixtureControlEvent(input: unknown): ServerEvent | null {
  if (!input || typeof input !== 'object') return null;
  const value = input as JsonRecord;
  if (value.type === 'phase' && ['idle', 'listening', 'armed', 'thinking', 'speaking', 'interrupted'].includes(String(value.phase))) {
    return { type: 'phase', phase: value.phase as Extract<ServerEvent, { type: 'phase' }>['phase'] };
  }
  if (value.type === 'user_transcript' && typeof value.session_id === 'string' && typeof value.text === 'string' && typeof value.final === 'boolean') {
    return { type: 'user_transcript', session_id: value.session_id, text: value.text, final: value.final, confidence: null };
  }
  if (value.type === 'error' && typeof value.code === 'string' && typeof value.message === 'string') {
    return { type: 'error', code: value.code, message: value.message };
  }
  return null;
}

export function fixtureArgs(argv: readonly string[]): Required<Pick<FixtureOptions, 'mode' | 'port' | 'origin'>> {
  const value = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const port = Number(value('--port') ?? 52222);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port is 0..65535');
  const origin = value('--origin') ?? 'http://127.0.0.1:5222';
  if (!/^https?:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('--origin is a loopback page origin, http://127.0.0.1:<port>');
  const mode = FIXTURE_MODES.find((m) => m === argv[0]) ?? 'admit';
  return { mode, port, origin };
}

if (import.meta.main) {
  const fixture = startGatewayFixture({ ...fixtureArgs(process.argv.slice(2)), lifetimeMs: 15 * 60 * 1000 });
  console.log(`gateway fixture (${fixture.mode}): ${fixture.url}`);
  const stop = () => {
    fixture.stop();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
