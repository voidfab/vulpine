import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  BoundedEventList,
  CaptionStrip,
  ConfirmationFrame,
  MAX_BOUNDED_EVENTS,
  PhaseLed,
  ReadinessPills,
  boundEvents,
  captionText,
  createConfirmation,
  createConfirmationGate,
  phaseLed,
} from '../src/index';

describe('captionText', () => {
  test('drops partials and blank finals', () => {
    expect(captionText('partial', 'hello')).toBeNull();
    expect(captionText('final', '  ')).toBeNull();
    expect(captionText('final', ' hello ')).toBe('hello');
  });
});

describe('CaptionStrip', () => {
  test('renders nothing for partials', () => {
    expect(renderToStaticMarkup(<CaptionStrip kind="partial" text="hello" />)).toBe('');
  });

  test('renders finals with optional speaker', () => {
    const html = renderToStaticMarkup(
      <CaptionStrip kind="final" speaker="Vulpine" text=" armed " />,
    );
    expect(html).toContain('Vulpine');
    expect(html).toContain('armed');
    expect(html).toContain('data-kind="final"');
  });
});

describe('phaseLed', () => {
  test('keeps blinking animated unless reduced motion', () => {
    expect(phaseLed('blinking', false)).toEqual({ mode: 'blinking', animated: true });
    expect(phaseLed('watch', false)).toEqual({ mode: 'watch', animated: true });
    expect(phaseLed('blinking', true)).toEqual({ mode: 'on', animated: false });
    expect(phaseLed('off', true)).toEqual({ mode: 'off', animated: false });
  });
});

describe('PhaseLed', () => {
  test('exposes static data attributes under reduced motion', () => {
    const html = renderToStaticMarkup(<PhaseLed mode="watch" reducedMotionActive />);
    expect(html).toContain('data-mode="on"');
    expect(html).toContain('data-animated="false"');
  });
});

describe('boundEvents', () => {
  test('keeps the newest cap entries', () => {
    const events = Array.from({ length: 90 }, (_, index) => ({ id: String(index), text: `e${index}` }));
    const bounded = boundEvents(events);
    expect(bounded).toHaveLength(MAX_BOUNDED_EVENTS);
    expect(bounded[0]?.id).toBe('10');
    expect(bounded.at(-1)?.id).toBe('89');
  });
});

describe('BoundedEventList', () => {
  test('renders only the capped tail', () => {
    const events = Array.from({ length: 5 }, (_, index) => ({ id: String(index), text: `e${index}` }));
    const html = renderToStaticMarkup(<BoundedEventList events={events} cap={3} />);
    expect(html).toContain('data-cap="3"');
    expect(html).not.toContain('data-event-id="0"');
    expect(html).not.toContain('data-event-id="1"');
    expect(html).toContain('data-event-id="2"');
    expect(html).toContain('e4');
  });
});

describe('ReadinessPills', () => {
  test('renders worker pills without optimistic listening', () => {
    const html = renderToStaticMarkup(
      <ReadinessPills
        pills={[
          { id: 'tts', level: 'up' },
          { id: 'mic', level: 'warn' },
        ]}
      />,
    );
    expect(html).toContain('data-worker="tts"');
    expect(html).toContain('data-level="up"');
    expect(html).toContain('data-worker="mic"');
    expect(html).toContain('data-level="warn"');
    expect(html).not.toContain('Listening');
  });
});

describe('createConfirmation', () => {
  test('visual close is not settlement; expired blocks decide', () => {
    const live = createConfirmation('c1');
    live.visualClose();
    expect(live.settled).toBeNull();
    expect(live.decide('confirm')).toBe('confirm');
    expect(live.decide('cancel')).toBe('confirm');

    const expired = createConfirmation('c2', true);
    expect(expired.decide('confirm')).toBe('expired');
    expect(expired.settled).toBeNull();
  });
});

describe('createConfirmationGate', () => {
  test('second open returns the live handle until decide; visual close does not free the slot', () => {
    const gate = createConfirmationGate();
    const first = gate.open('nonce-1');
    first.visualClose();
    const second = gate.open('nonce-2');
    expect(second).toBe(first);
    expect(second.id).toBe('nonce-1');
    expect(first.decide('cancel')).toBe('cancel');
    const third = gate.open('nonce-3');
    expect(third).not.toBe(first);
    expect(third.id).toBe('nonce-3');
  });

  test('expired live handle does not block the next open', () => {
    const gate = createConfirmationGate();
    const expired = gate.open('old', true);
    expect(expired.expired).toBe(true);
    const next = gate.open('fresh');
    expect(next.id).toBe('fresh');
    expect(next.expired).toBe(false);
  });
});

describe('ConfirmationFrame', () => {
  test('close is a visual action, not confirm or cancel', () => {
    const html = renderToStaticMarkup(
      <ConfirmationFrame id="nonce-1" onDecision={() => {}} onVisualClose={() => {}} />,
    );
    expect(html).toContain('data-action="close"');
    expect(html).toContain('data-action="confirm"');
    expect(html).toContain('data-action="cancel"');
    expect(html).toContain('data-expired="false"');
  });

  test('expired disables decide buttons', () => {
    const html = renderToStaticMarkup(
      <ConfirmationFrame id="nonce-2" expired onDecision={() => {}} />,
    );
    expect(html).toContain('data-expired="true"');
    expect(html).toContain('disabled');
  });

  test('host knobs hide close and relabel decide without settling', () => {
    const html = renderToStaticMarkup(
      <ConfirmationFrame
        id="nonce-3"
        title="Focus Herdr pane?"
        confirmLabel="Focus pane"
        showClose={false}
        role="alertdialog"
        onDecision={() => {}}
      />,
    );
    expect(html).toContain('data-chrome="confirmation"');
    expect(html).toContain('role="alertdialog"');
    expect(html).toContain('Focus pane');
    expect(html).not.toContain('data-action="close"');
    expect(html).not.toContain('Close');
  });
});
