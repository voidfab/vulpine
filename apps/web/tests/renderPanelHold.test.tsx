import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { RenderFrame } from '@voidfab/vulpine-voice-client/presentation';
import { PANEL_HOLD_GRACE_MS } from '@voidfab/vulpine-voice-ui-state';
import { RenderPanel } from '../src/render/RenderPanel';
import { installDom, waitFor, type Dom } from './dom/harness';

const frame = (ttlMs: number): RenderFrame => ({
  renderId: 'render-1', kind: 'bar.v1', status: 'complete', ttlMs, turnId: null,
  data: { title: 'Load, last hour', unit: 'load', series: [{ label: 'host one', values: [2.4] }] },
});

type Timer = (fn: () => void, ms?: number) => number;

describe('happy-dom: the render panel held while a hand is on it', () => {
  let dom: Dom;
  beforeAll(async () => { dom = await installDom(); });
  afterAll(async () => { await dom.uninstall(); });

  test('untouched, it leaves at its ttl', async () => {
    let dismissed = 0;
    const mounted = await dom.render(<RenderPanel frame={frame(120)} onDismiss={() => { dismissed += 1; }} />);
    await waitFor(() => dismissed === 1, 2000, 'the ttl dismissal');
    mounted.unmount();
  });

  test('with the pointer on it no timer runs; let go, it waits at least the grace', async () => {
    const asked: number[] = [];
    const real = /* SAFETY: test harness narrows host global for isolated check */ Reflect.get(dom.window, 'setTimeout') as Timer;
    Reflect.set(dom.window, 'setTimeout', ((fn, ms) => { asked.push(ms ?? 0); return real.call(dom.window, fn, ms); }) satisfies Timer);
    try {
      let dismissed = 0;
      const mounted = await dom.render(<RenderPanel frame={frame(1_000)} onDismiss={() => { dismissed += 1; }} />);
      const panel = /* SAFETY: test double models host platform interface */ mounted.host.querySelector('aside.renderPanel') as HTMLElement;
      await waitFor(() => asked.some((ms) => ms > 0 && ms <= 1_000), 2000, 'the ttl timer');
      expect(panel.getAttribute('data-held')).toBe('false');
      const Pointer = /* SAFETY: test harness narrows host global for isolated check */ Reflect.get(dom.window, 'PointerEvent') as typeof MouseEvent;
      panel.dispatchEvent(new Pointer('pointerover', { bubbles: true, relatedTarget: null }));
      await waitFor(() => panel.getAttribute('data-held') === 'true', 2000, 'held on pointerover');
      const whileHeld = asked.length;
      panel.dispatchEvent(new Pointer('pointerout', { bubbles: true, relatedTarget: null }));
      await waitFor(() => panel.getAttribute('data-held') === 'false', 2000, 'let go on pointerout');
      await waitFor(() => asked.length > whileHeld, 2000, 'a timer after the release');
      expect(asked.slice(whileHeld).every((ms) => ms > PANEL_HOLD_GRACE_MS - 1_000)).toBe(true);
      expect(dismissed).toBe(0);
      mounted.unmount();
    } finally {
      Reflect.set(dom.window, 'setTimeout', real);
    }
  });
});
