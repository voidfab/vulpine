import { afterEach, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BROWSER_STT_MODEL, initialBrowserSttOffer } from '@voidfab/vulpine-voice-client';

import { useBrowserStt } from '../src/session/useBrowserStt';
import { VigilBrowserStt } from '../src/VigilBrowserStt';
import { installDom, waitFor, type Dom } from './dom/harness';
import * as browserSttModel from './tla/browserStt.tla';

const offered = { offered: true, reason: 'transport_closed', sessionId: 's1' };
const noop = () => {};
const render = (props: Partial<Parameters<typeof VigilBrowserStt>[0]>) =>
  renderToStaticMarkup(<VigilBrowserStt
    offer={initialBrowserSttOffer}
    loader="idle"
    recording={false}
    onEnable={noop}
    onDictate={noop}
    {...props}
  />);

describe('VigilBrowserStt', () => {
  test('shows nothing while the gateway recogniser is up', () => {
    expect(render({})).toBe('');
    expect(render({ loader: 'ready' })).toBe('');
  });

  test('offers the mode with the pinned model and its size, no badge yet', () => {
    const html = render({ offer: offered });
    expect(html).toContain('data-chrome="browser-stt-offer"');
    expect(html).toContain('whisper-tiny.en');
    expect(html).toContain(`${BROWSER_STT_MODEL.approxMegabytes} MB`);
    expect(html).not.toContain('data-chrome="browser-stt-badge"');
  });

  test('says when the download is under way or failed', () => {
    expect(render({ offer: offered, loader: 'loading' })).toContain('Downloading');
    expect(render({ offer: offered, loader: 'failed' })).toContain('Retry');
  });

  test('shows the browser STT badge and the dictate control once loaded', () => {
    const html = render({ offer: offered, loader: 'ready', device: 'webgpu' });
    expect(html).toContain('data-chrome="browser-stt-badge"');
    expect(html).toContain('browser STT');
    expect(html).toContain('data-chrome="browser-stt-dictate"');
    expect(html).toContain('Dictate');
    expect(render({ offer: offered, loader: 'ready', recording: true })).toContain('Send dictation');
  });
});

describe('useBrowserStt lifecycle guards', () => {
  let dom: Dom | null = null;
  const origMediaDevices = Object.getOwnPropertyDescriptor(globalThis.navigator ?? {}, 'mediaDevices');
  const origMediaRecorder = globalThis.MediaRecorder;
  const origAudioContext = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');

  afterEach(async () => {
    await dom?.uninstall();
    dom = null;
    if (origMediaDevices) Object.defineProperty(globalThis.navigator, 'mediaDevices', origMediaDevices);
    globalThis.MediaRecorder = origMediaRecorder;
    if (origAudioContext) Object.defineProperty(globalThis, 'AudioContext', origAudioContext);
    else Reflect.deleteProperty(globalThis, 'AudioContext');
  });

  test('deduplicates concurrent getUserMedia and stops tracks when unmounted mid-request or mid-recording', async () => {
    dom = await installDom();
    let resolveMic: ((stream: MediaStream) => void) | null = null;
    let micCalls = 0;
    let trackStops = 0;
    let recorderStarts = 0;
    let recorderStops = 0;
    const makeStream = (): MediaStream =>
      // SAFETY: test double implements the MediaStream track-stop contract used by useBrowserStt
      ({ getTracks: () => [{ stop: () => { trackStops += 1; } }] }) as never;

    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: () => {
          micCalls += 1;
          return new Promise<MediaStream>((resolve) => {
            resolveMic = resolve;
          });
        },
      },
    });
    class FakeMediaRecorder {
      mimeType = 'audio/webm';
      state: 'inactive' | 'recording' = 'inactive';
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      start() {
        this.state = 'recording';
        recorderStarts += 1;
      }
      stop() {
        this.state = 'inactive';
        recorderStops += 1;
        this.onstop?.();
      }
    }
    Reflect.set(globalThis, 'MediaRecorder', FakeMediaRecorder);

    let api: ReturnType<typeof useBrowserStt> | null = null;
    function Harness() {
      api = useBrowserStt(() => 'sent', () => {});
      return createElement('div', null, api.recording ? 'rec' : 'idle');
    }

    const first = await dom.render(createElement(Harness));
    api!.dictate();
    api!.dictate();
    expect(micCalls).toBe(1);
    first.unmount();
    resolveMic!(makeStream());
    await waitFor(() => trackStops === 1);
    expect(recorderStarts).toBe(0);

    const second = await dom.render(createElement(Harness));
    api!.dictate();
    resolveMic!(makeStream());
    await waitFor(() => recorderStarts === 1);
    second.unmount();
    expect(recorderStops).toBe(1);
    expect(trackStops).toBe(2);
  });

  test('tla-ts regressions: async stop dedupe, media.start throw, missing mediaDevices, onerror cleanup, and remount generation fence', async () => {
    dom = await installDom();
    const notes: string[] = [];
    const pendingMics: Array<(stream: MediaStream) => void> = [];
    let trackStops = 0;
    let stopCalls = 0;
    let shouldThrowStart = false;
    const recorders: AsyncFakeMediaRecorder[] = [];

    const makeStream = (): MediaStream =>
      // SAFETY: test double implements the MediaStream track-stop contract used by useBrowserStt
      ({ getTracks: () => [{ stop: () => { trackStops += 1; } }] }) as never;

    class AsyncFakeMediaRecorder {
      mimeType = 'audio/webm';
      state: 'inactive' | 'recording' = 'inactive';
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        recorders.push(this);
      }
      start() {
        if (shouldThrowStart) throw new Error('start boom');
        this.state = 'recording';
      }
      stop() {
        if (this.state === 'inactive') throw new Error('InvalidStateError');
        this.state = 'inactive';
        stopCalls += 1;
      }
    }
    Reflect.set(globalThis, 'MediaRecorder', AsyncFakeMediaRecorder);

    let api: ReturnType<typeof useBrowserStt> | null = null;
    function Harness() {
      api = useBrowserStt(() => 'sent', (msg) => notes.push(msg));
      return createElement('div', null, api.recording ? 'rec' : 'idle');
    }

    Object.defineProperty(globalThis.navigator, 'mediaDevices', { configurable: true, value: undefined });
    const mounted = await dom.render(createElement(Harness));
    api!.dictate();
    expect(notes.at(-1)).toContain('Browser STT mic refused');

    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: () => new Promise<MediaStream>((resolve) => { pendingMics.push(resolve); }),
      },
    });

    shouldThrowStart = true;
    api!.dictate();
    expect(pendingMics).toHaveLength(1);
    pendingMics.shift()!(makeStream());
    await waitFor(() => trackStops === 1);
    expect(notes.at(-1)).toContain('start boom');
    expect(api!.recording).toBe(false);

    shouldThrowStart = false;
    api!.dictate();
    expect(pendingMics).toHaveLength(1);
    pendingMics.shift()!(makeStream());
    await waitFor(() => api!.recording === true);
    api!.dictate();
    api!.dictate();
    expect(stopCalls).toBe(1);
    recorders.at(-1)!.onstop?.();
    recorders.at(-1)!.onstop?.();
    await waitFor(() => api!.recording === false);
    expect(trackStops).toBe(2);

    api!.dictate();
    pendingMics.shift()!(makeStream());
    await waitFor(() => api!.recording === true);
    recorders.at(-1)!.onerror?.();
    await waitFor(() => api!.recording === false);
    expect(trackStops).toBe(3);

    api!.dictate();
    expect(pendingMics).toHaveLength(1);
    mounted.unmount();
    const remounted = await dom.render(createElement(Harness));
    api!.dictate();
    expect(pendingMics).toHaveLength(2);
    pendingMics.shift()!(makeStream());
    await waitFor(() => trackStops === 4);
    expect(api!.recording).toBe(false);
    pendingMics.shift()!(makeStream());
    await waitFor(() => api!.recording === true);
    remounted.unmount();
    expect(trackStops).toBe(5);
  });

  test('isolates hostile getters (error.message, event.data.size, media.mimeType, AudioContext, MediaStream) and sanitizes note() with emoji ZWJ parity', async () => {
    dom = await installDom();
    const EMOJI_ZWJ = '\u{1F469}\u200d\u{1F4BB} \u{1F3F3}\ufe0f\u200d\u{1F308}';
    const notes: string[] = [];
    const sentTexts: string[] = [];
    let trackStops = 0;
    let loadImpl: () => Promise<{ device: 'webgpu' | 'wasm'; transcribe: (pcm: Float32Array) => Promise<string> }> = async () => ({
      device: 'wasm',
      transcribe: async () => 'hello world',
    });
    const fakeLoader = {
      state: 'idle' as const,
      load: () => loadImpl(),
    };
    const makeStream = (): MediaStream =>
      // SAFETY: test double implements MediaStream.getTracks() with one throwing track and one clean track
      ({
        getTracks: () => [
          { stop: () => { throw new Error('track stop boom'); } },
          { stop: () => { trackStops += 1; } },
        ],
      }) as never;

    const recorders: HostileMediaRecorder[] = [];
    let throwMimeType = false;
    class HostileMediaRecorder {
      state: 'inactive' | 'recording' = 'inactive';
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        recorders.push(this);
      }
      get mimeType(): string {
        if (throwMimeType) throw new Error('hostile mimeType getter');
        return 'audio/webm';
      }
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
      }
    }
    Reflect.set(globalThis, 'MediaRecorder', HostileMediaRecorder);

    let decodeError: unknown = null;
    let closeThrows = false;
    class FakeAudioContext {
      async decodeAudioData(_buf: ArrayBuffer) {
        if (decodeError) throw decodeError;
        return { getChannelData: () => new Float32Array([0.1, 0.2]) };
      }
      get close() {
        if (closeThrows) throw new Error('hostile close getter');
        return () => {
          throw new Error('sync close boom');
        };
      }
    }
    Object.defineProperty(globalThis, 'AudioContext', { configurable: true, writable: true, value: FakeAudioContext });

    let gumImpl: () => Promise<MediaStream> = async () => makeStream();
    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => gumImpl() },
    });

    let api: ReturnType<typeof useBrowserStt> | null = null;
    function Harness() {
      api = useBrowserStt(
        (text) => {
          sentTexts.push(text);
          return 'sent';
        },
        (msg) => notes.push(msg),
        fakeLoader,
      );
      return createElement('div', null, api.state);
    }

    const mounted = await dom.render(createElement(Harness));

    const hostileLoadErr = {
      get message(): string { throw new Error('boom getter'); },
      toString(): string { throw new Error('boom toString'); },
    };
    loadImpl = async () => { throw hostileLoadErr; };
    api!.enable();
    await waitFor(() => notes.length === 1);
    expect(notes[0]).toBe('Browser STT failed to load: unable to load speech model.');

    gumImpl = async () => {
      throw new Error(`\ufeff\x1b[31m\u202eDenied\n\tmic ${EMOJI_ZWJ}\u200b\x1b[0m`);
    };
    api!.dictate();
    await waitFor(() => notes.length === 2);
    expect(notes[1]).toBe(`Browser STT mic refused: Denied mic ${EMOJI_ZWJ}`);
    // oxlint-disable-next-line no-control-regex
    expect(notes[1]).not.toMatch(/[\r\n\t\x1b\u200b\u202e\ufeff]/);

    loadImpl = async () => ({
      device: 'wasm',
      transcribe: async () => 'transcribed words',
    });
    api!.enable();
    await waitFor(() => api!.state === 'ready');

    gumImpl = async () => makeStream();
    throwMimeType = true;
    closeThrows = true;
    api!.dictate();
    await waitFor(() => api!.recording === true);
    const hostileEvent = {};
    Object.defineProperty(hostileEvent, 'data', { get() { throw new Error('hostile data'); } });
    recorders.at(-1)!.ondataavailable?.(hostileEvent as never);
    const hostileBlob = {};
    Object.defineProperty(hostileBlob, 'size', { get() { throw new Error('hostile size'); } });
    recorders.at(-1)!.ondataavailable?.({ data: hostileBlob } as never);
    recorders.at(-1)!.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3])]) });
    api!.dictate();
    recorders.at(-1)!.onstop?.();
    await waitFor(() => sentTexts.length === 1);
    expect(sentTexts).toEqual(['transcribed words']);
    expect(trackStops).toBe(1);

    throwMimeType = false;
    closeThrows = false;
    decodeError = new Error(`\x1b]8;;https://evil.invalid\x07Decode\r\nfailed ${EMOJI_ZWJ}\u2066`);
    api!.dictate();
    await waitFor(() => api!.recording === true);
    api!.dictate();
    recorders.at(-1)!.onstop?.();
    await waitFor(() => notes.length === 3);
    expect(notes[2]).toBe(`Browser STT failed: Decode failed ${EMOJI_ZWJ}`);
    // oxlint-disable-next-line no-control-regex
    expect(notes[2]).not.toMatch(/[\r\n\t\x1b\u2066]|evil\.invalid/);

    decodeError = new Error('\ufeff\x1b[31m\u202e\u200b');
    api!.dictate();
    await waitFor(() => api!.recording === true);
    api!.dictate();
    recorders.at(-1)!.onstop?.();
    await waitFor(() => notes.length === 4);
    expect(notes[3]).toBe('Browser STT failed: audio transcription failed.');

    mounted.unmount();
  });

  test('dedupes concurrent enable(), fences stale loader rejection across unmount/remount, and keeps recording false on sync onerror in start()', async () => {
    dom = await installDom();
    const notes: string[] = [];
    const pendingLoads: Array<{
      resolve: (engine: { device: 'wasm'; transcribe: (pcm: Float32Array) => Promise<string> }) => void;
      reject: (reason?: unknown) => void;
    }> = [];
    let loadCalls = 0;
    const fakeLoader = {
      state: 'idle' as const,
      load: () => {
        loadCalls += 1;
        return new Promise<{ device: 'wasm'; transcribe: (pcm: Float32Array) => Promise<string> }>((resolve, reject) => {
          pendingLoads.push({ resolve, reject });
        });
      },
    };
    let trackStops = 0;
    const makeStream = (): MediaStream =>
      // SAFETY: test double implements MediaStream.getTracks() for synchronous onerror cleanup check
      ({ getTracks: () => [{ stop: () => { trackStops += 1; } }] }) as never;
    class SyncErrorMediaRecorder {
      mimeType = 'audio/webm';
      state: 'inactive' | 'recording' = 'inactive';
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: (() => void) | null = null;
      start() {
        this.onerror?.();
      }
      stop() {
        this.state = 'inactive';
      }
    }
    Reflect.set(globalThis, 'MediaRecorder', SyncErrorMediaRecorder);
    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => makeStream() },
    });

    let api: ReturnType<typeof useBrowserStt> | null = null;
    function Harness() {
      api = useBrowserStt(() => 'sent', (msg) => notes.push(msg), fakeLoader);
      return createElement('div', null, `${api.state}:${api.recording ? 'rec' : 'idle'}`);
    }

    const first = await dom.render(createElement(Harness));
    api!.enable();
    api!.enable();
    await waitFor(() => loadCalls === 1);
    first.unmount();

    const second = await dom.render(createElement(Harness));
    api!.enable();
    await waitFor(() => loadCalls === 2);
    pendingLoads[1]!.resolve({ device: 'wasm', transcribe: async () => 'ok' });
    await waitFor(() => api!.state === 'ready');
    pendingLoads[0]!.reject(new Error('stale load failure'));
    await Promise.resolve();
    await Promise.resolve();
    expect(api!.state).toBe('ready');
    expect(notes.some((note) => note.includes('stale load failure'))).toBe(false);

    api!.dictate();
    await waitFor(() => trackStops === 1);
    expect(api!.recording).toBe(false);
    second.unmount();
  });

  test('resets ready engine and fences stale load on sttLoader identity swap, and matches browserStt.tla.ts parity', async () => {
    dom = await installDom();
    const notes: string[] = [];
    let rejectOld!: (err?: unknown) => void;
    const loaderA = {
      state: 'idle' as const,
      load: () => new Promise<{ device: 'wasm'; transcribe: (pcm: Float32Array) => Promise<string> }>((_res, rej) => {
        rejectOld = rej;
      }),
    };
    const loaderB = {
      state: 'idle' as const,
      load: async () => ({ device: 'webgpu' as const, transcribe: async () => 'from-b' }),
    };

    let api: ReturnType<typeof useBrowserStt> | null = null;
    function Harness({ sttLoader }: { sttLoader: typeof loaderA | typeof loaderB }) {
      api = useBrowserStt(() => 'sent', (msg) => notes.push(msg), sttLoader);
      return createElement('div', null, `${api.state}:${api.device ?? 'none'}`);
    }

    const mounted = await dom.render(createElement(Harness, { sttLoader: loaderA }));
    api!.enable();
    await waitFor(() => api!.state === 'loading');

    mounted.rerender(createElement(Harness, { sttLoader: loaderB }));
    await waitFor(() => api!.state === 'ready' || api!.state === 'idle');
    expect(api!.state).toBe('idle');
    expect(api!.device).toBeNull();

    rejectOld(new Error('old loader failed'));
    await Promise.resolve();
    await Promise.resolve();
    expect(api!.state).toBe('idle');
    expect(notes).toEqual([]);

    api!.enable();
    await waitFor(() => api!.state === 'ready');
    expect(api!.device).toBe('webgpu');
    mounted.unmount();

    const assertInvariants = () => {
      expect(browserSttModel.noLeakedStreamOrRecorder()).toBe(true);
      expect(browserSttModel.noConcurrentRecorders()).toBe(true);
      expect(browserSttModel.noDoubleStopOnInactive()).toBe(true);
      expect(browserSttModel.noWedgedStartingFlag()).toBe(true);
      expect(browserSttModel.noStaleSendOrPostDisposeMutation()).toBe(true);
      expect(browserSttModel.recordingMatchesActiveRecorder()).toBe(true);
      expect(browserSttModel.noStaleLoadClobber()).toBe(true);
    };
    let seed = 0x62737431;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    for (let i = 0; i < 200; i += 1) {
      switch (rand() % 8) {
        case 0: browserSttModel.enableLoader(); break;
        case 1: browserSttModel.settleLoader((rand() & 1) === 1); break;
        case 2: browserSttModel.clickDictate((rand() & 1) === 1); break;
        case 3: {
          const outcome = rand() % 4;
          browserSttModel.settleGetUserMedia(
            (rand() & 1) === 1 ? 2 : 1,
            outcome === 0 ? 'ok' : outcome === 1 ? 'start_throws' : outcome === 2 ? 'start_sync_error' : 'refused',
          );
          break;
        }
        case 4: browserSttModel.onRecorderStop((rand() & 1) === 1 ? 2 : 1, (rand() & 1) === 1); break;
        case 5: browserSttModel.onRecorderError((rand() & 1) === 1 ? 2 : 1); break;
        case 6: browserSttModel.disposeUnmount(); break;
        default: browserSttModel.remount(); break;
      }
      assertInvariants();
    }
  });
});
