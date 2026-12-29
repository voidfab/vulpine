import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { useEffect, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { VoiceGatewayClient, type UpdateNeeded, type VoiceClientEvent } from '@voidfab/vulpine-voice-client';

import pkg from '../package.json';
import { UPDATE_NEEDED_TITLE, VigilUpdateNeededNotice, updateNeededWords } from '../src/VigilUpdateNeededNotice';
import { VIGIL_CLIENT_VERSION } from '../src/vigilVersion';
import { RustVoiceGatewayClient } from '../src/services/gatewayClient';
import type { TranscriptLine } from '../src/session/useVigilSession';
import { createVigilSessionActions } from '../src/session/vigilSessionActions';
import { dispatchVigilBridgeEvent } from '../src/session/vigilSessionEvents';
import { installDom, waitFor } from './dom/harness';
import {
  applyStateAction,
  createVigilActionsContext,
  createVigilBridgeEventContext,
  createVigilClientDouble,
  installFakeVigilGateway,
  installVigilHostGlobals,
  type FakeVigilGatewayHandle,
  type VigilHostGlobalsHandle,
} from './dom/sessionHarness';

let scheduledTimers: Array<() => void> = [];
let hosts: VigilHostGlobalsHandle;
let gateway: FakeVigilGatewayHandle;

beforeEach(() => {
  scheduledTimers = [];
  hosts = installVigilHostGlobals({
    setTimeout: (cb) => {
      scheduledTimers.push(cb);
      return scheduledTimers.length;
    },
    clearTimeout: () => {},
  });
  gateway = installFakeVigilGateway();
});

afterEach(() => {
  gateway.restore();
  hosts.restore();
});

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

const sampleUpdate = (over: Partial<UpdateNeeded> = {}): UpdateNeeded => ({
  side: 'client',
  product: 'vigil',
  version: '0.1.0',
  floor: '0.2.0',
  update_via: 'other',
  ...over,
});

describe('Vigil helloClientVersion and update_needed handling', () => {
  test('VIGIL_CLIENT_VERSION matches package version and RustVoiceGatewayClient sends it in hello capabilities', async () => {
    expect(VIGIL_CLIENT_VERSION).toEqual({
      product: 'vigil',
      version: pkg.version,
      min_gateway: '0.1.0',
      update_via: 'other',
    });

    const client = new RustVoiceGatewayClient();
    try {
      client.connect();
      expect(gateway.sockets).toHaveLength(1);
      const socket = gateway.sockets[0]!;
      socket.openAndHandshake({ autoAccept: false });
      await flush();

      const hello = gateway.sentOf('hello')[0];
      expect((/* SAFETY: test double supplies fields exercised by this case */ (hello ? Reflect.get(hello, 'capabilities') : undefined) as { client_version?: unknown })?.client_version).toEqual(VIGIL_CLIENT_VERSION);
    } finally {
      client.dispose();
    }
  });

  test('hello sends client_version and update_needed holds without redialing until retryAfterUpdate', async () => {
    const events: VoiceClientEvent[] = [];
    const client = new VoiceGatewayClient({
      ownerStore: { load: () => null, save: () => {} },
      url: 'ws://127.0.0.1:28780',
      clientId: 'vulpine-vigil-ui',
      agent: 'operator',
      livenessProbeIdleMs: 0,
      clientVersion: VIGIL_CLIENT_VERSION,
    });
    client.onEvent((event) => {
      events.push(event);
    });
    try {
      client.connect();
      expect(gateway.sockets).toHaveLength(1);
      const firstSocket = gateway.sockets[0]!;
      firstSocket.openAndHandshake({ autoAccept: false });
      await flush();

      const hello = gateway.sentOf('hello')[0];
      expect((/* SAFETY: test double supplies fields exercised by this case */ (hello ? Reflect.get(hello, 'capabilities') : undefined) as { client_version?: unknown })?.client_version).toEqual(VIGIL_CLIENT_VERSION);

      const update = sampleUpdate();
      firstSocket.receive({ type: 'update_needed', ...update });
      await flush();

      expect(client.updateNeeded).toEqual(update);
      expect(events.find((event) => event.type === 'update_needed')).toEqual({ type: 'update_needed', update });
      expect(events.some((event) => event.type === 'reconnecting')).toBe(false);
      expect(events.some((event) => event.type === 'error')).toBe(false);
      expect(firstSocket.closeCode).toBe(1000);

      for (const timer of scheduledTimers.splice(0)) timer();
      client.connect();
      expect(gateway.sockets).toHaveLength(1);

      client.retryAfterUpdate();
      expect(client.updateNeeded).toBeNull();
      expect(gateway.sockets).toHaveLength(2);
    } finally {
      client.dispose();
    }
  });

  test('renders a calm accessible notice from side, product, version, floor, and update_via', () => {
    const clientHtml = renderToStaticMarkup(<VigilUpdateNeededNotice update={sampleUpdate()} onRetry={() => {}} />);
    expect(clientHtml).toContain('role="status"');
    expect(clientHtml).toContain('aria-live="polite"');
    expect(clientHtml).toContain('data-chrome="update-needed"');
    expect(clientHtml).toContain('data-update-side="client"');
    expect(clientHtml).toContain('data-update-product="vigil"');
    expect(clientHtml).toContain('data-update-via="other"');
    expect(clientHtml).toContain(UPDATE_NEEDED_TITLE);
    expect(clientHtml).toContain('Vigil');
    expect(clientHtml).toContain('0.1.0');
    expect(clientHtml).toContain('0.2.0');
    expect(clientHtml.toLowerCase()).not.toContain('error');
    expect(clientHtml).not.toContain('update_needed');

    const gatewayHtml = renderToStaticMarkup(
      <VigilUpdateNeededNotice
        update={sampleUpdate({ side: 'gateway', product: 'gateway', version: '0.1.0', floor: '0.2.0', update_via: 'gateway_app' })}
        onRetry={() => {}}
      />,
    );
    expect(gatewayHtml).toContain('data-update-side="gateway"');
    expect(gatewayHtml).toContain('data-update-product="gateway"');
    expect(gatewayHtml).toContain('data-update-via="gateway_app"');
    expect(gatewayHtml).toContain('Vulpine Gateway');
    expect(gatewayHtml).toContain('0.1.0');
    expect(gatewayHtml).toContain('0.2.0');

    expect(updateNeededWords(sampleUpdate({ update_via: 'sparkle', product: 'glyph' })).guidance).toContain('Check for Updates');
    expect(updateNeededWords(sampleUpdate({ update_via: 'testflight', product: 'phone' })).guidance).toContain('TestFlight');
    expect(updateNeededWords(sampleUpdate({ update_via: 'testflight', product: 'phone' })).lead).toContain('phone');
    expect(renderToStaticMarkup(<VigilUpdateNeededNotice update={null} onRetry={() => {}} />)).toBe('');
  });

  test('Try again button invokes retryAfterUpdate through Vigil bridge dispatch and opens a fresh socket', async () => {
    const dom = await installDom();
    const domGateway = installFakeVigilGateway();
    const client = new RustVoiceGatewayClient();
    try {
      let actionsRef: ReturnType<typeof createVigilSessionActions> | null = null;
      function UpdateNoticeHarness() {
        const [updateNeeded, setUpdateNeeded] = useState<UpdateNeeded | null>(null);
        useEffect(() => {
          const eventCtx = createVigilBridgeEventContext({
            client,
            setUpdateNeeded,
          });
          actionsRef = createVigilSessionActions(
            createVigilActionsContext({
              bridge: { current: client },
              setUpdateNeeded,
            }),
          );
          const off = client.onEvent((event) => {
            void dispatchVigilBridgeEvent(event, eventCtx);
          });
          client.connect();
          return () => { off(); };
        }, []);
        return (
          <VigilUpdateNeededNotice
            update={updateNeeded}
            onRetry={() => actionsRef?.retryAfterUpdate()}
          />
        );
      }

      const page = await dom.render(<UpdateNoticeHarness />);
      await waitFor(() => domGateway.sockets.length === 1, 1000, 'initial socket connect');
      const firstSocket = domGateway.sockets[0]!;
      firstSocket.openAndHandshake({ autoAccept: false });
      await flush();

      const update = sampleUpdate();
      firstSocket.receive({ type: 'update_needed', ...update });
      await waitFor(
        () => page.host.querySelector<HTMLButtonElement>('[data-update-needed-retry]') !== null,
        1000,
        'update needed notice rendered',
      );
      expect(page.host.textContent).toContain(UPDATE_NEEDED_TITLE);

      const retryButton = page.host.querySelector<HTMLButtonElement>('[data-update-needed-retry]')!;
      retryButton.click();
      await waitFor(() => domGateway.sockets.length === 2, 1000, 'retry opens second socket');
      await waitFor(
        () => page.host.querySelector('[data-chrome="update-needed"]') === null,
        1000,
        'notice cleared after retry',
      );
      page.unmount();
    } finally {
      client.dispose();
      domGateway.restore();
      await dom.uninstall();
    }
  });

  test('useVigilSession update_needed and retryAfterUpdate branches hold calmly without re-establishing', async () => {
    const state: {
      phase: string;
      error: string | null;
      updateNeeded: UpdateNeeded | null;
      connected: boolean;
      sessionId: string;
      transcript: TranscriptLine[];
      link: { linked: boolean; attempt: number; delayMs: number; scheduledAtMs: number | null; reason: string | null };
      micHeld: string | null;
    } = {
      phase: 'idle',
      error: 'previous',
      updateNeeded: null,
      connected: true,
      sessionId: 'old',
      transcript: [],
      link: { linked: true, attempt: 0, delayMs: 0, scheduledAtMs: null, reason: null },
      micHeld: null,
    };
    let retried = 0;
    let bridgeUpdateNeeded: UpdateNeeded | null = null;
    const bridgeClient = createVigilClientDouble({
      get updateNeeded() { return bridgeUpdateNeeded; },
      retryAfterUpdate() {
        retried += 1;
        bridgeUpdateNeeded = null;
      },
    });
    const setUpdateNeeded = applyStateAction(() => state.updateNeeded, (v) => { state.updateNeeded = v; });
    const setError = applyStateAction(() => state.error, (v) => { state.error = v; });
    const setLink = applyStateAction(() => state.link, (v) => { state.link = v; });
    const eventCtx = createVigilBridgeEventContext({
      client: bridgeClient,
      player: { current: undefined },
      gatewayMic: { current: undefined },
      retireLivePresentation() { state.phase = 'idle'; },
      sessionConfirmed: { current: true },
      setConnected: applyStateAction(() => state.connected, (v) => { state.connected = v; }),
      setTranscript: applyStateAction(() => state.transcript, (v) => { state.transcript = v; }),
      setUpdateNeeded,
      setError,
      setLink,
      holdMicrophone(traceEvent: string) { state.micHeld = traceEvent; },
      state: { admittedSessionId: 'old', observedFrom: '' },
      supportCharacterRef: { current: 'Operator' },
      fallbackCharacter: 'Operator',
      workspaceOverride: '',
      connectedRef: { current: false },
    });
    const sessionActions = createVigilSessionActions(
      createVigilActionsContext({
        bridge: { current: bridgeClient },
        setUpdateNeeded,
        setError,
        setLink,
      }),
    );
    const actions = {
      handle: (event: VoiceClientEvent) => dispatchVigilBridgeEvent(/* SAFETY: VoiceClientEvent is a subset of BridgeEvent */ event as Parameters<typeof dispatchVigilBridgeEvent>[0], eventCtx),
      retryAfterUpdate: () => sessionActions.retryAfterUpdate(),
    };

    const update = sampleUpdate();
    bridgeUpdateNeeded = update;
    await actions.handle({ type: 'disconnected' });
    await actions.handle({ type: 'update_needed', update });

    expect(state.updateNeeded).toEqual(update);
    expect(state.error).toBeNull();
    expect(state.phase).toBe('idle');
    expect(state.connected).toBe(false);
    expect(state.micHeld).toBe('update_needed');
    expect(state.transcript.some((line) => line.text.includes('Re-establishing'))).toBe(false);

    actions.retryAfterUpdate();
    expect(retried).toBe(1);
    expect(state.updateNeeded).toBeNull();
    expect(state.error).toBeNull();
    expect(state.link.linked).toBe(false);
  });
});
