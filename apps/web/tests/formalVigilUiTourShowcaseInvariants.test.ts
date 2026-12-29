import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { Effect, Schema } from 'effect';
import { UiSchema } from 'effect/ui';
import { Html } from 'effect/ui/html';
import { Locator, TestHost } from 'effect/ui/testing';
import { pluginReadingsFromCounts } from '@voidfab/vulpine-voice-client/presentation';

import { conversationSampleWanted, SAMPLE_CONVERSATION, sampleTurnLog } from '../src/conversationSample';
import { useDisplayFaceReady } from '../src/fonts/useDisplayFaceReady';
import { VIGIL_FRAMES } from '../src/frame/registry';
import { VULPI_MANIFEST } from '../src/portrait/clipRigLoad';
import { REPLY, scriptedCall, scriptedError, showcaseStations, USER, type ScriptedCall } from '../src/showcase/scripted';
import { DEVICE_STAGES, fitsLine, showcaseLayout, stageLabel, type ShowcaseView } from '../src/showcase/stage';
import { panelLabel, panelLabelChars, settleReceipt, showcaseRig } from '../src/showcase/switches';
import { Badge, Button, Card, mountEffectUi } from '../src/ui';
import { useConversationFollow } from '../src/useConversationFollow';
import { useModalScope } from '../src/useModalScope';
import type { VoiceSessionPhase } from '../src/voiceChrome';
import { installDom, waitFor, type Dom } from './dom/harness';

const TRIALS = 240;
const EDGE_NUMS = [
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  -0,
  0,
  -1e-6,
  -0.5,
  -100,
  0.5,
  1.5,
  1e6,
  1e308,
] as const;
const PHASES: readonly VoiceSessionPhase[] = ['idle', 'listening', 'armed', 'thinking', 'speaking', 'error'];
const VIEWS: readonly ShowcaseView[] = ['all', 'single'];

function mulberry32(seed: number) {
  let state = seed >>> 0;
  const u32 = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  const choose = <T,>(items: readonly T[]): T => items[u32() % items.length]!;
  const num = (): number => (u32() % 3 === 0 ? choose(EDGE_NUMS) : (u32() / 0xffffffff - 0.5) * 4000);
  const str = (maxLen: number): string => {
    const alphabet = 'abcXYZ012/_-.?&<>:"\'\\ \t\r\n\u0000\u007f';
    const len = u32() % (maxLen + 1);
    let out = '';
    for (let i = 0; i < len; i += 1) out += alphabet[u32() % alphabet.length];
    return out;
  };
  return { u32, choose, num, str };
}

const FACE = { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png', eyes1: 'blink.png' };
const NOOP = () => {};
const ACTIONS = {
  chooseMic: NOOP,
  toggleStatus: NOOP,
  toggleAutoMic: NOOP,
  switchCharacter: NOOP,
  switchModel: NOOP,
  openMemory: NOOP,
  openOperations: NOOP,
  openTranscript: NOOP,
  openVoice: NOOP,
};

describe('formal invariants: apps/web showcase & conversationSample', () => {
  test('showcaseStations deduplicates/sanitizes ids and scriptedCall clamps station, progress, level and nowMs', () => {
    const rng = mulberry32(0xf710_1001);

    const dirty = showcaseStations(['', '   ', '-fox', '__beta', '-fox', 'alpha-1', '___']);
    expect(dirty.length).toBeGreaterThanOrEqual(4);
    expect(new Set(dirty.map((s) => s.id)).size).toBe(dirty.length);
    for (const s of dirty) {
      expect(s.id.trim().length).toBeGreaterThan(0);
      expect(s.speakerName.trim().length).toBeGreaterThan(0);
      expect(s.displayName.trim().length).toBeGreaterThan(0);
    }

    const baseCall: ScriptedCall = {
      phase: 'speaking',
      progress: -0.25,
      level: 0.5,
      history: [],
      stations: showcaseStations([]),
      station: -1,
      tuning: false,
      mood: 'wry',
      tick: 0,
      plugins: pluginReadingsFromCounts(),
      supportFace: () => FACE,
      operatorFace: FACE,
      controls: { micChoice: { deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false }, showStatus: true, autoMicEnabled: true, llmModel: 'claude' },
      nowMs: Number.NaN,
    };
    const negSpeak = scriptedCall(baseCall, ACTIONS);
    expect(negSpeak.session.transcript.at(-1)?.text).toBe('');
    expect(negSpeak.session.supportCharacter).toBe(baseCall.stations[3]!.id);
    const negArmed = scriptedCall({ ...baseCall, phase: 'armed', progress: -0.1 }, ACTIONS);
    expect(negArmed.session.liveCaption).toBe('');

    for (let i = 0; i < TRIALS; i += 1) {
      const phase = rng.choose(PHASES);
      const rawIds = Array.from({ length: rng.u32() % 12 }, () => rng.str(12));
      const stations = showcaseStations(rawIds);
      expect(stations.length).toBeGreaterThanOrEqual(4);
      expect(new Set(stations.map((s) => s.id)).size).toBe(stations.length);
      for (const s of stations) expect(s.speakerName.length).toBeGreaterThan(0);

      const out = scriptedCall(
        {
          ...baseCall,
          phase,
          progress: rng.num(),
          level: rng.num(),
          stations,
          station: rng.num(),
          nowMs: rng.num(),
        },
        ACTIONS,
      );
      expect(stations.some((s) => s.id === out.session.supportCharacter)).toBe(true);
      expect(Number.isFinite(out.chrome.inputLevel)).toBe(true);
      expect(Number.isFinite(out.chrome.outputLevel)).toBe(true);
      expect(USER.startsWith(out.session.liveCaption)).toBe(true);
      if (phase === 'speaking') {
        expect(REPLY.startsWith(out.session.transcript.at(-1)?.text ?? '')).toBe(true);
      }
      if (phase === 'error') expect(scriptedError(phase)).not.toBeNull();
      else expect(scriptedError(phase)).toBeNull();
    }
  });

  test('showcaseLayout & switches stay finite, bounded and stack-safe across adversarial inputs', () => {
    const rng = mulberry32(0xf710_1002);

    const emptyFitsFrame = { id: 'restored' as const, fits: [] as const };
    for (let i = 0; i < TRIALS; i += 1) {
      const view = rng.choose(VIEWS);
      const width = rng.num();
      const layout = showcaseLayout(view, width, [...VIGIL_FRAMES, emptyFitsFrame]);
      expect(layout.columns === 1 || layout.columns === 2).toBe(true);
      for (const card of layout.cards) {
        expect(card.span >= 1 && card.span <= layout.columns).toBe(true);
        for (const stage of card.stages) {
          expect(Number.isFinite(stage.scale) && stage.scale > 0).toBe(true);
          expect(Number.isFinite(stage.width) && stage.width > 0).toBe(true);
          expect(Number.isFinite(stage.height) && stage.height > 0).toBe(true);
          expect(stageLabel(stage.device)).toContain(String(DEVICE_STAGES[stage.device].width));
        }
      }
    }
    expect(fitsLine(['desk', 'phone'])).toBe('fits: desk 1280×800 · phone 390×844');

    const manyKinds = Array.from({ length: 150_000 }, (_, i) => `k${i}`);
    expect(panelLabelChars(manyKinds, ['k0'])).toBe(panelLabel('k100000', ['k0']).length);
    let receipts = settleReceipt([], Number.NaN, Number.POSITIVE_INFINITY);
    expect(receipts[0]!.eventId).toBe('e0');
    expect(receipts[0]!.settledAtMs).toBe(0);
    for (let n = 1; n <= 30; n += 1) {
      receipts = settleReceipt(receipts, n, rng.num());
      expect(receipts.length).toBeLessThanOrEqual(8);
      expect(new Set(receipts.map((r) => r.eventId)).size).toBe(receipts.length);
      expect(Number.isFinite(receipts[0]!.settledAtMs)).toBe(true);
    }

    const baseRig = { kind: 'clip' as const, manifest: VULPI_MANIFEST, baseUrl: 'https://vigil.example/clips' };
    expect(showcaseRig(null, 5000, false)).toBeNull();
    expect(showcaseRig(baseRig, Number.NaN, false)?.manifest.clips?.roamAfterMs).toBe(0);
    expect(showcaseRig(baseRig, 99_000_000, true)?.manifest.clips?.roamAfterMs).toBe(1_000);
  });

  test('conversationSampleWanted & sampleTurnLog keep all timestamps finite under edge endMs', () => {
    const rng = mulberry32(0xf710_1004);
    expect(conversationSampleWanted('?conversation=SAMPLE')).toBe(true);
    expect(conversationSampleWanted('?conversation=1')).toBe(true);
    expect(conversationSampleWanted('?conversation=on')).toBe(true);
    expect(conversationSampleWanted('?conversation=off')).toBe(false);
    expect(conversationSampleWanted('')).toBe(false);

    for (let i = 0; i < 64; i += 1) {
      const endMs = rng.num();
      const log = sampleTurnLog(endMs);
      expect(log.turns.length).toBeGreaterThan(0);
      for (const turn of log.turns) {
        expect(Number.isFinite(turn.atMs)).toBe(true);
        for (const panel of turn.panels) expect(Number.isFinite(panel.atMs)).toBe(true);
      }
    }
    expect(SAMPLE_CONVERSATION.length).toBeGreaterThan(0);
  });
});

function stubAs<T>(value: unknown): T {
  return value as T;
}

describe('formal invariants: apps/web Effect UI, follow scroll, modal scope & display face', () => {
  let dom: Dom;
  beforeEach(async () => {
    dom = await installDom('https://vigil.example/');
  });
  afterEach(async () => {
    await dom.uninstall();
  });

  test('Badge/Button reject invalid runtime variants and mountEffectUi queues pre-mount send() and cleans up on failure', async () => {
    const Msg = UiSchema.TaggedEnum({ Bump: { delta: Schema.Number } });
    const Counter = Html.component({
      name: 'Fv71Counter',
      props: Schema.Struct({ tag: Schema.String }),
      model: Schema.Struct({ total: Schema.Number }),
      message: Msg,
    }).make({
      init: () => ({ total: 0 }),
      update: ($, message) =>
        Msg.match(message, {
          Bump: ({ delta }) => $.evolve({ total: $.model.total + delta }),
        }),
      view: (h, model) =>
        Card(h).children(
          Badge(h, {
            props: { variant: '__proto__ bad-class' as 'default' },
          })
            .attr('data-testid', 'b')
            .children(`${h.props.tag}:${model.total}`),
          Button(h, {
            props: { variant: 'constructor' as 'default', size: 'giant' as 'default' },
            onPress: Msg.Bump({ delta: 1 }),
          })
            .attr('data-testid', 'btn')
            .children('Add'),
        ),
    });

    const program = Effect.gen(function* () {
      const root = yield* TestHost.mount(Counter, { tag: 'ok' });
      expect(root.get(Locator.testId('b')).attrs['data-variant']).toBe('default');
      expect(root.get(Locator.testId('btn')).attrs['data-variant']).toBe('default');
      expect(root.get(Locator.testId('btn')).attrs['data-size']).toBe('default');
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()));
    await Effect.runPromise(program);

    const container = dom.document.createElement('div');
    dom.document.body.append(container);
    const handle = mountEffectUi(Counter, { tag: 'init' }, container);
    handle.setProps({ tag: 'queued' });
    handle.send(Msg.Bump({ delta: 2 }));
    handle.send(Msg.Bump({ delta: 3 }));
    await waitFor(() => container.textContent?.includes('queued:5') === true);
    await handle.unmount();
    await handle.unmount();
    expect(handle.isMounted()).toBe(false);
    expect(container.childElementCount).toBe(0);

    const failed = mountEffectUi(Counter, { tag: 'bad' }, stubAs<Element>(null));
    await waitFor(() => failed.isMounted() === false);
    await failed.unmount();
  });

  test('useConversationFollow clears stale lastFollowTop after manual scroll-up and return to bottom', async () => {
    const savedRO = globalThis.ResizeObserver;
    const callbacks: ResizeObserverCallback[] = [];
    class StubRO implements ResizeObserver {
      constructor(cb: ResizeObserverCallback) { callbacks.push(cb); }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = StubRO;

    function Panel() {
      const follow = useConversationFollow('rev-1');
      return createElement(
        'div',
        null,
        createElement('output', { 'data-state': '' }, follow.following ? 'live' : 'paused'),
        createElement(
          'div',
          { ref: follow.scrollerRef, onScroll: follow.onScroll, 'data-scroller': '' },
          createElement('div', { ref: follow.contentRef }, 'messages'),
        ),
        createElement('button', { type: 'button', 'data-jump': '', onClick: follow.jumpToLatest }, 'Jump'),
      );
    }

    try {
      const mounted = await dom.render(createElement(Panel));
      const scroller = mounted.host.querySelector<HTMLDivElement>('[data-scroller]')!;
      let height = 600;
      let top = 0;
      Object.defineProperties(scroller, {
        scrollHeight: { configurable: true, get: () => height },
        clientHeight: { configurable: true, value: 200 },
        scrollTop: { configurable: true, get: () => top, set: (v: number) => { top = Math.max(0, Math.min(v, height - 200)); } },
      });
      const dummyObserver = new StubRO(NOOP);
      for (const cb of callbacks) cb([], dummyObserver);
      expect(top).toBe(400);

      top = 100;
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      await waitFor(() => mounted.host.querySelector('[data-state]')?.textContent === 'paused');

      height = 1000;
      top = 800;
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      await waitFor(() => mounted.host.querySelector('[data-state]')?.textContent === 'live');

      top = 400;
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      await waitFor(() => mounted.host.querySelector('[data-state]')?.textContent === 'paused');
      expect(top).toBe(400);

      mounted.unmount();
    } finally {
      globalThis.ResizeObserver = savedRO;
    }
  });

  test('useModalScope skips disabled/hidden/inert openers on close and falls back to the next usable opener', async () => {
    const outerOpener = dom.document.createElement('button');
    outerOpener.textContent = 'Outer opener';
    const innerOpener = dom.document.createElement('button');
    innerOpener.textContent = 'Inner opener';
    dom.document.body.append(outerOpener, innerOpener);

    function Dialog({ label, onClose }: { label: string; onClose: () => void }) {
      const ref = useModalScope(onClose);
      return createElement(
        'section',
        { ref, role: 'dialog', 'aria-label': label },
        createElement('button', { type: 'button', 'data-inside': label }, `Close ${label}`),
      );
    }

    outerOpener.focus();
    const outer = await dom.render(createElement(Dialog, { label: 'outer', onClose: NOOP }));
    await waitFor(() => outer.host.contains(dom.document.activeElement));

    const outerBtn = outer.host.querySelector<HTMLButtonElement>('[data-inside="outer"]')!;
    outerBtn.focus();
    const inner = await dom.render(createElement(Dialog, { label: 'inner', onClose: NOOP }));
    await waitFor(() => inner.host.contains(dom.document.activeElement));
    outerBtn.disabled = true;
    inner.unmount();
    const outerDialog = outer.host.querySelector('[role="dialog"]')!;
    expect(dom.document.activeElement === outerDialog).toBe(true);
    outer.unmount();
    expect(dom.document.activeElement === outerOpener).toBe(true);

    innerOpener.focus();
    const single = await dom.render(createElement(Dialog, { label: 'single', onClose: NOOP }));
    await waitFor(() => single.host.contains(dom.document.activeElement));
    innerOpener.hidden = true;
    single.unmount();
    expect(dom.document.activeElement === innerOpener).toBe(false);

    outerOpener.remove();
    innerOpener.remove();
  });

  test('useDisplayFaceReady survives throwing, rejecting, missing and non-array document.fonts.load', async () => {
    const setFonts = (value: unknown) => Object.defineProperty(dom.document, 'fonts', { value, configurable: true });
    function Probe() {
      const ready = useDisplayFaceReady();
      return createElement('span', { 'data-ready': String(ready) });
    }

    let calls = 0;
    setFonts({
      load: () => {
        calls += 1;
        throw new Error('sync font error');
      },
    });
    const syncThrow = await dom.render(createElement(Probe));
    await waitFor(() => calls === 1);
    await Promise.resolve();
    expect(syncThrow.host.querySelector('span')?.getAttribute('data-ready')).toBe('false');
    syncThrow.unmount();

    setFonts({
      load: async () => {
        calls += 1;
        return Promise.reject(new Error('async font error'));
      },
    });
    const asyncReject = await dom.render(createElement(Probe));
    await waitFor(() => calls === 2);
    await Promise.resolve();
    expect(asyncReject.host.querySelector('span')?.getAttribute('data-ready')).toBe('false');
    asyncReject.unmount();

    setFonts({
      load: async () => {
        calls += 1;
        return 'not-an-array';
      },
    });
    const badShape = await dom.render(createElement(Probe));
    await waitFor(() => calls === 3);
    await Promise.resolve();
    expect(badShape.host.querySelector('span')?.getAttribute('data-ready')).toBe('false');
    badShape.unmount();

    setFonts({ load: async () => [{ family: 'Michroma' }] });
    const ok = await dom.render(createElement(Probe));
    await waitFor(() => ok.host.querySelector('span')?.getAttribute('data-ready') === 'true');
    ok.unmount();
    setFonts(undefined);
  });
});
