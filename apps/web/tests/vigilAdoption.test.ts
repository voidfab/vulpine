import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ANNOUNCE_CUE_FEATURE, LAUGHTER_FEATURE, type UpdateNeeded } from '@voidfab/vulpine-voice-client';
import { initialToolActivity } from '@voidfab/vulpine-voice-client/presentation';
import { STT_WAKING_WORDS, initialWireNotices, reduceWireNotices } from '@voidfab/vulpine-voice-ui-state';

import { VigilSttFaultBanner } from '../src/VigilKitChrome';
import { noticeLine } from '../src/frame/parts';
import { vigilChromeNotices, vigilMicGate, vigilVoiceChrome } from '../src/voiceChrome';
import { UPDATE_NEEDED_TITLE, VigilUpdateNeededNotice, updateNeededWords } from '../src/VigilUpdateNeededNotice';
import { classifyCueEvent, cueDiagnosticData, cueNoticeDecayMs, reduceCueNotice } from '../src/session/cueNotices';
import { vigilWireReading } from '../src/session/gatewaySignals';
import { waitFor } from './dom/harness';
import { mountLiveVigilSession } from './dom/sessionHarness';

const makeUpdate = (over: Partial<UpdateNeeded> = {}): UpdateNeeded => ({
  side: 'client',
  product: 'vigil',
  version: '0.1.0',
  floor: '0.2.0',
  update_via: 'other',
  ...over,
});

describe('Vigil adoption follow-ups', () => {
  test('updateNeededWords and VigilUpdateNeededNotice render update instructions for update_needed frames', () => {
    expect(updateNeededWords(makeUpdate())).toEqual({
      lead: 'This Vigil runs 0.1.0; the gateway needs 0.2.0 or newer.',
      guidance: 'Reload or update Vigil to 0.2.0 or newer, then try again.',
    });
    expect(updateNeededWords(makeUpdate({ side: 'gateway', product: 'gateway', update_via: 'gateway_app' }))).toEqual({
      lead: 'Your Vulpine Gateway runs 0.1.0; this Vigil needs 0.2.0 or newer.',
      guidance: 'Update Vulpine Gateway on the gateway host, then try again.',
    });
    expect(updateNeededWords(makeUpdate({ product: 'glyph', update_via: 'sparkle' })).guidance).toBe(
      'Use Check for Updates to install the newer build, then try again.',
    );
    expect(updateNeededWords(makeUpdate({ product: 'phone', update_via: 'testflight' })).guidance).toBe(
      'Update phone from TestFlight, then try again.',
    );

    const html = renderToStaticMarkup(
      createElement(VigilUpdateNeededNotice, { update: makeUpdate(), onRetry: () => {} }),
    );
    expect(html).toContain(`role="status"`);
    expect(html).toContain('data-chrome="update-needed"');
    expect(html).toContain(UPDATE_NEEDED_TITLE);
    expect(html).toContain('This Vigil runs 0.1.0; the gateway needs 0.2.0 or newer.');
    expect(html).toContain('Reload or update Vigil to 0.2.0 or newer, then try again.');
    expect(html).toContain('Try again');
    expect(renderToStaticMarkup(createElement(VigilUpdateNeededNotice, { update: null, onRetry: () => {} }))).toBe('');
  });

  test('cueNotices classifies announce_cue and laughter events and ignores unrelated events', async () => {
    const announce = classifyCueEvent({
      type: ANNOUNCE_CUE_FEATURE,
      id: 'ann-42',
      source: 'herdr_lifecycle',
      critical: true,
      here: false,
    });
    expect(announce).toEqual({
      feature: ANNOUNCE_CUE_FEATURE,
      kind: 'announce_cue',
      cue: {
        type: 'announce_cue',
        id: 'ann-42',
        source: 'herdr_lifecycle',
        critical: true,
        here: false,
      },
    });
    expect(cueDiagnosticData(announce!)).toEqual({
      feature: 'announce_cue',
      id: 'ann-42',
      source: 'herdr_lifecycle',
      critical: true,
      here: false,
    });

    const laugh = classifyCueEvent({
      type: LAUGHTER_FEATURE,
      after_reply: true,
      since_reply_ms: 850,
    });
    expect(laugh).toEqual({
      feature: LAUGHTER_FEATURE,
      kind: 'laughter',
      cue: {
        type: 'laughter',
        after_reply: true,
        since_reply_ms: 850,
      },
    });
    expect(cueDiagnosticData(laugh!)).toEqual({
      feature: 'laughter',
      afterReply: true,
      sinceReplyMs: 850,
    });

    expect(classifyCueEvent({ type: 'phase', phase: 'listening' })).toBeNull();
    expect(classifyCueEvent({ type: 'mood', mood: { mood: 'warm' } })).toBeNull();
    expect(classifyCueEvent({ id: 'ann-1', source: 'alarm', critical: true, here: true })).toBeNull();
    expect(classifyCueEvent({ type: 'announce_cue', id: 'bad id', source: 'alarm', critical: true, here: true })).toBeNull();
    expect(classifyCueEvent({ type: 'laughter', after_reply: true, since_reply_ms: -1 })).toBeNull();
    expect(classifyCueEvent(null)).toBeNull();

    const s1 = reduceCueNotice(null, {
      type: 'announce_cue',
      id: 'ann-42',
      source: 'herdr_lifecycle',
      critical: true,
      here: false,
    });
    expect(s1).toEqual(announce);
    expect(reduceCueNotice(s1, { type: 'phase', phase: 'speaking' })).toBe(s1);
    const s2 = reduceCueNotice(s1, { type: 'laughter', after_reply: false, since_reply_ms: 400 });
    expect(s2?.kind).toBe('laughter');
    expect(reduceCueNotice(s2, { type: 'disconnected' })).toBeNull();
    expect(reduceCueNotice(s2, { type: 'ready', character: 'vulpi' })).toBeNull();

    const decayMs = cueNoticeDecayMs(announce!);
    const realSetTimeout = globalThis.setTimeout.bind(globalThis);
    const realClearTimeout = globalThis.clearTimeout.bind(globalThis);
    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    const scheduled: Array<{ delay: number; fn: () => void; cleared: boolean }> = [];
    Reflect.set(globalThis, 'setTimeout', (fn: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (typeof fn === 'function' && delay === decayMs) {
        const entry = { delay, fn: () => fn(...args), cleared: false };
        scheduled.push(entry);
        return 800_000 + scheduled.length;
      }
      return realSetTimeout(fn, delay, ...args);
    });
    Reflect.set(globalThis, 'clearTimeout', (id?: number) => {
      if (typeof id === 'number' && id > 800_000) {
        const entry = scheduled[id - 800_001];
        if (entry) entry.cleared = true;
        return;
      }
      realClearTimeout(id);
    });

    const live = await mountLiveVigilSession();
    try {
      live.gateway.latest()!.receive(announce!.cue);
      await waitFor(() => live.session().cueNotice?.kind === 'announce_cue', 1500, 'live cueNotice reduced');
      expect(live.session().cueNotice).toEqual(announce);
      expect(live.session().diagnostics.find((d) => d.event === 'announce_cue')).toMatchObject({
        source: 'gateway',
        event: 'announce_cue',
        data: { id: 'ann-42', source: 'herdr_lifecycle', critical: true, here: false },
      });
      const decayTimer = scheduled.find((entry) => entry.delay === decayMs && !entry.cleared);
      expect(decayTimer).toBeDefined();
      decayTimer!.fn();
      await waitFor(() => live.session().cueNotice === null, 1500, 'live cueNotice decayed');
    } finally {
      await live.cleanup();
      Reflect.set(globalThis, 'setTimeout', origSetTimeout);
      Reflect.set(globalThis, 'clearTimeout', origClearTimeout);
    }
  });

  test('VigilSttFaultBanner waking copy is pinned explicitly so shared copy cannot silently drift', () => {
    expect(STT_WAKING_WORDS).toBe('Fox is waking up');

    const loadingState = reduceWireNotices(
      initialWireNotices,
      { type: 'stt_loading', sttLoading: { session_id: 's-1' } },
      100,
    );
    const loadingWire = vigilWireReading(loadingState, initialToolActivity, 100);
    expect(loadingWire.waking).toBe('Fox is waking up');
    expect(loadingWire.sttBanner).toBeNull();
    expect(renderToStaticMarkup(createElement(VigilSttFaultBanner, { wire: loadingWire }))).toBe('');

    const readyState = reduceWireNotices(
      loadingState,
      { type: 'stt_ready', sttReady: { session_id: 's-1' } },
      200,
    );
    expect(vigilWireReading(readyState, initialToolActivity, 200).waking).toBeNull();

    const recoverableState = reduceWireNotices(
      loadingState,
      { type: 'stt_error', sttError: { reason: 'transport_closed', recoverable: true, session_id: 's-1' } },
      300,
    );
    const recoverableWire = vigilWireReading(recoverableState, initialToolActivity, 300);
    expect(recoverableWire.waking).toBeNull();
    const recoverableHtml = renderToStaticMarkup(createElement(VigilSttFaultBanner, { wire: recoverableWire }));
    expect(recoverableHtml).toContain('data-chrome="stt-fault"');
    expect(recoverableHtml).toContain('data-recoverable="true"');
    expect(recoverableHtml).toContain(
      'Speech recognition lost (the recogniser closed). Typed turns still work; the mic is off until it returns.',
    );

    const terminalState = reduceWireNotices(
      initialWireNotices,
      { type: 'stt_error', sttError: { reason: 'transport_closed', recoverable: false } },
      400,
    );
    const terminalHtml = renderToStaticMarkup(
      createElement(VigilSttFaultBanner, { wire: vigilWireReading(terminalState, initialToolActivity, 400) }),
    );
    expect(terminalHtml).toContain('data-recoverable="false"');
    expect(terminalHtml).toContain(
      'Speech recognition lost (the recogniser closed). This session ends; Vigil reconnects for a new one.',
    );

    const conflictWire = { ...loadingWire, sttBanner: recoverableWire.sttBanner, micReason: recoverableWire.micReason };
    expect(noticeLine({ error: null, wire: conflictWire })).toBe('');
    expect(vigilChromeNotices({ chrome: vigilVoiceChrome({ session: 'error', error: { message: 'Link lost' } }) }, loadingWire)).toMatchObject({
      bannerSlot: 'error',
      waking: null,
      micCtaEnabled: false,
    });

    const fatalGate = vigilMicGate(
      { connected: true, micFault: '', error: null, wire: vigilWireReading(terminalState, initialToolActivity, 400) },
      vigilVoiceChrome({ session: 'idle' }),
    );
    expect(fatalGate.notices.micCtaEnabled).toBe(false);
    expect(fatalGate.blocked).toContain('Speech recognition lost');
    expect(fatalGate.retry).toBe(false);
  });
});
