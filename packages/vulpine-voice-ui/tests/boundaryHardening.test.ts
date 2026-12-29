import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { hasUnsafeControl } from '@voidfab/vulpine-voice-ui-state';

import {
  BoundedEventList,
  ConfirmationFrame,
  ConnectControl,
  ConnectionsNext,
  ConnectionsPage,
  DecisionModel,
  DeltaChip,
  DeviceInventoryRow,
  DevicePicker,
  DiagnosticEntryRows,
  DictationInsertNotice,
  InflightCancel,
  ReadinessPills,
  ReadingPositionLine,
  StateDot,
  SttFaultBanner,
  Value,
  VoiceProgressLine,
  WireNoticeLine,
  WriteConfirm,
  boundEvents,
  confirmationActionId,
  confirmationCase,
  confirmationRender,
  connectionWaiting,
  connectionsFromCensus,
  connectionsSummary,
  contextBudgetBars,
  createConfirmation,
  createWriteConfirmController,
  dampedSpring,
  describeWindowLifecycle,
  deviceLifecycle,
  devicesByKind,
  doorNoticeText,
  drawBlock,
  earcon,
  frameBudget,
  inflightCancel,
  isDeviceSelectable,
  isPickerSelectionConfirmable,
  mergeSessionAttention,
  parseDecisionAnswer,
  readingPositionText,
  sortDevicesByLabel,
  soundRoleCategory,
  trackConsent,
  visualizerSession,
  voiceCatalog,
  voiceProgressText,
  wireNoticeText,
  type ConnectionRow,
  type DeviceInventoryRowModel,
  type SessionAttention,
} from '../src/index';
import { panelPct } from '../src/panels/parts';
import { cleanUiText, sanitizeUiText } from '../src/textSanitize';

function callRaw(fn: (...args: never[]) => unknown, ...args: unknown[]): unknown {
  return Reflect.apply(fn, undefined, args);
}

describe('nr-s1 boundary hardening (vulpine-voice-ui)', () => {
  test('dampedSpring overdamped slow mode stays finite without overflow or NaN clobbering', () => {
    const hugePos = dampedSpring({ value: 1e305, velocity: 0 }, 0, 1, {
      response: 1,
      dampingRatio: 1000,
    });
    expect(Number.isFinite(hugePos.value)).toBe(true);
    expect(hugePos.value).toBeGreaterThan(9e304);
    expect(Number.isFinite(hugePos.velocity)).toBe(true);

    const next = dampedSpring({ value: 1, velocity: 1e305 }, 0, 1, {
      response: 1,
      dampingRatio: 1000,
    });
    expect(Number.isFinite(next.value)).toBe(true);
    expect(Number.isFinite(next.velocity)).toBe(true);
    expect(next.velocity).toBeLessThan(-1e290);
  });

  test('visualizerSession fails closed on negative and non-finite counters', () => {
    expect(visualizerSession({ frames: -1, elapsedMs: 0 })).toEqual({ retire: true, reason: 'frames' });
    expect(visualizerSession({ frames: Number.NEGATIVE_INFINITY, elapsedMs: 0 })).toEqual({
      retire: true,
      reason: 'frames',
    });
    expect(visualizerSession({ frames: 0, elapsedMs: -5 })).toEqual({ retire: true, reason: 'elapsed' });
    expect(visualizerSession({ frames: 0, elapsedMs: Number.NEGATIVE_INFINITY })).toEqual({
      retire: true,
      reason: 'elapsed',
    });
  });

  test('textSanitize strips lone surrogates while keeping valid emoji pairs', () => {
    expect(sanitizeUiText('ok\uD800bad\uDC00🦊')).toBe('okbad🦊');
    expect(cleanUiText('  \uD800hello 🦊\uDC00  ', 16)).toBe('hello 🦊');
  });
});

describe('nx-s1 non-panel helper & shell boundary hardening (vulpine-voice-ui)', () => {
  test('attention, case, consent, sound, inflight, and motion enforce Object.hasOwn and dense arrays', () => {
    const sparseStates: SessionAttention[] = [];
    sparseStates[1] = 'done';
    Object.defineProperty(Array.prototype, 0, { value: 'error', configurable: true, writable: true });
    try {
      expect(mergeSessionAttention(sparseStates)).toBe('done');
    } finally {
      Reflect.deleteProperty(Array.prototype, 0);
    }

    expect(
      confirmationCase(
        Object.create({
          offered: true,
          settled: 'confirm',
          humanOwned: true,
          returned: true,
          awaitingPermission: true,
          inflight: true,
        }),
      ),
    ).toEqual({ status: 'none', awaitingPermission: false, cancelInFlight: false });

    expect(
      trackConsent(Object.create({ consent: true, consentPending: true, stopped: true, stopAcked: true })),
    ).toEqual({ enabled: false, pending: false, teardownConfirmed: false });

    expect(earcon('hero.complete', Object.create({ heroEnabled: true, reducedMotion: 'force-off' }))).toEqual({
      role: 'hero.complete',
      allowed: false,
    });
    expect(earcon('interaction.tap', Object.create({ prefersReducedMotion: true }))).toEqual({
      role: 'interaction.tap',
      allowed: true,
    });
    const badCategory = callRaw(soundRoleCategory, 'hero\uD800.complete');
    expect(typeof badCategory === 'string' && !hasUnsafeControl(badCategory)).toBe(true);

    expect(
      inflightCancel(true, Object.create({ connectState: 'disconnected', readiness: [{ id: 'llm', level: 'down' }] })),
    ).toEqual({ visible: true, disabled: false });
    const sparseReadiness: Array<{ id: 'llm'; level: 'down' }> = [];
    sparseReadiness.length = 2;
    Object.defineProperty(Array.prototype, 0, {
      value: { id: 'llm', level: 'down' },
      configurable: true,
      writable: true,
    });
    try {
      expect(inflightCancel(true, { connectState: 'ready', readiness: sparseReadiness })).toEqual({
        visible: true,
        disabled: false,
      });
      expect(
        inflightCancel(true, {
          connectState: 'ready',
          readiness: [Object.create({ id: 'llm', level: 'down' })],
        }),
      ).toEqual({ visible: true, disabled: false });
    } finally {
      Reflect.deleteProperty(Array.prototype, 0);
    }

    const inheritedSpring = dampedSpring(
      Object.create({ value: 50, velocity: 99 }),
      10,
      0.016,
      Object.create({ reducedMotion: true, response: 100, dampingRatio: 0.1 }),
    );
    expect(inheritedSpring.value).toBe(10);
    expect(inheritedSpring.velocity).toBe(0);
    expect(frameBudget(Object.create({ reducedMotion: true, lastFrameMs: 0, nowMs: 500 }))).toEqual({
      run: true,
      skip: false,
      cssFallback: false,
      stride: 1,
      targetFps: 60,
    });
    expect(visualizerSession(Object.create({ contextLost: false, frames: 1, elapsedMs: 1 }))).toEqual({
      retire: true,
      reason: 'frames',
    });
  });

  test('catalog, confirmation, events, devices, lifecycle, and picker reject inherited props and sparse holes', () => {
    const sparseOpts: Array<{ id: string; label: string; group: string; percent?: number }> = [];
    sparseOpts[1] = Object.create({ id: 'proto', label: 'Proto', group: 'proto', percent: 0.5 });
    sparseOpts[2] = { id: 'v1', label: 'Fox', group: 'main', percent: 0.5 };
    Object.defineProperty(Array.prototype, 0, {
      value: { id: 'arr-proto', label: 'ArrProto', group: 'arr' },
      configurable: true,
      writable: true,
    });
    try {
      expect(voiceCatalog(Object.create({ status: 'ready', options: sparseOpts }))).toEqual({
        status: 'error',
        disabled: true,
        error: 'error',
        groups: [],
      });
      const cat = voiceCatalog({ status: 'ready', options: sparseOpts });
      expect(cat.groups.some((g) => g.id === 'arr')).toBe(false);
      expect(cat.groups.some((g) => g.id === 'proto')).toBe(false);

      const sparseArr: unknown[] = [];
      sparseArr[1] = 2;
      const sparseId = confirmationActionId({ name: 'act', props: { list: sparseArr } });
      const denseNullId = confirmationActionId({ name: 'act', props: { list: [null, 2] } });
      expect(sparseId).toBe(denseNullId);
    } finally {
      Reflect.deleteProperty(Array.prototype, 0);
    }

    const inheritedSpecId = confirmationActionId(Object.create({ name: 'delete', path: '/x', props: { a: 1 } }));
    const emptySpecId = confirmationActionId({ name: '' });
    expect(inheritedSpecId).toBe(emptySpecId);

    const conf = createConfirmation(
      'c1',
      Object.create({
        expired: true,
        streaming: true,
        registrationAgentId: 'proto-reg',
        runtimeAgentId: 'proto-rt',
        attempt: 5,
        previousError: 'proto-err',
      }),
    );
    expect(conf.expired).toBe(false);
    expect(conf.streaming).toBe(false);
    expect(conf.registrationAgentId).toBeNull();
    expect(conf.runtimeAgentId).toBeNull();
    expect(conf.attempt).toBe(1);
    expect(conf.previousError).toBeNull();

    const sparseEvents: string[] = [];
    sparseEvents[1] = 'real';
    Object.defineProperty(Array.prototype, 0, { value: 'arr-proto', configurable: true, writable: true });
    try {
      const bounded = boundEvents(sparseEvents, 10);
      expect(bounded).toEqual(['real']);
      expect(Object.hasOwn(bounded, 0)).toBe(true);

      const sparseDevs: DeviceInventoryRowModel[] = [];
      sparseDevs[1] = { deviceId: 'd1', label: 'Mic', kind: 'audioinput', groupId: 'g1' };
      expect(sortDevicesByLabel(sparseDevs).map((d) => d.deviceId)).toEqual(['d1']);

      const emptySparseDevs: DeviceInventoryRowModel[] = [];
      emptySparseDevs.length = 2;
      const life = deviceLifecycle({ permission: 'granted', devices: emptySparseDevs });
      expect(life.phase).toBe('unavailable');
      expect(devicesByKind(sparseDevs).audioinput.map((d) => d.deviceId)).toEqual(['d1']);
    } finally {
      Reflect.deleteProperty(Array.prototype, 0);
    }

    expect(deviceLifecycle(Object.create({ probing: true, permission: 'granted', active: true }))).toEqual({
      phase: 'uninitialized',
      interactive: false,
      loader: true,
      retire: false,
      selected: null,
    });
    expect(isDeviceSelectable(Object.create({ stale: true, readyState: 'ended' }))).toBe(true);
    expect(
      isPickerSelectionConfirmable(
        [{ deviceId: 'd1', label: 'Mic', kind: 'audioinput', groupId: 'g1' }],
        Object.create({ audioinput: 'missing' }),
      ),
    ).toBe(true);
    expect(devicesByKind([Object.create({ deviceId: 'p', label: 'P', kind: 'audioinput', groupId: 'g' })]).audioinput).toEqual([]);
  });

  test('connections helpers and React shells enforce Object.hasOwn, dense arrays, and lone-surrogate safety', () => {
    expect(connectionWaiting(Object.create({ state: 'degraded' }))).toBe(false);
    const loneJoined = connectionsFromCensus({
      rows: [{ id: 'a', label: 'A\uD800', state: 'ok' }],
      connections: [
        {
          id: 'a',
          unlocks: 'u',
          tools: ['pi_\uD800ok'],
          action: 'a',
          guide: 'g',
          steps: ['Run `foo\uD800bar` now\uDC00'],
        },
      ],
    });
    expect(loneJoined[0]?.steps).toEqual(['Run `foobar` now']);
    expect(loneJoined[0]?.label).toBe('A');
    expect(loneJoined[0]?.tools).toEqual(['pi_ok']);

    const sparseRows: ConnectionRow[] = [];
    sparseRows[1] = {
      id: 'alpha',
      label: 'Alpha',
      state: 'ok',
      unlocks: 'u',
      tools: [],
      action: 'a',
      guide: 'g',
      steps: [],
    };
    const protoRow: ConnectionRow = Object.create({
      id: 'proto',
      label: 'Proto',
      state: 'ok',
      unlocks: 'u',
      tools: ['t'],
      action: 'a',
      guide: 'g',
      steps: ['s'],
    });
    Object.defineProperty(Array.prototype, 0, { value: protoRow, configurable: true, writable: true });
    try {
      expect(connectionsSummary(sparseRows)).toBe('1 of 1 connected');
      expect(connectionsSummary([protoRow])).toBe('0 of 1 connected');
      const joined = connectionsFromCensus(
        Object.create({
          rows: [{ id: 'a', label: 'A', state: 'ok' }],
          connections: [{ id: 'a', unlocks: 'u', tools: [], action: 'a', guide: 'g', steps: [] }],
        }),
      );
      expect(joined).toEqual([]);

      const sparseTools: string[] = [];
      sparseTools[1] = 'pi_ok';
      const joinedSparse = connectionsFromCensus({
        rows: [{ id: 'a', label: 'A', state: 'ok' }],
        connections: [
          {
            id: 'a',
            unlocks: 'u',
            tools: sparseTools,
            action: 'a',
            guide: 'g',
            steps: sparseTools,
          },
        ],
      });
      expect(joinedSparse[0]?.tools).toEqual(['pi_ok']);
      expect(Object.hasOwn(joinedSparse[0]?.tools ?? [], 0)).toBe(true);

      const badFactsRow = Object.assign(
        {
          id: 'r1',
          label: 'R1',
          state: 'ok',
          unlocks: 'U',
          tools: sparseTools,
          action: 'Go',
          guide: 'README.md',
          steps: sparseTools,
        },
        { facts: 'not-an-array' },
      );
      const pageHtml = renderToStaticMarkup(
        createElement(ConnectionsPage, {
          view: Object.assign({ source: 'this_mac' as const, rows: [badFactsRow], left: 0, all_set: true, summary: 'ok' }),
        }),
      );
      expect(pageHtml).toContain('data-connection="r1"');
      expect(pageHtml).not.toContain('Proto');

      const emptySparseNext = renderToStaticMarkup(
        createElement(ConnectionsNext, {
          view: { source: 'this_mac', rows: Object.assign([], { length: 2 }), left: 1, all_set: false, summary: 's' },
          onOpen: () => {},
        }),
      );
      expect(emptySparseNext).toBe('');
    } finally {
      Reflect.deleteProperty(Array.prototype, 0);
    }
  });

  test('DiagnosticEntryRows, DeviceInventoryRow, BoundedEventList, ReadinessPills, DevicePicker, WireNotices, and WriteConfirm harden shells', () => {
    const sparseEntries: Array<{ id: string; at: number; source: string; event: string }> = [];
    sparseEntries[1] = { id: 'e1', at: 10, source: 'gw', event: 'ok' };
    Object.defineProperty(Array.prototype, 0, {
      value: { id: 'proto-e', at: 1, source: 'proto', event: 'leak' },
      configurable: true,
      writable: true,
    });
    try {
      const diagHtml = renderToStaticMarkup(
        createElement(DiagnosticEntryRows, {
          entries: sparseEntries,
          formatTime: (at) => `t${at}`,
        }),
      );
      expect(diagHtml).toContain('gw');
      expect(diagHtml).not.toContain('proto');

      const pillsHtml = renderToStaticMarkup(
        createElement(ReadinessPills, {
          pills: Object.assign([], { 1: Object.create({ id: 'proto-w', level: 'up' }) }),
        }),
      );
      expect(pillsHtml).not.toContain('proto-w');
      expect(pillsHtml).not.toContain('leak');

      const evHtml = renderToStaticMarkup(
        createElement(BoundedEventList, {
          events: [Object.create({ id: 'proto-id', text: 'proto-text' })],
        }),
      );
      expect(evHtml).not.toContain('proto-id');
      expect(evHtml).not.toContain('proto-text');

      const devHtml = renderToStaticMarkup(
        createElement(DeviceInventoryRow, {
          device: Object.create({ deviceId: 'proto-dev', label: 'ProtoMic', kind: 'audioinput', groupId: 'g' }),
        }),
      );
      expect(devHtml).not.toContain('ProtoMic');

      const pickerHtml = renderToStaticMarkup(
        createElement(DevicePicker, {
          devices: [{ deviceId: 'd1', label: 'Mic', kind: 'audioinput', groupId: 'g1' }],
          selected: Object.create({ audioinput: 'd1' }),
          onConfirm: () => {},
          onCancel: () => {},
        }),
      );
      expect(pickerHtml).toContain('data-selected="false"');
    } finally {
      Reflect.deleteProperty(Array.prototype, 0);
    }

    expect(doorNoticeText(Object.create({ tool: 'proto-tool', word: 'busy' }))).toBe('tool: failed');
    expect(voiceProgressText(Object.create({ kind: 'recovery', subject: 'proto' }), null)).toBe('');
    expect(wireNoticeText(Object.create({ read: 'proto-read', door: { tool: 't', word: 'w', outcome: 'busy' } }))).toBe('');
    expect(readingPositionText(Object.create({ position: { line: 'proto-pos', wordsRemaining: 5, state: 'reading' } }))).toBe('');
    expect(
      renderToStaticMarkup(createElement(SttFaultBanner, { reading: Object.create({ sttBanner: 'proto-fault', micReason: null, waking: null }) })),
    ).toBe('');
    expect(
      renderToStaticMarkup(createElement(VoiceProgressLine, { notice: Object.create({ kind: 'recovery', subject: 'proto' }) })),
    ).toBe('');
    expect(
      renderToStaticMarkup(createElement(WireNoticeLine, { reading: Object.create({ read: 'proto-read' }) })),
    ).toBe('');
    expect(
      renderToStaticMarkup(createElement(ReadingPositionLine, { reading: Object.create({ position: { line: 'proto', wordsRemaining: 1, state: 'reading' } }) })),
    ).toBe('');
    expect(
      renderToStaticMarkup(createElement(DictationInsertNotice, { outcome: Object.create({ refused: { reason: 'proto' } }) })),
    ).not.toContain('data-refused');
    expect(
      renderToStaticMarkup(
        createElement(WriteConfirm, {
          control: {
            step: { kind: 'idle', receipt: Object.create({ ok: true, words: 'proto-receipt', planId: 'p1' }) },
            open: true,
            ask: () => {},
            keep: () => {},
            confirm: () => {},
          },
        }),
      ),
    ).not.toContain('proto-receipt');
  });

  test('panel parts, drawBlock, confirmation, decisionModel, wire notices, focus restoration, and callbacks fail closed', async () => {
    expect(panelPct(0.5, -1)).toBe('50%');
    expect(panelPct(0.5, 999)).toBe('50.00000000000000000000%');
    expect(panelPct(Number.NaN, Number.NaN)).toBe('0.000%');

    const badValHtml = renderToStaticMarkup(
      createElement(Value, {
        parts: Object.assign(Object.create({ number: '99', prefix: '$', suffix: '%', spaced: true }), {}),
      }),
    );
    expect(badValHtml).toContain('<span class="pnlNum"></span>');
    expect(badValHtml).not.toContain('99');
    expect(renderToStaticMarkup(Reflect.apply(Value, undefined, [{ parts: null }]))).toContain('pnlNum');
    const dirtyValHtml = renderToStaticMarkup(
      createElement(Value, {
        parts: { number: '42\x1b[31m\u202e', prefix: '\u200b$', suffix: '%\uD800', spaced: true },
      }),
    );
    expect(hasUnsafeControl(dirtyValHtml)).toBe(false);
    expect(dirtyValHtml).toContain('$42');
    expect(dirtyValHtml).toContain('data-spaced="true"');

    const deltaHtml = renderToStaticMarkup(Reflect.apply(DeltaChip, undefined, [{ text: '+1', tone: 'evil\x1b[31m' }]));
    expect(deltaHtml).toContain('data-tone="flat"');
    const dotHtml = renderToStaticMarkup(Reflect.apply(StateDot, undefined, [{ tone: 'evil\x1b[31m' }]));
    expect(dotHtml).toContain('data-tone="quiet"');

    const nullBlockHtml = renderToStaticMarkup(Reflect.apply(drawBlock, undefined, [null]));
    expect(nullBlockHtml).toContain('data-fallback="unknown"');
    const protoBlockHtml = renderToStaticMarkup(
      drawBlock(Object.create({ known: true, kind: 'text.v1', block: { type: 'text.v1', text: 'spoof' }, text: 'spoof' })),
    );
    expect(protoBlockHtml).toContain('data-fallback="unknown"');
    expect(protoBlockHtml).not.toContain('spoof');

    const hostileProps = Object.defineProperty({}, 'boom', {
      enumerable: true,
      get() {
        throw new Error('getter-boom');
      },
    });
    expect(confirmationActionId({ name: 'act', props: hostileProps })).toMatch(/^vui:[0-9a-f]{16}$/);
    expect(callRaw(confirmationRender, null)).toEqual({
      status: 'settled',
      respond: undefined,
      result: 'expired',
      registrationAgentId: null,
      runtimeAgentId: null,
      attempt: 1,
      previousError: null,
    });
    const fakeHandle = {
      id: 'h1',
      expired: false,
      settled: null,
      streaming: false,
      aborted: false,
      registrationAgentId: 'reg\x1b[31m',
      runtimeAgentId: 'rt\u202e',
      attempt: Number.NaN,
      previousError: 'err\uD800',
      decide: 'not-a-fn',
    };
    const rendered = Reflect.apply(confirmationRender, undefined, [fakeHandle]);
    expect(rendered.status).toBe('executable');
    expect(rendered.respond).toBeUndefined();
    expect(rendered.attempt).toBe(1);
    expect(rendered.registrationAgentId).toBe('reg');
    expect(rendered.runtimeAgentId).toBe('rt');
    expect(rendered.previousError).toBe('err');

    let seenModel = '';
    const dm = DecisionModel.create(
      { ok: { kind: 'boolean' } },
      async (req) => {
        seenModel = req.model;
        return { model: req.model, answers: { ok: { type: 'noul', noul: 0.8 } } };
      },
      Object.create({ model: 'proto-model' }),
    );
    expect(dm.model).toBe('local');
    await dm.decide('hi', Object.create({ model: 'proto-override' }));
    expect(seenModel).toBe('local');
    const parsedAns = Reflect.apply(parseDecisionAnswer, undefined, [
      { kind: 'boolean' },
      { type: 'noul', noul: 0.9 },
      123,
    ]);
    expect(Reflect.get(parsedAns, 'label')).toBe(true);

    expect(callRaw(doorNoticeText, [])).toBe('');
    expect(callRaw(wireNoticeText, { sttBanner: null, micReason: null, read: null, door: [], position: null })).toBe('');
    expect(callRaw(readingPositionText, { read: null, position: [] })).toBe('');
    expect(callRaw(voiceProgressText, [], null)).toBe('');
    expect(
      renderToStaticMarkup(Reflect.apply(DictationInsertNotice, undefined, [{ outcome: { refused: [] } }])),
    ).not.toContain('data-refused');

    const prevDoc = Reflect.get(globalThis, 'document');
    Reflect.set(globalThis, 'document', {
      get activeElement() {
        return {
          get isConnected() {
            return true;
          },
          focus() {
            throw new Error('focus-denied');
          },
        };
      },
    });
    try {
      const ctrl = createWriteConfirmController();
      ctrl.ask({ id: 'p1', title: 'T', words: 'W', confirmLabel: 'Go' }, async () => ({ ok: true, words: 'ok' }));
      expect(ctrl.getStep().kind).toBe('asking');
      expect(() => ctrl.keep('p1')).not.toThrow();
      expect(ctrl.getStep().kind).toBe('idle');
    } finally {
      Reflect.set(globalThis, 'document', prevDoc);
    }

    const rowNoFnHtml = renderToStaticMarkup(
      Reflect.apply(DeviceInventoryRow, undefined, [
        {
          device: { deviceId: 'd1', label: 'Mic', kind: 'audioinput', groupId: 'g1' },
          onSelect: 'nope',
        },
      ]),
    );
    expect(rowNoFnHtml).not.toContain('role="button"');
    const connectEl = Reflect.apply(ConnectControl, undefined, [{ state: 'ready', onConnect: null, onDisconnect: null }]);
    expect(() => Reflect.apply(Reflect.get(connectEl.props, 'onClick'), undefined, [])).not.toThrow();
    const cancelEl = Reflect.apply(InflightCancel, undefined, [{ inflight: true, onCancel: 'bad' }]);
    expect(cancelEl).not.toBeNull();
    expect(() => Reflect.apply(Reflect.get(cancelEl.props, 'onClick'), undefined, [])).not.toThrow();
    expect(
      renderToStaticMarkup(Reflect.apply(ConfirmationFrame, undefined, [{ id: 'c1', onDecision: null }])),
    ).toContain('data-id="c1"');

    const arrWithKey = Object.assign([], { tts: 0.9 });
    const bars = Reflect.apply(contextBudgetBars, undefined, [arrWithKey]);
    expect(bars.every((b: { fill: number }) => b.fill === 0)).toBe(true);
    const arrTokens = Object.assign([], { quitMode: 'explicit' });
    const rows = Reflect.apply(describeWindowLifecycle, undefined, [arrTokens]);
    expect(rows.find((r: { id: string; value: string }) => r.id === 'quitMode')?.value).toBe('default');
  });
});
