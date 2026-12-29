import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';

import { ChipTapKey, chipTapWords } from '../src/effects/ChipTapKey';
import { noticeAfterTap, noticeFromChip, reduceVigilNotice, type VigilNotice } from '../src/session/gatewaySignals';
import { installDom, waitFor } from './dom/harness';
import { installFakeVigilGateway, loadVigilMainForTest, makeChipEvent } from './dom/sessionHarness';


const noop = () => {};
const offerChip = { id: 6, kind: 'radio', text_key: 'missed_address_offer', tone: 'ok', seq: 3, action: 'run_as_turn' };

describe("Vigil's tappable chip", () => {
  test('the offer chip is a notice that carries its action; a plain or unknown one does not', () => {
    const notice = noticeFromChip(offerChip);
    expect(notice).toEqual({ id: 6, kind: 'radio', tone: 'ok', text: 'Got it. Run what you said?', action: 'run_as_turn' });
    expect(noticeFromChip({ ...offerChip, text_key: 'missed_address', action: null })).toEqual({ id: 6, kind: 'radio', tone: 'ok', text: 'Got it. That was for me.' });
    expect(noticeFromChip({ ...offerChip, action: 'say_it' })?.action).toBeUndefined();
    expect(noticeFromChip({ ...offerChip, text_key: 'missed_address_expired', tone: 'lost', action: undefined })?.text).toBe('Too late. Say it again.');
    expect(reduceVigilNotice(null, { type: 'state', state: { chips: [offerChip] } })?.action).toBe('run_as_turn');
  });

  test('the key draws only while the notice offers a tap, and the tap leaves the sentence without it', () => {
    const notice = /* SAFETY: test fixture narrows runtime value to asserted type */ noticeFromChip(offerChip) as VigilNotice;
    expect(chipTapWords(notice)).toBe('Run it');
    const html = renderToStaticMarkup(<ChipTapKey notice={notice} onTap={noop} />);
    expect(html).toContain('<button');
    expect(html).toContain('class="chipTapKey"');
    expect(html).toContain('data-chip-tap="run_as_turn"');
    expect(html).toContain('Run it');
    expect(html).not.toContain('porch');
    const after = noticeAfterTap(notice, 6);
    expect(after).toEqual({ id: 6, kind: 'radio', tone: 'ok', text: 'Got it. Run what you said?' });
    expect(renderToStaticMarkup(<ChipTapKey notice={after} onTap={noop} />)).toBe('');
    expect(renderToStaticMarkup(<ChipTapKey notice={null} onTap={noop} />)).toBe('');
    expect(noticeAfterTap(notice, 7)).toBe(notice);
  });

  test('live App declares chip_tap, mounts ChipTapKey over the frame, and taps through the Core; 44 px at 390', async () => {
    const dom = await installDom('http://127.0.0.1:5173/?frame=restored');
    const gateway = installFakeVigilGateway();
    try {
      const { App } = await loadVigilMainForTest();
      const mounted = await dom.render(<App />);
      await waitFor(() => gateway.latest() !== null, 1500, 'chipTap App socket');
      const socket = gateway.latest()!;
      socket.openAndHandshake({ features: ['presence', 'chips', 'chip_tap', 'get_state'] });
      await waitFor(() => gateway.sentOf('start_session').length >= 1, 1500, 'chipTap session bound');

      const hello = gateway.sentOf('hello')[0]!;
      const caps = Reflect.get(hello, 'capabilities');
      const features = typeof caps === 'object' && caps !== null ? Reflect.get(caps, 'features') : undefined;
      expect(Array.isArray(features) && features.includes('chip_tap')).toBe(true);

      socket.receive(makeChipEvent({ id: 6, kind: 'radio', text_key: 'missed_address_offer', tone: 'ok', seq: 3, action: 'run_as_turn' }));
      await waitFor(
        () => mounted.host.querySelector<HTMLButtonElement>('button.chipTapKey[data-chip-tap="run_as_turn"]') !== null,
        1500,
        'ChipTapKey button rendered in App',
      );
      expect(mounted.host.textContent).toMatch(/got it\. run what you said\?/i);

      const button = mounted.host.querySelector<HTMLButtonElement>('button.chipTapKey[data-chip-tap="run_as_turn"]')!;
      expect(button.textContent).toContain('Run it');
      button.click();
      await waitFor(() => gateway.sentOf('chip_tap').length === 1, 1500, 'chip_tap control sent');
      expect(gateway.sentOf('chip_tap')).toEqual([{ type: 'chip_tap', id: 6, action: 'run_as_turn' }]);
      await waitFor(
        () => mounted.host.querySelector('button.chipTapKey') === null,
        1500,
        'ChipTapKey removed after tap',
      );
      expect(mounted.host.textContent).toMatch(/got it\. run what you said\?/i);
      mounted.unmount();
    } finally {
      gateway.restore();
      await dom.uninstall();
    }

    const css = await readFile(path.join(import.meta.dir, '..', 'src', 'frames.css'), 'utf8');
    const rule = css.slice(css.indexOf('.chipTapKey{'));
    expect(rule).toContain('min-height:44px');
    expect(rule).toContain('min-width:44px');
    expect(rule).toContain('max-width:calc(100vw - 2rem)');
  });
});
