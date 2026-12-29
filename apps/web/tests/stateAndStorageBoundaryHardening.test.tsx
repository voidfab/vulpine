import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { initialTurnLog, type TurnLog } from '@voidfab/vulpine-voice-client/presentation';

import { conversationSampleWanted } from '../src/conversationSample';
import { ConversationLog } from '../src/ConversationLog';
import { AUTOMATIC_CAMERA, CAMERA_CHOICE_STORAGE_KEY, loadCameraChoice, videoInputs, type CameraDevice } from '../src/effects/cameraChoice';
import { lastLines } from '../src/frame/parts';
import { frameFor, panelHomeFor } from '../src/frame/registry';
import { SignalMeter } from '../src/frame/SignalMeter';
import { VIGIL_FRAME_IDS, type VigilFrameId } from '../src/frame/types';
import { clampInputChannel, formatClock, sanitizeDiagnostics } from '../src/operations/operationsShared';
import { showcaseHref } from '../src/operations/sections/DiagnosticsOptions';
import { atlasCellStyle } from '../src/portrait/AtlasPortrait';
import type { PortraitAtlas } from '../src/portrait/manifest';
import { RenderPanel } from '../src/render/RenderPanel';
import { loadMicChoice, MIC_CHOICE_STORAGE_KEY, micChoiceDefaults, micStreamerOptions, resolveMicDevice, type MicChoice, type MicDevice } from '../src/session/micChoice';
import { observeNotice } from '../src/session/observeSession';
import { dealCards, galleryColumns, serialOf } from '../src/showcase/PanelGallery';
import { parseShowcaseFocus } from '../src/showcase/switches';
import { installDom, testDouble, waitFor } from './dom/harness';

function memoryStorage(seed: Record<string, string>) {
  const store = new Map(Object.entries(seed));
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
  };
}

describe('storage JSON, size & prototype-pollution boundary hardening', () => {
  test('loadMicChoice rejects oversized, non-plain, and prototype-inherited storage values', () => {
    const defaults = micChoiceDefaults({});
    const oversized = JSON.stringify({ deviceId: 'a'.repeat(5000), deviceLabel: 'x', inputChannel: 1, rawCapture: false });
    expect(loadMicChoice(memoryStorage({ [MIC_CHOICE_STORAGE_KEY]: oversized }), defaults)).toEqual(defaults);
    expect(loadMicChoice(memoryStorage({ [MIC_CHOICE_STORAGE_KEY]: '[]' }), defaults)).toEqual(defaults);
    expect(loadMicChoice(memoryStorage({ [MIC_CHOICE_STORAGE_KEY]: 'null' }), defaults)).toEqual(defaults);

    const protoKey = 'deviceLabel';
    const hadOwn = Object.hasOwn(Object.prototype, protoKey);
    Object.defineProperty(Object.prototype, protoKey, { value: 'polluted', configurable: true, writable: true });
    try {
      const partial = JSON.stringify({ deviceId: 'mic-1', inputChannel: 1, rawCapture: true });
      expect(loadMicChoice(memoryStorage({ [MIC_CHOICE_STORAGE_KEY]: partial }), defaults)).toEqual(defaults);
    } finally {
      if (!hadOwn) Reflect.deleteProperty(Object.prototype, protoKey);
    }

    expect(resolveMicDevice(defaults, testDouble<MicDevice[]>(null))).toBe('');
    expect(micStreamerOptions(testDouble<MicChoice>({ ...defaults, rawCapture: 'yes' }), []).rawCapture).toBe(false);
  });

  test('loadCameraChoice rejects oversized, non-plain, and prototype-inherited storage values', () => {
    const oversized = JSON.stringify({ deviceId: 'x'.repeat(5000), deviceLabel: 'cam' });
    expect(loadCameraChoice(memoryStorage({ [CAMERA_CHOICE_STORAGE_KEY]: oversized }))).toEqual(AUTOMATIC_CAMERA);
    expect(loadCameraChoice(memoryStorage({ [CAMERA_CHOICE_STORAGE_KEY]: '[]' }))).toEqual(AUTOMATIC_CAMERA);
    expect(loadCameraChoice(memoryStorage({ [CAMERA_CHOICE_STORAGE_KEY]: '42' }))).toEqual(AUTOMATIC_CAMERA);
    expect(videoInputs(testDouble<CameraDevice[]>(null))).toEqual([]);
  });

  test('sanitizeDiagnostics drops prototype keys and survives throwing getters', () => {
    const hostile: object = { ok: 'value' };
    Object.defineProperty(hostile, '__proto__', { value: { polluted: true }, enumerable: true, configurable: true });
    Object.defineProperty(hostile, '\u200b__proto__', { value: { hidden: true }, enumerable: true, configurable: true });
    Object.defineProperty(hostile, 'constructor', { value: 'bad', enumerable: true, configurable: true });
    Object.defineProperty(hostile, 'explodes', {
      enumerable: true,
      get() { throw new Error('boom'); },
    });
    const [entry] = sanitizeDiagnostics([{ at: 1, source: 'gateway', event: 'test', data: hostile }]);
    const data = entry?.data;
    expect(data && typeof data === 'object').toBe(true);
    expect(data ? Reflect.get(data, 'ok') : undefined).toBe('value');
    expect(data ? Reflect.get(data, 'explodes') : undefined).toBe('[unreadable]');
    expect(data ? Object.hasOwn(data, '__proto__') : true).toBe(false);
    expect(data ? Object.hasOwn(data, 'constructor') : true).toBe(false);
  });
});

describe('URL hash, query, scheme & prototype-lookup boundary hardening', () => {
  test('parseShowcaseFocus accepts known frames and panels, rejects unknown, malformed, or hostile hashes', () => {
    expect(parseShowcaseFocus('', VIGIL_FRAME_IDS)).toBe('all');
    expect(parseShowcaseFocus('#panels', VIGIL_FRAME_IDS)).toBe('panels');
    expect(parseShowcaseFocus('#eros', VIGIL_FRAME_IDS)).toBe('eros');
    expect(parseShowcaseFocus('#restored', VIGIL_FRAME_IDS)).toBe('restored');
    expect(parseShowcaseFocus('#bogus', VIGIL_FRAME_IDS)).toBe('all');
    expect(parseShowcaseFocus('#__proto__', VIGIL_FRAME_IDS)).toBe('all');
    expect(parseShowcaseFocus('#constructor', VIGIL_FRAME_IDS)).toBe('all');
    expect(parseShowcaseFocus('#%E0%A4%A', VIGIL_FRAME_IDS)).toBe('all');
    expect(parseShowcaseFocus('#eros%0A', VIGIL_FRAME_IDS)).toBe('all');
    expect(parseShowcaseFocus('#panels\u200b', VIGIL_FRAME_IDS)).toBe('all');
    expect(parseShowcaseFocus('#javascript:alert(1)', VIGIL_FRAME_IDS)).toBe('all');
  });

  test('showcaseHref rejects unsafe schemes, traversal, protocol-relative URLs, and query/fragment injection', () => {
    expect(showcaseHref({ kind: 'clip', folder: '/clips', model: '' })).toBe('/showcase.html?clips=%2Fclips');
    expect(showcaseHref({ kind: 'clip', folder: 'https://example.test/fox', model: '' })).toBe('/showcase.html?clips=https%3A%2F%2Fexample.test%2Ffox');
    for (const bad of ['javascript:alert(1)', 'data:text/html,hi', '//evil.test/x', '../secret', '/clips?evil=1', '/clips#frag', '/clips\n']) {
      expect(showcaseHref({ kind: 'clip', folder: bad, model: '' })).toBe('/showcase.html');
    }
  });

  test('atlasCellStyle rejects unsafe URL schemes and non-finite geometry', () => {
    const atlas: PortraitAtlas = {
      sheet: 'sheet.png', frameWidth: 64, frameHeight: 64, columns: Number.NaN, rows: Number.POSITIVE_INFINITY,
      neutral: { row: 0, col: 0 }, states: {},
    };
    const badScheme = atlasCellStyle(atlas, 'javascript:alert(1)', Number.NaN, Number.POSITIVE_INFINITY);
    expect(badScheme.backgroundImage).toBeUndefined();
    expect(badScheme.backgroundSize).toBe('100% 100%');
    expect(badScheme.backgroundPosition).toBe('0% 0%');
    expect(atlasCellStyle(atlas, 'data:image/svg+xml,<svg/>', 0, 0).backgroundImage).toBeUndefined();
    expect(atlasCellStyle(atlas, '//evil.test/s.png', 0, 0).backgroundImage).toBeUndefined();
  });

  test('frameFor and panelHomeFor fail safe on prototype keys and unknown ids', () => {
    for (const raw of ['__proto__', 'constructor', 'toString', 'unknown']) {
      const bad = testDouble<VigilFrameId>(raw);
      expect(frameFor(bad).id).toBe('eros');
      expect(panelHomeFor(bad, 'desk')).toBe('rail');
      expect(panelHomeFor(bad, 'phone')).toBe('rail');
    }
  });

  test('conversationSampleWanted rejects control, invisible, and lone-surrogate query values', () => {
    expect(conversationSampleWanted('?conversation=sample')).toBe(true);
    expect(conversationSampleWanted('?conversation=%20on%20')).toBe(true);
    expect(conversationSampleWanted('?conversation=sample%0A')).toBe(false);
    expect(conversationSampleWanted('?conversation=sample%00')).toBe(false);
    expect(conversationSampleWanted('?conversation=sample\u200b')).toBe(false);
    expect(conversationSampleWanted('?conversation=\uD800sample')).toBe(false);
  });
});

describe('non-finite numeric, meter, date & timer bounds hardening', () => {
  test('PanelGallery galleryColumns, dealCards, and serialOf survive NaN, Infinity, and negatives', () => {
    expect(galleryColumns(Number.NaN)).toBe(1);
    expect(galleryColumns(Number.POSITIVE_INFINITY)).toBe(1);
    expect(galleryColumns(Number.NEGATIVE_INFINITY)).toBe(1);
    expect(galleryColumns(-100)).toBe(1);
    expect(dealCards([1, 2, 3], Number.NaN)).toEqual([[1, 2, 3]]);
    expect(dealCards([1, 2, 3], Number.POSITIVE_INFINITY)).toEqual([[1, 2, 3]]);
    expect(dealCards([1, 2, 3], -3)).toEqual([[1, 2, 3]]);
    expect(dealCards([1, 2], 1000)).toHaveLength(64);
    expect(serialOf(Number.NaN)).toBe('P-01');
    expect(serialOf(-5)).toBe('P-01');
    expect(serialOf(Number.POSITIVE_INFINITY)).toBe('P-01');
  });

  test('lastLines returns empty array on zero, negative, and non-finite counts', () => {
    const lines = [
      { speaker: 'You', text: 'first', at: '12:00' },
      { speaker: 'You', text: 'second', at: '12:01' },
    ];
    expect(lastLines(lines, 0)).toEqual([]);
    expect(lastLines(lines, -1)).toEqual([]);
    expect(lastLines(lines, Number.NaN)).toEqual([]);
    expect(lastLines(lines, Number.POSITIVE_INFINITY)).toEqual([]);
    expect(lastLines(lines, 1)).toEqual([lines[1]!]);
  });

  test('SignalMeter clamps non-finite levels safely without lighting all bars on NaN or Infinity', () => {
    const nanHtml = renderToStaticMarkup(<SignalMeter level={Number.NaN} />);
    const infHtml = renderToStaticMarkup(<SignalMeter level={Number.POSITIVE_INFINITY} />);
    const fullHtml = renderToStaticMarkup(<SignalMeter level={1} />);
    expect(nanHtml.match(/class="lit"/g) ?? []).toHaveLength(0);
    expect(infHtml.match(/class="lit"/g) ?? []).toHaveLength(0);
    expect(fullHtml.match(/class="lit"/g) ?? []).toHaveLength(9);
  });

  test('formatClock, clampInputChannel, and observeNotice handle out-of-range and non-finite numbers', () => {
    expect(formatClock(Number.NaN)).toBe('');
    expect(formatClock(Number.POSITIVE_INFINITY)).toBe('');
    expect(formatClock(1e20)).toBe('');
    expect(clampInputChannel(3, Number.NaN)).toBe(1);
    expect(clampInputChannel(3, 0)).toBe(1);
    expect(clampInputChannel(3, 8)).toBe(3);
    expect(observeNotice({ type: 'observe_lagged', sessionId: 's-1', skipped: Number.NaN })).toBe(
      'Fell behind s-1: 0 events missed; caught up to now.',
    );
    expect(observeNotice({ type: 'observe_lagged', sessionId: 's-1', skipped: -4 })).toBe(
      'Fell behind s-1: 0 events missed; caught up to now.',
    );
  });

  test('ConversationLog avoids Invalid Date on out-of-range timestamps and ignores Infinity panel expiry', () => {
    const log: TurnLog = {
      ...initialTurnLog,
      turns: [{
        key: 't1',
        kind: 'turn',
        atMs: 1e20,
        observed: false,
        interrupted: false,
        readout: null,
        speaker: 'operator',
        reply: 'ok',
        replyDone: true,
        user: null,
        ask: null,
        actions: [],
        panels: [{
          renderId: 'r1',
          kind: 'table.v1',
          updates: 1,
          expiresAtMs: Number.POSITIVE_INFINITY,
          frame: {
            renderId: 'r1',
            kind: 'table.v1',
            status: 'complete',
            ttlMs: null,
            turnId: 't1',
            data: { columns: ['k'], rows: [['v']] },
          },
        }],
        error: null,
      }],
    };
    const html = renderToStaticMarkup(<ConversationLog log={log} placement="both" speakerName={() => 'Operator'} />);
    expect(html).not.toContain('Invalid Date');
  });

  test('RenderPanel ignores non-finite or non-positive ttlMs and chunks huge ttlMs without immediate dismiss', async () => {
    const dom = await installDom();
    const timeouts: Array<{ ms: number; cleared: boolean }> = [];
    const origSetTimeout = window.setTimeout;
    const origClearTimeout = window.clearTimeout;
    let nextId = 1;
    const active = new Map<number, { ms: number; cleared: boolean }>();
    Object.defineProperty(window, 'setTimeout', {
      configurable: true,
      writable: true,
      value: (_fn: TimerHandler, ms?: number) => {
        const id = nextId++;
        const entry = { ms: Number(ms ?? 0), cleared: false };
        timeouts.push(entry);
        active.set(id, entry);
        return id;
      },
    });
    Object.defineProperty(window, 'clearTimeout', {
      configurable: true,
      writable: true,
      value: (id?: number) => {
        if (id !== undefined) {
          const entry = active.get(id);
          if (entry) entry.cleared = true;
        }
      },
    });
    try {
      let dismissed = 0;
      const makeFrame = (ttlMs: number | null) => ({
        renderId: `r-${String(ttlMs)}`,
        kind: 'table.v1' as const,
        status: 'complete' as const,
        ttlMs,
        turnId: 't1',
        data: { columns: ['a'], rows: [['1']] },
      });
      const page = await dom.render(<RenderPanel frame={makeFrame(Number.POSITIVE_INFINITY)} onDismiss={() => { dismissed += 1; }} />);
      await waitFor(() => page.host.querySelector('.renderPanel') !== null, 500, 'panel mounted');
      expect(timeouts).toHaveLength(0);
      expect(dismissed).toBe(0);

      page.rerender(<RenderPanel frame={makeFrame(-50)} onDismiss={() => { dismissed += 1; }} />);
      await waitFor(() => page.host.querySelector('.renderPanel') !== null, 500, 'negative ttl mounted');
      expect(timeouts).toHaveLength(0);

      page.rerender(<RenderPanel frame={makeFrame(10_000_000_000)} onDismiss={() => { dismissed += 1; }} />);
      await waitFor(() => timeouts.length === 1, 500, 'chunked timer scheduled');
      expect(timeouts[0]!.ms).toBe(2_147_483_647);
      page.unmount();
      expect(timeouts[0]!.cleared).toBe(true);
    } finally {
      Object.defineProperty(window, 'setTimeout', { configurable: true, writable: true, value: origSetTimeout });
      Object.defineProperty(window, 'clearTimeout', { configurable: true, writable: true, value: origClearTimeout });
      await dom.uninstall();
    }
  });
});
