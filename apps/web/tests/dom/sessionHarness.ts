import { createElement, useEffect } from 'react';
import { PROTOCOL_VERSION, type PlaybackPlayoutReport, type ServerEvent } from '@voidfab/vulpine-protocol';
import { initialWireNotices, type WireNotices } from '@voidfab/vulpine-voice-ui-state';
import { createMicFaultSetter } from '../../src/deviceSelection';
import { MicrophoneStartCoordinator } from '../../src/microphoneStartCoordinator';
import {
  StreamingAudioPlayer,
  type BridgeEvent,
  type MicrophonePcmStreamer,
  type RustVoiceGatewayClient,
  type VigilPhase,
} from '../../src/services/gatewayClient';
import { NO_VOICE_PROFILES } from '../../src/session/sessionChoices';
import type { ReplyNoticeCoordinator } from '../../src/session/replyNoticeRound2';
import type { VigilSession, useVigilSession as VigilSessionHook } from '../../src/session/useVigilSession';
import type { VigilMicControllerContext, VigilMicLifecycleDeps } from '../../src/session/vigilMicLifecycle';
import type { VigilSessionActionsContext } from '../../src/session/vigilSessionActions';
import type { VigilBridgeEventContext } from '../../src/session/vigilSessionEvents';
import type {
  App as VigilAppComponent,
  buildOperatorReading as BuildOperatorReadingFn,
  buildSupportReading as BuildSupportReadingFn,
  framePresentation as FramePresentationFn,
  renderVigilPresentation as RenderVigilPresentationFn,
  resolveStationFrequency as ResolveStationFrequencyFn,
  resolveSystemNotice as ResolveSystemNoticeFn,
  tuneStepValue as TuneStepValueFn,
} from '../../src/main';
import type { Showcase as VigilShowcaseComponent } from '../../src/showcase/main';
import { installDom, testDouble, waitFor, type Dom, type Mounted } from './harness';

const noop = () => {};

function mergeWithDescriptors<T extends object>(base: T, overrides?: Partial<T>): T {
  if (!overrides) return base;
  Object.defineProperties(base, Object.getOwnPropertyDescriptors(overrides));
  return base;
}

export function applyStateAction<T>(
  get: () => T,
  set: (value: T) => void,
): (next: T | ((prev: T) => T)) => void {
  return (next) => {
    set(
      typeof next === 'function'
        ? ( next as (prev: T) => T)(get())
        : next,
    );
  };
}

export function createTestMicFault(
  micFaultRef: { current: string },
  onSet?: (value: string) => void,
): ReturnType<typeof createMicFaultSetter> {
  return createMicFaultSetter(
    '',
    micFaultRef,
    applyStateAction(() => micFaultRef.current, (v) => {
      micFaultRef.current = v;
      onSet?.(v);
    }),
  );
}

export function createVigilClientDouble(
  overrides: Partial<RustVoiceGatewayClient> = {},
): RustVoiceGatewayClient {
  return testDouble<RustVoiceGatewayClient>(
    mergeWithDescriptors(
      {
        updateNeeded: null,
        trace: noop,
        call: noop,
        interrupt: noop,
        newSession: noop,
        requestState: noop,
        sendRenderReceipt: noop,
        observeSession: () => true,
        switchModel: () => true,
        switchCharacter: noop,
      },
      overrides,
    ),
  );
}

function createSharedNoopSetters() {
  return {
    setPttActive: noop,
    setSttStatus: noop,
    setLiveCaption: noop,
    setSessionId: noop,
    setAssistantResponse: noop,
    setGatewayMood: noop,
    setToolActivityState: noop,
    setConnected: noop,
    setObserving: noop,
    setLiveSessions: noop,
    setNotice: noop,
    setCueNotice: noop,
    setPanelPending: noop,
    setError: noop,
    setUpdateNeeded: noop,
    setLink: noop,
    setHerdrFocusChallenge: noop,
    setHerdrCommandChallenge: noop,
    setModelSelection: noop,
    setVoiceProfiles: noop,
    setTranscript: noop,
  };
}

function createSharedRefs(
  client: RustVoiceGatewayClient,
  listeningActive: { current: boolean },
  phaseRef: { current: VigilPhase },
  optional: {
    autoMicEnabledRef?: { current: boolean };
    wireNoticesRef?: { current: WireNotices };
  } = {},
) {
  const autoMicEnabledRef = optional.autoMicEnabledRef ?? { current: true };
  const wireNoticesRef = optional.wireNoticesRef ?? { current: initialWireNotices };
  return {
    bridge: { current: client },
    player: { current: testDouble<StreamingAudioPlayer>({ stop: noop, unlock: noop }) },
    gatewayMic: { current: testDouble<MicrophonePcmStreamer>({ stop: noop }) },
    phaseRef,
    supportCharacterRef: { current: 'operator' },
    charactersRef: { current: [] },
    assistantText: { current: '' },
    assistantLineIndex: { current: null },
    activeTurnId: { current: null },
    wireNoticesRef,
    listeningActive,
    microphoneStarts: { current: new MicrophoneStartCoordinator() },
    microphoneTimers: { current: null },
    microphoneResumeNotBefore: { current: 0 },
    microphoneHeldByRefusal: { current: false },
    autoMicEnabledRef,
    autoResumeListeningAfterSwitch: { current: false },
    captureGeneration: { current: 0 },
    avatarSendController: { current: null },
    now: () => '12:00:00',
    logTurn: noop,
    autoStartListening: noop,
    setListening: (live: boolean) => { listeningActive.current = live; },
    setPhase: applyStateAction(() => phaseRef.current, (v) => { phaseRef.current = v; }),
  };
}

export type VigilMicContextOverrides = Partial<Omit<VigilMicControllerContext, 'deps'>> & {
  deps?: Partial<VigilMicLifecycleDeps>;
};

export function createVigilMicContext(overrides: VigilMicContextOverrides = {}): VigilMicControllerContext {
  const { deps: depsOverrides, ...rest } = overrides;
  const listeningActive = rest.listeningActive ?? { current: false };
  const autoMicEnabledRef = rest.autoMicEnabledRef ?? { current: true };
  const pttActiveRef = rest.pttActiveRef ?? { current: false };
  const micFaultRef = rest.micFaultRef ?? { current: '' };
  const micDevicesRef = rest.micDevicesRef ?? { current: [] };
  const micChoiceRef = rest.micChoiceRef ?? {
    current: { deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false },
  };
  const client = createVigilClientDouble();
  const player = testDouble<StreamingAudioPlayer>({ stop: noop, unlock: noop });
  const gatewayMic = testDouble<MicrophonePcmStreamer>({ stop: noop });
  const phaseRef: { current: VigilPhase } = { current: 'idle' };
  const wireNoticesRef: { current: WireNotices } = depsOverrides?.wireNoticesRef ?? { current: initialWireNotices };

  const deps: VigilMicLifecycleDeps = mergeWithDescriptors<VigilMicLifecycleDeps>(
    {
      initialAutoMicEnabled: true,
      bridge: { current: client },
      player: { current: player },
      phaseRef,
      wireNoticesRef,
      connectedRef: { current: true },
      now: () => '12:00:00',
      setTranscript: noop,
      answer: noop,
      sfx: { unlock: noop, play: async () => {} },
    },
    depsOverrides,
  );

  const base: VigilMicControllerContext = {
    deps: { current: deps },
    autoMicEnabledRef,
    pttActiveRef,
    listeningActive,
    gatewayMic: { current: gatewayMic },
    microphoneResumeNotBefore: { current: 0 },
    autoResumeListeningAfterSwitch: { current: false },
    microphoneHeldByRefusal: { current: false },
    microphoneStarts: { current: new MicrophoneStartCoordinator() },
    captureGeneration: { current: 0 },
    deviceRefreshSeq: { current: 0 },
    micChoiceRef,
    micDevicesRef,
    micDevicesEnumeratedRef: { current: false },
    micStartFaultRef: { current: '' },
    micFaultRef,
    micPermissionRef: { current: 'granted' },
    microphoneTimers: { current: null },
    micApiFault: '',
    setAutoMicEnabled: applyStateAction(() => autoMicEnabledRef.current, (v) => { autoMicEnabledRef.current = v; }),
    setInputLevel: noop,
    setMicCaptureError: noop,
    setSttStatus: noop,
    setPttActive: applyStateAction(() => pttActiveRef.current, (v) => { pttActiveRef.current = v; }),
    setListening: (live: boolean) => { listeningActive.current = live; },
    setMicChoice: applyStateAction(() => micChoiceRef.current, (v) => { micChoiceRef.current = v; }),
    setMicDevices: applyStateAction(() => micDevicesRef.current, (v) => { micDevicesRef.current = v; }),
    setMicFault: createTestMicFault(micFaultRef),
    startCapture: async () => true,
    enumerateDevices: async () => micDevicesRef.current,
  };

  return mergeWithDescriptors(base, rest);
}

export function createVigilActionsContext(
  overrides: Partial<VigilSessionActionsContext> = {},
): VigilSessionActionsContext {
  const client = createVigilClientDouble();
  const listeningActive = overrides.listeningActive ?? { current: false };
  const phaseRef: { current: VigilPhase } = overrides.phaseRef ?? { current: 'idle' };
  const autoMicEnabledRef = overrides.autoMicEnabledRef ?? { current: true };

  const base: VigilSessionActionsContext = {
    ...createSharedNoopSetters(),
    ...createSharedRefs(client, listeningActive, phaseRef, { autoMicEnabledRef }),
    connected: true,
    micFault: '',
    pttActive: false,
    sessionId: 'sess-1',
    observeSwitch: null,
    room: '',
    replyNoticeOn: false,
    notice: null,
    voiceProfiles: NO_VOICE_PROFILES,
    herdrFocusChallenge: null,
    herdrCommandChallenge: null,
    clientStt: false,
    sessionConfirmed: { current: true },
    typedSeq: { current: 0 },
    motionPlan: { current: false },
    answer: noop,
    sfx: { play: async () => {} },
    ensureReplyNoticeCoordinator: () =>
      testDouble<ReplyNoticeCoordinator>({
        setEnabled: async (on: boolean) => ({
          on,
          state: on ? 'waiting' : 'off',
          capability: { status: 'supported' },
        }),
      }),
    startListening: async () => {},
    setAutoMicEnabled: applyStateAction(() => autoMicEnabledRef.current, (v) => { autoMicEnabledRef.current = v; }),
    setObserveSwitch: noop,
    setRoom: noop,
    setReplyNoticeState: noop,
    setReplyNoticeOn: noop,
    setBindGeneration: noop,
    setShowStatus: noop,
  };

  return mergeWithDescriptors(base, overrides);
}

export function createVigilBridgeEventContext(
  overrides: Partial<VigilBridgeEventContext> = {},
): VigilBridgeEventContext {
  const client = overrides.client ?? createVigilClientDouble();
  const listeningActive = overrides.listeningActive ?? { current: false };
  const phaseRef: { current: VigilPhase } = overrides.phaseRef ?? { current: 'idle' };
  const wireNoticesRef: { current: WireNotices } = overrides.wireNoticesRef ?? { current: initialWireNotices };

  const base: VigilBridgeEventContext = {
    ...createSharedNoopSetters(),
    ...createSharedRefs(client, listeningActive, phaseRef, { wireNoticesRef }),
    client,
    observeSwitch: null,
    state: { admittedSessionId: '', observedFrom: '' },
    setPanelRequest: noop,
    setDiagnostics: noop,
    setPluginStates: noop,
    setRender: noop,
    setAvatarRequest: noop,
    avatarNames: { current: [] },
    avatarActionListeners: { current: new Set() },
    setSupportCharacter: noop,
    setCharacters: noop,
    fallbackCharacter: 'operator',
    workspaceOverride: '/abs/workspace',
    sfx: { play: async () => {} },
    setAvailableModels: noop,
    connectedRef: { current: true },
    setWireNotices: applyStateAction(() => wireNoticesRef.current, (v) => { wireNoticesRef.current = v; }),
    setBrowserSttOffer: noop,
    stopCaptureForGate: noop,
    micFaultRef: { current: '' },
    holdMicrophone: noop,
    retirePendingAvatarSend: noop,
    sessionConfirmed: { current: false },
    setDirectVerbs: noop,
    ensureReplyNoticeCoordinator: () =>
      testDouble<ReplyNoticeCoordinator>({
        onGatewayConnected: noop,
        onWebPushKey: async () => ({
          on: false,
          state: 'off',
          capability: { status: 'supported' },
        }),
        onSessionStarted: noop,
        onPlaybackResumeStarted: async () => ({}),
      }),
    setBrainContext: noop,
    retireLivePresentation: noop,
    setPlaybackLive: noop,
    setLinkClockMs: noop,
  };

  return mergeWithDescriptors(base, overrides);
}

const builtModuleCache = new Map<string, Promise<unknown>>();

async function buildVigilModuleForTest(
  relativeEntrypoint: string,
  env: Record<string, string>,
): Promise<unknown> {
  const key = `${relativeEntrypoint}:${JSON.stringify(env)}`;
  const cached = builtModuleCache.get(key);
  if (cached) return cached;
  const load: Promise<unknown> = (async () => {
    const built = await Bun.build({
      entrypoints: [new URL(relativeEntrypoint, import.meta.url).pathname],
      target: 'bun',
      packages: 'external',
      write: false,
      loader: { '.svg': 'text' },
      define: {
        'import.meta.glob': '__emptyViteGlob',
        'import.meta.env': JSON.stringify(env),
      },
      banner: 'const __emptyViteGlob = () => ({});',
      plugins: [
        {
          name: 'external-absolute-imports',
          setup(build) {
            build.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' }));
            build.onLoad({ filter: /live2d\/pixiStage\.ts$/ }, () => ({
              contents: 'export function createPixiLive2dStage() { throw new Error("live2d unavailable in test"); }',
              loader: 'js',
            }));
            build.onResolve({ filter: /^[^./]/ }, (args) => ({
              path: Bun.resolveSync(args.path, args.resolveDir),
              external: true,
            }));
          },
        },
      ],
    });
    if (!built.success) {
      throw new AggregateError(built.logs, `Could not compile ${relativeEntrypoint}`);
    }
    const source = await built.outputs[0]!.text();
    const loaded: unknown = await import(
      `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
    );
    return loaded;
  })();
  builtModuleCache.set(key, load);
  return load;
}

export async function loadVigilSessionHookForTest(
  gatewayUrl = 'ws://127.0.0.1:1/session-test-fixture',
): Promise<{ useVigilSession: typeof VigilSessionHook }> {
  const mod = await buildVigilModuleForTest('../../src/session/useVigilSession.ts', {
    VITE_VULPINE_VIGIL_AUTO_MIC: 'false',
    VITE_VULPINE_GATEWAY_URL: gatewayUrl,
  });
  return mod as {
    useVigilSession: typeof VigilSessionHook;
  };
}

export async function loadVigilMainForTest(
  gatewayUrl = 'ws://127.0.0.1:1/main-test-fixture',
): Promise<{
  App: typeof VigilAppComponent;
  buildOperatorReading: typeof BuildOperatorReadingFn;
  buildSupportReading: typeof BuildSupportReadingFn;
  framePresentation: typeof FramePresentationFn;
  renderVigilPresentation: typeof RenderVigilPresentationFn;
  resolveStationFrequency: typeof ResolveStationFrequencyFn;
  resolveSystemNotice: typeof ResolveSystemNoticeFn;
  tuneStepValue: typeof TuneStepValueFn;
}> {
  const mod = await buildVigilModuleForTest('../../src/main.tsx', {
    VITE_VULPINE_VIGIL_AUTO_MIC: 'false',
    VITE_VULPINE_GATEWAY_URL: gatewayUrl,
  });
  return mod as {
    App: typeof VigilAppComponent;
    buildOperatorReading: typeof BuildOperatorReadingFn;
    buildSupportReading: typeof BuildSupportReadingFn;
    framePresentation: typeof FramePresentationFn;
    renderVigilPresentation: typeof RenderVigilPresentationFn;
    resolveStationFrequency: typeof ResolveStationFrequencyFn;
    resolveSystemNotice: typeof ResolveSystemNoticeFn;
    tuneStepValue: typeof TuneStepValueFn;
  };
}

export async function loadVigilGatewayClientForTest(
  gatewayUrl = 'ws://127.0.0.1:8780',
): Promise<{
  RustVoiceGatewayClient: typeof RustVoiceGatewayClient;
}> {
  const mod = await buildVigilModuleForTest('../../src/services/gatewayClient.ts', {
    VITE_VULPINE_VIGIL_AUTO_MIC: 'false',
    VITE_VULPINE_GATEWAY_URL: gatewayUrl,
  });
  return mod as {
    RustVoiceGatewayClient: typeof RustVoiceGatewayClient;
  };
}

export async function loadVigilShowcaseForTest(): Promise<{
  Showcase: typeof VigilShowcaseComponent;
}> {
  const mod = await buildVigilModuleForTest('../../src/showcase/main.tsx', {});
  return mod as {
    Showcase: typeof VigilShowcaseComponent;
  };
}

const DEFAULT_FAKE_GATEWAY_FEATURES = [
  'presence',
  'chips',
  'get_state',
  'render_receipt',
  'announce_cue',
  'laughter',
  'avatar_action',
];

export type FakeVigilSocket = {
  readonly url: string;
  readonly sent: object[];
  closed: boolean;
  closeCode: number | null;
  readyState: number;
  open: () => void;
  openAndHandshake: (options?: {
    features?: string[];
    acceptedFeatures?: string[];
    sessionId?: string;
    autoAccept?: boolean;
  }) => void;
  receive: (frame: unknown) => void;
  fail: (code?: number, reason?: string) => void;
  drop: (code?: number, reason?: string) => void;
};

export type FakeVigilGatewayHandle = {
  readonly sockets: FakeVigilSocket[];
  latest: () => FakeVigilSocket | null;
  sentOf: (type: string) => object[];
  restore: () => void;
};

export type VigilHostGlobalsOptions = {
  search?: string;
  setTimeout?: (cb: () => void, ms?: number) => unknown;
  clearTimeout?: (id?: unknown) => void;
};

export type VigilHostGlobalsHandle = {
  readonly storage: Map<string, string>;
  restore: () => void;
};

export function installVigilHostGlobals(options: VigilHostGlobalsOptions = {}): VigilHostGlobalsHandle {
  const keys = ['window', 'document'] as const;
  const saved = Object.fromEntries(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const storage = new Map<string, string>();
  const storageStub = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, value);
    },
    removeItem: (key: string) => {
      storage.delete(key);
    },
  };
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location: { search: options.search ?? '' },
      localStorage: storageStub,
      sessionStorage: storageStub,
      addEventListener() {},
      removeEventListener() {},
      setTimeout: options.setTimeout ?? globalThis.setTimeout,
      clearTimeout: options.clearTimeout ?? globalThis.clearTimeout,
    },
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      visibilityState: 'visible',
      addEventListener() {},
      removeEventListener() {},
    },
  });
  return {
    storage,
    restore: () => {
      for (const key of keys) {
        const descriptor = saved[key];
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

export function installFakeVigilGateway(): FakeVigilGatewayHandle {
  const nativeWebSocket = globalThis.WebSocket;
  const sockets: FakeVigilSocket[] = [];
  const allSent: object[] = [];
  let sessionSeq = 0;

  class FakeSocketImpl {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readonly url: string;
    readonly sent: object[] = [];
    closed = false;
    closeCode: number | null = null;
    readyState = FakeSocketImpl.CONNECTING;
    binaryType = 'arraybuffer';
    onopen: (() => void) | null = null;
    onclose: ((ev?: { code: number; reason: string; wasClean: boolean }) => void) | null = null;
    onerror: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    private features: string[] = [...DEFAULT_FAKE_GATEWAY_FEATURES];
    private acceptedFeatures: string[] | undefined;
    private autoAccept = true;
    private nextSessionId = 's-vigil-1';
    private leaseGeneration = 1;

    constructor(url: string) {
      this.url = url;
      sockets.push(this);
    }

    open() {
      this.readyState = FakeSocketImpl.OPEN;
      this.onopen?.();
    }

    openAndHandshake(options?: {
      features?: string[];
      acceptedFeatures?: string[];
      sessionId?: string;
      autoAccept?: boolean;
    }) {
      this.features = options?.features ? [...options.features] : [...DEFAULT_FAKE_GATEWAY_FEATURES];
      this.acceptedFeatures = options?.acceptedFeatures ? [...options.acceptedFeatures] : undefined;
      this.autoAccept = options?.autoAccept ?? true;
      sessionSeq += 1;
      this.leaseGeneration = sessionSeq;
      this.nextSessionId = options?.sessionId ?? `s-vigil-${sessionSeq}`;
      this.open();
      this.receive({
        type: 'hello',
        protocol_version: PROTOCOL_VERSION,
        binary_audio: true,
        features: this.features,
      });
    }

    send(raw: unknown) {
      if (typeof raw !== 'string') return;
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
      this.sent.push(parsed);
      allSent.push(parsed);
      const type: unknown = Reflect.get(parsed, 'type');
      if (type === 'hello' && this.autoAccept) {
        this.receive({
          type: 'capabilities_accepted',
          input_sample_rate_hz: 24000,
          input_channels: 1,
          binary_audio: true,
          features: this.acceptedFeatures ?? this.features,
          owner: {
            owner_id: '00000000-0000-4000-8000-000000000001',
            resume_token: 'ab'.repeat(32),
            lease_generation: this.leaseGeneration,
          },
        });
      } else if (type === 'start_session') {
        this.receive({
          type: 'session_started',
          session_id: this.nextSessionId,
          continuity_id: `cont-${this.nextSessionId}`,
          model: null,
          interaction_mode: {
            requested: null,
            effective: 'radio',
            live: 'radio',
            schema_version: 1,
            policy_digest: 'ab'.repeat(32),
            source: 'builtin_default',
            apply_class: 'session_rebind',
            generation: 1,
          },
        });
      }
    }

    close(code?: number) {
      this.readyState = FakeSocketImpl.CLOSED;
      this.closed = true;
      this.closeCode = code ?? 1000;
    }

    fail(code = 1006, reason = '') {
      this.onerror?.();
      this.drop(code, reason);
    }

    drop(code = 1006, reason = 'lost') {
      this.readyState = FakeSocketImpl.CLOSED;
      this.closed = true;
      this.closeCode = code;
      this.onclose?.({ code, reason, wasClean: code === 1000 });
    }

    receive(frame: unknown) {
      this.onmessage?.({ data: JSON.stringify(frame) });
    }
  }

  Object.defineProperty(globalThis, 'WebSocket', {
    configurable: true,
    writable: true,
    value: FakeSocketImpl,
  });

  return {
    sockets,
    latest: () => (sockets.length > 0 ? sockets[sockets.length - 1]! : null),
    sentOf: (type: string) => allSent.filter((frame) => Reflect.get(frame, 'type') === type),
    restore: () => {
      Object.defineProperty(globalThis, 'WebSocket', {
        configurable: true,
        writable: true,
        value: nativeWebSocket,
      });
    },
  };
}

export type ObservedVigilPlayers = {
  readonly players: StreamingAudioPlayer[];
  readonly resetCalls: Array<{ player: StreamingAudioPlayer; reason: string | undefined }>;
  readonly closeCalls: StreamingAudioPlayer[];
  latest: () => StreamingAudioPlayer | null;
  restore: () => void;
};

export function observeVigilPlayers(): ObservedVigilPlayers {
  const players: StreamingAudioPlayer[] = [];
  const resetCalls: Array<{ player: StreamingAudioPlayer; reason: string | undefined }> = [];
  const closeCalls: StreamingAudioPlayer[] = [];
  const record = (player: StreamingAudioPlayer) => {
    if (!players.includes(player)) players.push(player);
  };
  const proto = StreamingAudioPlayer.prototype;
  const origStop = proto.stop;
  const origResetOutput = proto.resetOutput;
  const origClose = proto.close;
  proto.stop = function stopSpy(this: StreamingAudioPlayer, ...args) {
    record(this);
    return origStop.apply(this, args);
  };
  proto.resetOutput = function resetOutputSpy(this: StreamingAudioPlayer, reason?: string) {
    record(this);
    resetCalls.push({ player: this, reason });
    return origResetOutput.call(this, reason);
  };
  proto.close = function closeSpy(this: StreamingAudioPlayer) {
    record(this);
    closeCalls.push(this);
    return origClose.call(this);
  };
  return {
    players,
    resetCalls,
    closeCalls,
    latest: () => (players.length > 0 ? players[players.length - 1]! : null),
    restore: () => {
      proto.stop = origStop;
      proto.resetOutput = origResetOutput;
      proto.close = origClose;
    },
  };
}

export function helloRenderKinds(gateway: FakeVigilGatewayHandle): readonly string[] | undefined {
  const hello = gateway.sentOf('hello')[0];
  if (!hello) return undefined;
  const caps: unknown = Reflect.get(hello, 'capabilities');
  if (typeof caps !== 'object' || caps === null) return undefined;
  const kinds: unknown = Reflect.get(caps, 'render_kinds');
  return Array.isArray(kinds) && kinds.every((k): k is string => typeof k === 'string') ? kinds : undefined;
}

type PresenceWireEvent = Extract<ServerEvent, { type: 'presence' }>;
type ChipWireEvent = Extract<ServerEvent, { type: 'chip' }>;
type SessionBridgeEvent = Extract<BridgeEvent, { type: 'session' }>;
type StateSnapshotWire = Omit<Extract<ServerEvent, { type: 'state' }>, 'type'>;

export function makeSessionEvent(overrides: Partial<SessionBridgeEvent> = {}): SessionBridgeEvent {
  return {
    type: 'session',
    interactionMode: null,
    sessionId: 's-1',
    model: null,
    ...overrides,
  };
}

export function makeStateEvent(
  overrides: Partial<StateSnapshotWire> = {},
): Extract<BridgeEvent, { type: 'state' }> {
  return {
    type: 'state',
    state: {
      presence: null,
      chips: [],
      mood_current: null,
      features: [],
      seq: 1,
      at_ms: 1,
      ...overrides,
    },
  };
}

export function makePresenceEvent(overrides: Partial<PresenceWireEvent> = {}): PresenceWireEvent {
  return {
    type: 'presence',
    bound: true,
    phase: 'thinking',
    radio_mode: 'off',
    source: 'none',
    reason: 'brain_tool_started',
    idle_s: 0,
    last_activity_at_ms: 1,
    seq: 1,
    anchor: null,
    turn_id: null,
    ...overrides,
  };
}

export function makeChipEvent(overrides: Partial<ChipWireEvent> = {}): ChipWireEvent {
  return {
    type: 'chip',
    id: 1,
    kind: 'radio',
    text_key: 'roger',
    tone: 'ok',
    turn_id: null,
    ttl_ms: 3000,
    seq: 1,
    at_ms: 1,
    ...overrides,
  };
}

export function makePlayoutReport(overrides: Partial<PlaybackPlayoutReport> = {}): PlaybackPlayoutReport {
  return {
    chunks: 3,
    gaps: 0,
    gap_ms: 0,
    max_gap_ms: 0,
    min_buffer_ahead_ms: 42,
    ...overrides,
  };
}

export type LiveVigilSessionHandle = {
  dom: Dom;
  gateway: FakeVigilGatewayHandle;
  mounted: Mounted;
  session: () => VigilSession;
  cleanup: () => Promise<void>;
};

export async function mountLiveVigilSession(options?: {
  url?: string;
  gatewayUrl?: string;
  features?: string[];
  sessionId?: string;
  handshake?: boolean;
  beforeMount?: (dom: Dom) => void;
}): Promise<LiveVigilSessionHandle> {
  const dom = await installDom(options?.url ?? 'http://127.0.0.1:5173/');
  const gateway = installFakeVigilGateway();
  try {
    options?.beforeMount?.(dom);
    const { useVigilSession } = await loadVigilSessionHookForTest(options?.gatewayUrl);
    let latest: VigilSession | null = null;
    function SessionProbe() {
      const s = useVigilSession();
      useEffect(() => {
        latest = s;
      });
      return null;
    }
    const mounted = await dom.render(createElement(SessionProbe));
    await waitFor(() => gateway.latest() !== null && latest !== null, 2000, 'initial Vigil session socket');
    if (options?.handshake !== false) {
      gateway.latest()!.openAndHandshake({
        features: options?.features,
        sessionId: options?.sessionId,
      });
      await waitFor(
        () => latest !== null && latest.connected && latest.sessionId !== '',
        2000,
        'Vigil session handshake',
      );
    }
    return {
      dom,
      gateway,
      mounted,
      session: () => latest!,
      async cleanup() {
        mounted.unmount();
        gateway.restore();
        await dom.uninstall();
      },
    };
  } catch (error) {
    gateway.restore();
    await dom.uninstall();
    throw error;
  }
}
