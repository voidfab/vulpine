import React, { useEffect, useState } from 'react';
import { afterEach, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ANNOUNCE_CUE_FEATURE, LAUGHTER_FEATURE } from '@voidfab/vulpine-voice-client';

import { VigilCueIndicator, cueNoticeLabel } from '../src/VigilCueIndicator';
import { cueNoticeDecayMs, reduceCueNotice, type CueNotice } from '../src/session/cueNotices';
import { installDom, waitFor, type Dom } from './dom/harness';
import { installFakeVigilGateway, loadVigilMainForTest, mountLiveVigilSession } from './dom/sessionHarness';

const announceNotice: CueNotice = {
  feature: ANNOUNCE_CUE_FEATURE,
  kind: 'announce_cue',
  cue: { type: 'announce_cue', id: 'ann-7', source: 'herdr_lifecycle', critical: false, here: true },
};

const criticalRoomNotice: CueNotice = {
  feature: ANNOUNCE_CUE_FEATURE,
  kind: 'announce_cue',
  cue: { type: 'announce_cue', id: 'ann-9', source: 'alarm', critical: true, here: false },
};

const laughterNotice: CueNotice = {
  feature: LAUGHTER_FEATURE,
  kind: 'laughter',
  cue: { type: 'laughter', after_reply: true, since_reply_ms: 420 },
};

let dom: Dom | undefined;

afterEach(async () => {
  if (dom) {
    await dom.uninstall();
    dom = undefined;
  }
});

describe('VigilCueIndicator renders and decays cue notices', () => {
  test('renders closed words for announce_cue and laughter and nothing when null', () => {
    expect(renderToStaticMarkup(<VigilCueIndicator notice={null} />)).toBe('');
    expect(renderToStaticMarkup(<VigilCueIndicator notice={undefined} />)).toBe('');

    const annHtml = renderToStaticMarkup(<VigilCueIndicator notice={announceNotice} />);
    expect(annHtml).toContain('data-chrome="cue-notice"');
    expect(annHtml).toContain('data-cue-kind="announce_cue"');
    expect(annHtml).toContain('data-cue-source="herdr_lifecycle"');
    expect(annHtml).toContain('data-cue-critical="false"');
    expect(annHtml).toContain(cueNoticeLabel(announceNotice));

    const critHtml = renderToStaticMarkup(<VigilCueIndicator notice={criticalRoomNotice} />);
    expect(critHtml).toContain('data-cue-critical="true"');
    expect(critHtml).toContain('data-cue-here="false"');
    expect(critHtml).toContain(cueNoticeLabel(criticalRoomNotice));

    const laughHtml = renderToStaticMarkup(<VigilCueIndicator notice={laughterNotice} />);
    expect(laughHtml).toContain('data-chrome="cue-notice"');
    expect(laughHtml).toContain('data-cue-kind="laughter"');
    expect(laughHtml).toContain('data-cue-after-reply="true"');
    expect(laughHtml).toContain(cueNoticeLabel(laughterNotice));

    expect(cueNoticeDecayMs(announceNotice)).toBeGreaterThan(0);
    expect(cueNoticeDecayMs(laughterNotice)).toBeGreaterThan(0);
  });

  test('draws when a cue arrives and clears after its decay window', async () => {
    dom = await installDom('http://127.0.0.1:5999/');

    let pushEvent: ((event: unknown) => void) | null = null;
    function Harness() {
      const [notice, setNotice] = useState<CueNotice | null>(null);
      pushEvent = (event: unknown) => setNotice((current) => reduceCueNotice(current, event));
      useEffect(() => {
        if (!notice) return;
        const timer = window.setTimeout(() => setNotice(null), 25);
        return () => window.clearTimeout(timer);
      }, [notice]);
      return <VigilCueIndicator notice={notice} />;
    }

    const mounted = await dom.render(<Harness />);
    expect(mounted.host.querySelector('[data-chrome="cue-notice"]')).toBeNull();

    pushEvent!(announceNotice.cue);
    await waitFor(() => mounted.host.querySelector('[data-cue-kind="announce_cue"]') !== null, 500, 'announce cue draw');
    expect(mounted.host.querySelector('[data-chrome="cue-notice"]')?.textContent).toBe(cueNoticeLabel(announceNotice));

    await waitFor(() => mounted.host.querySelector('[data-chrome="cue-notice"]') === null, 500, 'announce cue decay');

    pushEvent!(laughterNotice.cue);
    await waitFor(() => mounted.host.querySelector('[data-cue-kind="laughter"]') !== null, 500, 'laughter cue draw');
    expect(mounted.host.querySelector('[data-chrome="cue-notice"]')?.textContent).toBe(cueNoticeLabel(laughterNotice));

    await waitFor(() => mounted.host.querySelector('[data-chrome="cue-notice"]') === null, 500, 'laughter cue decay');
    mounted.unmount();
  });

  test('App mounts VigilCueIndicator and useVigilSession decays cueNotice using Client Core diagnostics', async () => {
    dom = await installDom('http://127.0.0.1:5999/?frame=restored');
    const gateway = installFakeVigilGateway();
    const realSetTimeout = globalThis.setTimeout.bind(globalThis);
    const realClearTimeout = globalThis.clearTimeout.bind(globalThis);
    const scheduledDecay: Array<{ delay: number; fn: () => void; cleared: boolean }> = [];
    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    Reflect.set(globalThis, 'setTimeout', (fn: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (typeof fn === 'function' && (delay === cueNoticeDecayMs(announceNotice) || delay === cueNoticeDecayMs(laughterNotice))) {
        const entry = { delay, fn: () => fn(...args), cleared: false };
        scheduledDecay.push(entry);
        return 900_000 + scheduledDecay.length;
      }
      return realSetTimeout(fn, delay, ...args);
    });
    Reflect.set(globalThis, 'clearTimeout', (id?: number) => {
      if (typeof id === 'number' && id > 900_000) {
        const idx = id - 900_001;
        if (scheduledDecay[idx]) scheduledDecay[idx]!.cleared = true;
        return;
      }
      realClearTimeout(id);
    });

    try {
      const { App } = await loadVigilMainForTest();
      const mounted = await dom.render(<App />);
      await waitFor(() => gateway.latest() !== null, 1500, 'cue indicator socket');
      const socket = gateway.latest()!;
      socket.openAndHandshake();
      await waitFor(() => gateway.sentOf('start_session').length >= 1, 1500, 'cue session handshake');
      expect(mounted.host.querySelector('[data-chrome="cue-notice"]')).toBeNull();

      socket.receive(announceNotice.cue);
      await waitFor(
        () =>
          mounted.host.querySelector('[data-chrome="cue-notice"][data-cue-kind="announce_cue"]') !== null &&
          scheduledDecay.some((t) => t.delay === cueNoticeDecayMs(announceNotice) && !t.cleared),
        1500,
        'App announce_cue draw',
      );
      expect(mounted.host.querySelector('[data-chrome="cue-notice"]')?.textContent).toBe(cueNoticeLabel(announceNotice));
      const annDecay = scheduledDecay.find((t) => t.delay === cueNoticeDecayMs(announceNotice) && !t.cleared);
      expect(annDecay).toBeDefined();
      annDecay!.fn();
      await waitFor(() => mounted.host.querySelector('[data-chrome="cue-notice"]') === null, 1500, 'App announce_cue decay');

      socket.receive(laughterNotice.cue);
      await waitFor(
        () =>
          mounted.host.querySelector('[data-chrome="cue-notice"][data-cue-kind="laughter"]') !== null &&
          scheduledDecay.some((t) => t.delay === cueNoticeDecayMs(laughterNotice) && !t.cleared),
        1500,
        'App laughter draw',
      );
      expect(mounted.host.querySelector('[data-chrome="cue-notice"]')?.textContent).toBe(cueNoticeLabel(laughterNotice));
      const laughDecay = scheduledDecay.find((t) => t.delay === cueNoticeDecayMs(laughterNotice) && !t.cleared);
      expect(laughDecay).toBeDefined();
      laughDecay!.fn();
      await waitFor(() => mounted.host.querySelector('[data-chrome="cue-notice"]') === null, 1500, 'App laughter decay');
      mounted.unmount();
    } finally {
      Reflect.set(globalThis, 'setTimeout', origSetTimeout);
      Reflect.set(globalThis, 'clearTimeout', origClearTimeout);
      gateway.restore();
      await dom.uninstall();
      dom = undefined;
    }

    const live = await mountLiveVigilSession();
    try {
      live.gateway.latest()!.receive(announceNotice.cue);
      await waitFor(() => live.session().cueNotice?.kind === 'announce_cue', 1500, 'session announce_cue');
      const announceDiags = live.session().diagnostics.filter((d) => d.event === 'announce_cue');
      expect(announceDiags).toHaveLength(1);
      expect(announceDiags[0]?.source).toBe('gateway');
      expect(live.session().diagnostics.some((d) => d.event === 'cue_notice')).toBe(false);
    } finally {
      await live.cleanup();
    }
  });
});
