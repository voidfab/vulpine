import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { INITIAL_LINK_STATE, linkFailureLine, linkWord, reduceLinkState, sanitizeVoiceDiagnosticUrl, VoiceGatewayClient, type LinkState, type VoiceClientEvent } from '@voidfab/vulpine-voice-client';
import { pluginReadingsFromCounts } from '@voidfab/vulpine-voice-client/presentation';
import { OperationsPanel } from '../src/operations/OperationsPanel';
import { vigilLinkMicLine, vigilRefusal } from '../src/session/gatewaySignals';
import { vigilVoiceChrome } from '../src/voiceChrome';
import { testVigilSession, waitFor } from './dom/harness';
import {
  installFakeVigilGateway,
  installVigilHostGlobals,
  mountLiveVigilSession,
  type FakeVigilGatewayHandle,
  type VigilHostGlobalsHandle,
} from './dom/sessionHarness';

const URL_ = 'ws://127.0.0.1:9/voice';
const noop = () => {};

let gateway: FakeVigilGatewayHandle;
let hosts: VigilHostGlobalsHandle;
let clients: VoiceGatewayClient[];

beforeEach(() => {
  clients = [];
  hosts = installVigilHostGlobals({ setTimeout: () => 1, clearTimeout: noop });
  gateway = installFakeVigilGateway();
});
afterEach(() => {
  for (const client of clients) client.dispose();
  gateway.restore();
  hosts.restore();
});

function dial(): { events: VoiceClientEvent[]; link: () => LinkState } {
  const events: VoiceClientEvent[] = [];
  const client = new VoiceGatewayClient({
    clientId: 'vulpine-vigil-ui', agent: 'operator', model: 'm', url: URL_,
    ownerStore: { load: () => null, save: () => {} }, livenessProbeIdleMs: 0, reconnectJitter: () => 1,
    livenessTimers: { set: (fn: () => void, ms: number) => { held.push({ fn, ms }); return held.length; }, clear: noop },
  });
  clients.push(client);
  client.onEvent((event) => { events.push(event); });
  client.connect();
  return { events, link: () => events.reduce((state, event) => reduceLinkState(state, event, T), INITIAL_LINK_STATE) };
}
const held: Array<{ fn: () => void; ms: number }> = [];
const T = 1_800_000_000_000;

describe('a connection failure is not a refusal', () => {
  test('nothing answers: the status line names the gateway and the next try, the mic line says no gateway answered', () => {
    const { events, link } = dial();
    const socket = gateway.sockets[0]!;
    socket.fail(1006, '');
    const error = events.find((event) => event.type === 'error');
    expect(error).toMatchObject({ type: 'error', reason: 'unreachable' });
    const line = linkFailureLine(link(), sanitizeVoiceDiagnosticUrl(URL_), T);
    expect(line).toBe('No gateway answered at ws://127.0.0.1:9; trying again in 1 s.');
    expect(line).not.toMatch(/refused/i);
    expect(vigilLinkMicLine('unreachable')).toBe('Mic stopped: no gateway answered');
    expect(vigilRefusal(error && 'message' in error ? error.message : '', { sessionConfirmed: false, workspaceOverride: '' }).text)
      .toBe('Could not connect to Rust Voice Gateway at ws://127.0.0.1:9');
  });

  test('a socket taken and never answered: the line says no hello came', () => {
    const { events, link } = dial();
    const socket = gateway.sockets[0]!;
    socket.open();
    expect(held.at(-1)?.ms).toBe(5_000);
    held.at(-1)!.fn();
    expect(events.find((event) => event.type === 'error')).toMatchObject({ reason: 'no_hello' });
    expect(linkFailureLine(link(), URL_, T)).toBe('The gateway took the socket but never said hello; trying again in 1 s.');
    expect(vigilLinkMicLine('no_hello')).toBe('Mic stopped: the gateway never said hello');
  });

  test('live useVigilSession shows link truth while unlinked and reserves refusal copy for typed refusals', async () => {
    const unlinked = await mountLiveVigilSession({ gatewayUrl: URL_, handshake: false });
    try {
      const socket = unlinked.gateway.latest()!;
      socket.fail(1006, '');
      await waitFor(
        () => unlinked.session().error !== null && unlinked.session().linkRow.startsWith('reconnecting'),
        1500,
        'unlinked error and reconnect backoff',
      );
      expect(unlinked.session().error).toMatch(/^No gateway answered at ws:\/\/127\.0\.0\.1:9; trying again in \d+ s\.$/);
      expect(unlinked.session().error).not.toMatch(/refused/i);
      expect(unlinked.session().sttStatus).toBe('Mic stopped: no gateway answered');
      expect(unlinked.session().linkRow).toMatch(/^reconnecting · attempt 1, next in \d+ s$/);
    } finally {
      await unlinked.cleanup();
    }

    const linked = await mountLiveVigilSession({ gatewayUrl: URL_, handshake: true });
    try {
      expect(linked.session().linkRow).toBe('linked');
      expect(linked.session().error).toBeNull();

      linked.gateway.latest()!.receive({
        type: 'error',
        code: 'session_required',
        message: 'Session is required before speaking.',
      });
      await waitFor(
        () => linked.session().error === 'Session is required before speaking.',
        1500,
        'typed refusal rendered',
      );
      expect(linked.session().sttStatus).toBe('Mic stopped: the gateway refused the session');
      expect(linked.session().linkRow).toBe('linked');
    } finally {
      await linked.cleanup();
    }
  });
});

describe('Diagnostics → Runtime → Link', () => {
  const runtime = { gatewayUrl: URL_, agent: 'operator', workspace: '', loadout: 'vigil', persona: '', model: '', debugTraces: false, bargeInMinimumLevel: 0.18 };
  function diagnostics(linkRow: string) {
    const session = testVigilSession({
      phase: 'error', gatewayMood: '', notice: null, toolActivity: { activity: null, word: null, tone: null }, transcript: [], assistantResponse: '',
      supportCharacter: 'operator', characters: [], inputLevel: 0, outputLevel: 0, error: null, connected: false, liveCaption: '',
      sttStatus: 'Mic stopped: no gateway answered', llmModel: '', pendingModel: '', availableModels: [], pttActive: false, showStatus: true,
      autoMicEnabled: true, sessionId: '', diagnostics: [], micChoice: { deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false },
      micDevices: [], micFault: '', actionNotice: null, linkRow,
    });
    const html = renderToStaticMarkup(<OperationsPanel
      session={session} runtime={runtime} chrome={vigilVoiceChrome({ session: 'error' })} plugins={pluginReadingsFromCounts()} mirror={null}
      frameChoice="auto" activeFrame="restored" onChooseFrame={noop} pinnedMood="" shownMood="steady" onPinMood={noop}
      initialTab="diagnostics" onCopyTranscript={noop} onCopyDiagnostics={noop} onClose={noop}
    />);
    return html.slice(html.indexOf('id="ops-pane-diagnostics"'));
  }

  test('the row is the backoff, counting down, and linked once a session binds', () => {
    const scheduled = reduceLinkState(INITIAL_LINK_STATE, { type: 'reconnecting', attempt: 3, delayMs: 8_000 }, T);
    const word = linkWord(scheduled, T);
    expect(word).toBe('reconnecting · attempt 3, next in 8 s');
    expect(diagnostics(word)).toContain('<dt>Link</dt><dd title="reconnecting · attempt 3, next in 8 s">reconnecting · attempt 3, next in 8 s</dd>');
    expect(diagnostics(linkWord(reduceLinkState(scheduled, { type: 'ready' }, T + 9_000), T + 9_000))).toContain('<dt>Link</dt><dd title="linked">linked</dd>');
  });
});
