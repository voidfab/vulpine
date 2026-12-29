import { describe, expect, test } from 'bun:test';
import { StrictMode, act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';

import { WriteConfirm, useWriteConfirm, type WriteConfirmControl } from '../src/index';

const plan = {
  id: 'advance-bake-4',
  title: 'Advance bake-4',
  words: 'Advance pipeline bake-4 to its next step.',
  confirmLabel: 'Confirm advance',
};

function control(step: WriteConfirmControl['step']): WriteConfirmControl {
  return { step, open: step.kind !== 'sending', ask: () => {}, keep: () => {}, confirm: () => {} };
}

describe('WriteConfirm', () => {
  test('draws nothing until a control asks', () => {
    expect(renderToStaticMarkup(<WriteConfirm control={control({ kind: 'idle', receipt: null })} />)).toBe('');
  });

  test('asking: the plan in words, then Confirm and Keep, in a group the explore shell reads as a confirm step', () => {
    const html = renderToStaticMarkup(<WriteConfirm control={control({ kind: 'asking', plan })} />);
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Advance bake-4"');
    expect(html).toContain('data-testid="write-confirm-advance-bake-4"');
    expect(html).toContain('Advance pipeline bake-4 to its next step. Nothing is sent until you confirm.');
    expect(html).toContain('data-testid="write-confirm-send"');
    expect(html).toContain('>Confirm advance</button>');
    expect(html).toContain('>Keep</button>');
  });

  test('sending: both buttons wait', () => {
    const html = renderToStaticMarkup(<WriteConfirm control={control({ kind: 'sending', plan })} />);
    expect(html).toContain('Sending…');
    expect(html.match(/disabled=""/g)?.length).toBe(2);
  });

  test('settled: the receipt as a status, refused in its own words; owns keeps it to its own place', () => {
    const ok = renderToStaticMarkup(
      <WriteConfirm control={control({ kind: 'idle', receipt: { ok: true, words: 'Advanced.', planId: 'advance-bake-4' } })} />,
    );
    expect(ok).toContain('role="status"');
    expect(ok).toContain('data-ok="true"');
    expect(ok).toContain('Advanced.');
    const elsewhere = renderToStaticMarkup(
      <WriteConfirm
        control={control({ kind: 'idle', receipt: { ok: false, words: 'Not done.', planId: 'advance-bake-4' } })}
        owns={(id) => id.startsWith('toggle-')}
      />,
    );
    expect(elsewhere).toBe('');
    expect(renderToStaticMarkup(<WriteConfirm control={control({ kind: 'asking', plan })} owns={() => false} />)).toBe('');
  });

  test('regression: useWriteConfirm survives React StrictMode mount -> cleanup -> remount and still fails closed after real unmount', async () => {
    const prevDoc = Reflect.get(globalThis, 'document');
    const prevWin = Reflect.get(globalThis, 'window');
    const prevAct = Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    const noop = () => {};
    class FakeIFrame {}
    type MiniElement = {
      nodeType: number;
      nodeName: string;
      tagName: string;
      namespaceURI: string;
      ownerDocument: MiniDoc;
      childNodes: unknown[];
      firstChild: null;
      addEventListener: () => void;
      removeEventListener: () => void;
      appendChild: () => void;
      removeChild: () => void;
    };
    type MiniWindow = {
      document: MiniDoc;
      HTMLIFrameElement: typeof FakeIFrame;
      addEventListener: () => void;
      removeEventListener: () => void;
    };
    type MiniDoc = {
      nodeType: number;
      defaultView?: MiniWindow;
      documentElement?: MiniElement;
      createElement?: () => MiniElement;
      addEventListener: () => void;
      removeEventListener: () => void;
    };
    const doc: MiniDoc = {
      nodeType: 9,
      addEventListener: noop,
      removeEventListener: noop,
    };
    const makeEl = (): MiniElement => ({
      nodeType: 1,
      nodeName: 'DIV',
      tagName: 'DIV',
      namespaceURI: 'http://www.w3.org/1999/xhtml',
      ownerDocument: doc,
      childNodes: [],
      firstChild: null,
      addEventListener: noop,
      removeEventListener: noop,
      appendChild: noop,
      removeChild: noop,
    });
    const container = makeEl();
    const win: MiniWindow = {
      document: doc,
      HTMLIFrameElement: FakeIFrame,
      addEventListener: noop,
      removeEventListener: noop,
    };
    doc.defaultView = win;
    doc.documentElement = container;
    doc.createElement = makeEl;
    Reflect.set(globalThis, 'document', doc);
    Reflect.set(globalThis, 'window', win);
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

    let initialControl: WriteConfirmControl | null = null;
    let latestControl: WriteConfirmControl | null = null;
    let effectMounts = 0;
    let effectCleanups = 0;

    function Harness() {
      const ctrl = useWriteConfirm();
      initialControl ??= ctrl;
      latestControl = ctrl;
      useEffect(() => {
        effectMounts += 1;
        return () => {
          effectCleanups += 1;
        };
      }, []);
      return null;
    }

    const rawContainer: unknown = container;
    const root = createRoot(rawContainer as Element);
    try {
      await act(async () => {
        root.render(
          <StrictMode>
            <Harness />
          </StrictMode>,
        );
      });
      expect(effectMounts).toBeGreaterThanOrEqual(2);
      expect(effectCleanups).toBeGreaterThanOrEqual(1);
      expect(initialControl).not.toBeNull();

      let sends = 0;
      await act(async () => {
        initialControl?.ask(plan, async () => {
          sends += 1;
          return { ok: true, words: 'Advanced.' };
        });
      });
      expect(latestControl?.step.kind).toBe('asking');

      await act(async () => {
        initialControl?.confirm(plan.id);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(sends).toBe(1);
      expect(latestControl?.step.kind).toBe('idle');
      if (latestControl?.step.kind === 'idle') {
        expect(latestControl.step.receipt).toEqual({ ok: true, words: 'Advanced.', planId: plan.id });
      }

      await act(async () => {
        initialControl?.ask(plan, async () => {
          sends += 1;
          return { ok: true, words: 'Never sent.' };
        });
      });
      expect(latestControl?.step.kind).toBe('asking');
      await act(async () => {
        initialControl?.keep(plan.id);
      });
      expect(latestControl?.step.kind).toBe('idle');
      expect(sends).toBe(1);

      await act(async () => {
        root.unmount();
      });
      initialControl?.ask(plan, async () => {
        sends += 1;
        return { ok: true, words: 'Should not run after unmount.' };
      });
      initialControl?.confirm(plan.id);
      initialControl?.keep(plan.id);
      await Promise.resolve();
      expect(sends).toBe(1);
    } finally {
      Reflect.set(globalThis, 'document', prevDoc);
      Reflect.set(globalThis, 'window', prevWin);
      Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', prevAct);
    }
  });
});
