import type { VoiceClientEvent } from '@voidfab/vulpine-voice-client';

import { RustVoiceGatewayClient } from '../src/services/gatewayClient';
import {
  installFakeVigilGateway,
  installVigilHostGlobals,
  type FakeVigilGatewayHandle,
} from './dom/sessionHarness';

type SentGatewayFrame = {
  type?: unknown;
  capabilities?: { features?: string[]; speech_offer?: unknown; audio?: unknown };
  is_final?: boolean;
  text?: string;
};

let activeGateway: FakeVigilGatewayHandle | null = null;

export async function flushMicrotasks(ticks = 20): Promise<void> {
  for (let i = 0; i < ticks; i += 1) await Promise.resolve();
}

export function installVigilGatewayGlobals(): () => void {
  const hosts = installVigilHostGlobals();
  const gateway = installFakeVigilGateway();
  activeGateway = gateway;
  return () => {
    if (activeGateway === gateway) activeGateway = null;
    gateway.restore();
    hosts.restore();
  };
}

type VigilHelloHarnessOptions = {
  observe?: string | true | null;
  room?: string;
  replyNotice?: boolean;
  clientStt?: boolean;
  gatewayFeatures?: string[];
  acceptCapabilities?: boolean;
  acceptedFeatures?: string[];
};

export async function connectVigilClient(options: VigilHelloHarnessOptions = {}) {
  const client = new RustVoiceGatewayClient(
    undefined,
    options.observe ?? null,
    options.room ?? '',
    options.replyNotice ?? false,
    options.clientStt ?? false,
  );
  const events: VoiceClientEvent[] = [];
  const off = client.onEvent((event) => {
    events.push(event);
  });

  client.connect();
  const socket = activeGateway!.latest()!;
  socket.openAndHandshake({
    features: options.gatewayFeatures ?? [],
    acceptedFeatures: options.acceptedFeatures,
    autoAccept: options.acceptCapabilities ?? false,
  });
  await flushMicrotasks();

  const rawHello = socket.sent.find((frame) => Reflect.get(frame, 'type') === 'hello');
  const helloFrame = rawHello as SentGatewayFrame | undefined;
  const features = helloFrame?.capabilities?.features ?? [];

  return {
    client,
    socket,
    helloFrame,
    features,
    events,
    dispose() {
      off();
      client.dispose();
    },
  };
}
