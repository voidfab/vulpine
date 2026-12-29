import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { Effect, Schema } from 'effect';
import { UiSchema } from 'effect/ui';
import { Html } from 'effect/ui/html';
import { Locator, TestHost } from 'effect/ui/testing';
import { Badge, Button, Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle, EffectUiMount, mountEffectUi } from '../src/ui';
import { DiagnosticsSummaryCard } from '../src/operations/DiagnosticsSummaryCard';
import { installDom, waitFor, type Dom } from './dom/harness';

const ProbeEvents = UiSchema.TaggedEnum({
  Pressed: { count: Schema.Number },
});

const ProbeMessage = UiSchema.TaggedEnum({
  Increment: {},
  ToggleDisabled: {},
});

const ProbeWidget = Html.component({
  name: 'ProbeWidget',
  props: Schema.Struct({ label: Schema.String }),
  model: Schema.Struct({ count: Schema.Number, disabled: Schema.Boolean }),
  message: ProbeMessage,
  events: ProbeEvents,
}).make({
  init: () => ({ count: 0, disabled: false }),
  update: ($, message) =>
    ProbeMessage.match(message, {
      Increment: () => {
        const next = $.model.count + 1;
        return $.evolve({ count: next }).emit(ProbeEvents.Pressed({ count: next }));
      },
      ToggleDisabled: () => $.evolve({ disabled: !$.model.disabled }),
    }),
  view: (h, model) =>
    Card(h).children(
      CardHeader(h).children(
        CardTitle(h).children(h.props.label),
        CardDescription(h).children('Effect UI probe card'),
      ),
      CardContent(h).children(
        Badge(h, { props: { variant: model.disabled ? 'destructive' : 'secondary' } })
          .attr('data-testid', 'probe-badge')
          .children(model.disabled ? 'Locked' : `Count: ${model.count}`),
      ),
      CardFooter(h).children(
        Button(h, {
          props: {
            variant: 'default',
            disabled: model.disabled,
            focusableWhenDisabled: true,
          },
          onPress: ProbeMessage.Increment(),
        })
          .attr('data-testid', 'probe-action')
          .children('Increment'),
        Button(h, {
          props: { variant: 'outline', size: 'sm' },
          onPress: ProbeMessage.ToggleDisabled(),
        })
          .attr('data-testid', 'probe-lock')
          .children(model.disabled ? 'Unlock' : 'Lock'),
      ),
    ),
});

describe('effect/ui + effectcn component kit (TestHost)', () => {
  test('renders Card, Badge, and Button with accessible attributes and handles interactions', async () => {
    const program = Effect.gen(function*() {
      const root = yield* TestHost.mount(ProbeWidget, { label: 'Diagnostics Probe' });

      expect(root.text()).toContain('Diagnostics Probe');
      expect(root.text()).toContain('Count: 0');

      const action = root.get(Locator.testId('probe-action'));
      expect(action.attrs.type).toBe('button');
      expect(action.attrs['data-slot']).toBe('button');
      expect(action.attrs['aria-disabled']).toBeUndefined();

      const badge = root.get(Locator.testId('probe-badge'));
      expect(badge.attrs['data-slot']).toBe('badge');
      expect(badge.attrs['data-variant']).toBe('secondary');

      Locator.fire(action, 'click');
      yield* TestHost.settle;

      expect(root.text()).toContain('Count: 1');
      expect(root.emitted).toEqual([{ _tag: 'Pressed', count: 1 }]);

      Locator.fire(root.get(Locator.testId('probe-lock')), 'click');
      yield* TestHost.settle;

      const lockedAction = root.get(Locator.testId('probe-action'));
      expect(lockedAction.attrs['aria-disabled']).toBe('true');
      expect(lockedAction.attrs['data-disabled']).toBe('');
      expect(root.get(Locator.testId('probe-badge')).attrs['data-variant']).toBe('destructive');

      Locator.fire(lockedAction, 'click');
      yield* TestHost.settle;
      expect(root.emitted.length).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()));

    await Effect.runPromise(program);
  });

  test('DiagnosticsSummaryCard emits RequestedCopySummary when its button is pressed', async () => {
    const program = Effect.gen(function*() {
      const root = yield* TestHost.mount(DiagnosticsSummaryCard, {
        connected: false,
        linkRow: 'offline',
        phase: 'idle',
        eventCount: 2,
      });

      expect(root.text()).toContain('Offline');
      expect(root.text()).toContain('2 diagnostic events');

      const copyBtn = root.get(Locator.testId('effect-ui-copy-summary'));
      expect(copyBtn.attrs.type).toBe('button');
      Locator.fire(copyBtn, 'click');
      yield* TestHost.settle;

      expect(root.emitted).toEqual([{ _tag: 'RequestedCopySummary' }]);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()));

    await Effect.runPromise(program);
  });
});

describe('BrowserHost mount boundary and React EffectUiMount (happy-dom)', () => {
  let dom: Dom;
  beforeEach(async () => {
    dom = await installDom();
  });
  afterEach(async () => {
    await dom.uninstall();
  });

  test('mountEffectUi mounts, updates props, handles repeated mount/unmount, and cleans up DOM', async () => {
    const container = dom.document.createElement('div');
    dom.document.body.append(container);

    const emitted: Array<{ readonly _tag: string; readonly count: number }> = [];
    const first = mountEffectUi(ProbeWidget, { label: 'First Mount' }, container, {
      onEmit: (event) => emitted.push(event),
    });

    await waitFor(() => container.textContent?.includes('First Mount') === true);
    container.querySelector<HTMLButtonElement>('[data-testid="probe-action"]')?.click();
    await waitFor(() => emitted.length === 1 && container.textContent?.includes('Count: 1') === true);

    first.setProps({ label: 'Updated Mount' });
    await waitFor(() => container.textContent?.includes('Updated Mount') === true);

    await first.unmount();
    await first.unmount();
    expect(first.isMounted()).toBe(false);
    expect(container.childElementCount).toBe(0);

    const second = mountEffectUi(ProbeWidget, { label: 'Second Mount' }, container);
    await waitFor(() => container.textContent?.includes('Second Mount') === true);
    await second.unmount();
    expect(container.childElementCount).toBe(0);

    const racing = mountEffectUi(ProbeWidget, { label: 'Racing Mount' }, container);
    await racing.unmount();
    expect(racing.isMounted()).toBe(false);
    expect(container.childElementCount).toBe(0);
  });

  test('EffectUiMount updates props in place and unmounts cleanly on React teardown', async () => {
    const emitted: string[] = [];
    const mounted = await dom.render(
      createElement(EffectUiMount, {
        component: DiagnosticsSummaryCard,
        props: { connected: false, linkRow: 'offline', phase: 'idle', eventCount: 1 },
        options: { onEmit: (event) => emitted.push(event._tag) },
      }),
    );

    await waitFor(() => mounted.host.textContent?.includes('1 diagnostic event') === true);
    expect(mounted.host.querySelector('[data-slot="card"]')).not.toBeNull();
    expect(mounted.host.querySelector('[data-slot="badge"]')?.textContent).toBe('Offline');

    mounted.rerender(
      createElement(EffectUiMount, {
        component: DiagnosticsSummaryCard,
        props: { connected: true, linkRow: 'linked', phase: 'listening', eventCount: 3 },
        options: { onEmit: (event) => emitted.push(event._tag) },
      }),
    );
    await waitFor(() => mounted.host.textContent?.includes('3 diagnostic events') === true);
    expect(mounted.host.querySelector('[data-slot="badge"]')?.textContent).toBe('Linked');

    mounted.host.querySelector<HTMLButtonElement>('[data-testid="effect-ui-copy-summary"]')?.click();
    await waitFor(() => emitted.includes('RequestedCopySummary'));

    mounted.unmount();
    await waitFor(() => mounted.host.childElementCount === 0);
  });
});
