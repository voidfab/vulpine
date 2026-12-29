import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  ConnectControl,
  InflightCancel,
  ReadinessPills,
  connectControl,
  inflightCancel,
  readinessPill,
  type InflightCancelContext,
  type ReadinessLevel,
  type ReadinessPillModel,
  type TransportConnectState,
} from '../src';
import * as model from './tla/connectInflightReadiness.tla';

function assertInvariants(): void {
  expect(model.connectDisabledMatchesLoading()).toBe(true);
  expect(model.settledStatesNeverStuckLoading()).toBe(true);
  expect(model.connectActionMatchesState()).toBe(true);
  expect(model.noDanglingInflightCancelWhenNotReady()).toBe(true);
  expect(model.noDanglingInflightCancelWhenLlmDown()).toBe(true);
  expect(model.cancelVisibleAndDisabledMutuallyExclusive()).toBe(true);
  expect(model.workersDownWhenDisconnectedOrError()).toBe(true);
  expect(model.degradedWarnKeepsReadyInteractive()).toBe(true);
}

function pillsFor(llm: ReadinessLevel, tts: ReadinessLevel, asr: ReadinessLevel): ReadinessPillModel[] {
  return [readinessPill('llm', llm), readinessPill('tts', tts), readinessPill('asr', asr)];
}

describe('TLA-ts connectInflightReadiness parity (connect + inflight + readiness)', () => {
  test('connectInflightReadiness.tla.ts actions and invariants match connectControl, inflightCancel, and readinessPill', () => {
    assertInvariants();

    expect(connectControl('disconnected')).toEqual({
      state: 'disconnected',
      disabled: false,
      loading: false,
      action: 'connect',
    });
    expect(inflightCancel(true, { connectState: 'disconnected' })).toEqual({ visible: false, disabled: true });

    model.onInitialize();
    assertInvariants();
    expect(connectControl('initialized')).toEqual({
      state: 'initialized',
      disabled: false,
      loading: false,
      action: 'connect',
    });

    model.onClickConnect();
    assertInvariants();
    expect(connectControl('connecting')).toEqual({
      state: 'connecting',
      disabled: true,
      loading: true,
      action: 'connect',
    });
    expect(inflightCancel(true, { connectState: 'connecting' })).toEqual({ visible: false, disabled: true });

    model.onSocketOpen();
    assertInvariants();
    model.onWorkerReadiness('asr', 'warn');
    assertInvariants();
    expect(connectControl('connected')).toEqual({
      state: 'connected',
      disabled: true,
      loading: true,
      action: 'disconnect',
    });
    expect(inflightCancel(true, { connectState: 'connected', readiness: pillsFor('up', 'up', 'warn') })).toEqual({
      visible: false,
      disabled: true,
    });

    model.onHandshakeReady();
    assertInvariants();
    expect(connectControl('ready')).toEqual({
      state: 'ready',
      disabled: false,
      loading: false,
      action: 'disconnect',
    });

    model.onStartInflight();
    assertInvariants();
    expect(inflightCancel(true, { connectState: 'ready', readiness: pillsFor('up', 'up', 'up') })).toEqual({
      visible: true,
      disabled: false,
    });

    model.onWorkerReadiness('tts', 'warn');
    model.onWorkerReadiness('llm', 'warn');
    assertInvariants();
    const warnPills = pillsFor('warn', 'warn', 'up');
    expect(inflightCancel(true, { connectState: 'ready', readiness: warnPills })).toEqual({
      visible: true,
      disabled: false,
    });
    expect(renderToStaticMarkup(createElement(ReadinessPills, { pills: warnPills }))).toContain('data-level="warn"');

    model.onRequestCancel();
    assertInvariants();
    model.onInflightSettle();
    assertInvariants();
    expect(inflightCancel(false, { connectState: 'ready', readiness: warnPills })).toEqual({
      visible: false,
      disabled: true,
    });

    model.onStartInflight();
    assertInvariants();
    model.onWorkerReadiness('llm', 'down');
    assertInvariants();
    const llmDownPills = pillsFor('down', 'up', 'up');
    expect(inflightCancel(true, { connectState: 'ready', readiness: llmDownPills })).toEqual({
      visible: false,
      disabled: true,
    });
    expect(
      renderToStaticMarkup(
        createElement(InflightCancel, { inflight: true, connectState: 'ready', readiness: llmDownPills }),
      ),
    ).toBe('');

    model.onWorkerReadiness('llm', 'up');
    model.onStartInflight();
    model.onTransportError();
    assertInvariants();
    expect(connectControl('error')).toEqual({
      state: 'error',
      disabled: true,
      loading: true,
      action: 'connect',
    });
    expect(inflightCancel(true, { connectState: 'error' })).toEqual({ visible: false, disabled: true });

    model.onRecoverFromError(true);
    assertInvariants();
    expect(connectControl('initialized').disabled).toBe(false);

    model.onClickConnect();
    model.onTransportError();
    model.onRecoverFromError(false);
    assertInvariants();
    expect(connectControl('disconnected').disabled).toBe(false);

    model.onClickConnect();
    model.onSocketOpen();
    model.onHandshakeReady();
    model.onStartInflight();
    model.onClickDisconnect();
    assertInvariants();
    expect(
      renderToStaticMarkup(
        createElement(ConnectControl, { state: 'disconnected', onConnect: () => {}, onDisconnect: () => {} }),
      ),
    ).not.toContain('disabled');

    model.onClickConnect();
    model.onSocketOpen();
    model.onHandshakeReady();
    model.onStartInflight();
    model.onTransportDrop();
    assertInvariants();
    expect(
      renderToStaticMarkup(createElement(InflightCancel, { inflight: true, connectState: 'disconnected' })),
    ).toBe('');
  });

  test('regression: inflightCancel and InflightCancel fail closed on non-ready/prototype transport and llm-down readiness', () => {
    const nonReady: readonly TransportConnectState[] = [
      'disconnected',
      'initialized',
      'connecting',
      'connected',
      'error',
    ];
    for (const state of nonReady) {
      expect(inflightCancel(true, { connectState: state })).toEqual({ visible: false, disabled: true });
      expect(renderToStaticMarkup(createElement(InflightCancel, { inflight: true, connectState: state }))).toBe('');
    }

    const badCtx: InflightCancelContext = {
      connectState: '__proto__' as TransportConnectState,
    };
    expect(inflightCancel(true, badCtx)).toEqual({ visible: false, disabled: true });

    const badLlm: InflightCancelContext = {
      connectState: 'ready',
      readiness: [{ id: 'llm', level: '__proto__' as ReadinessLevel }],
    };
    expect(inflightCancel(true, badLlm)).toEqual({ visible: false, disabled: true });

    const nonLlmDown: InflightCancelContext = {
      connectState: 'ready',
      readiness: [readinessPill('llm', 'up'), readinessPill('tts', 'down'), readinessPill('asr', 'down')],
    };
    expect(inflightCancel(true, nonLlmDown)).toEqual({ visible: true, disabled: false });
    expect(
      renderToStaticMarkup(
        createElement(InflightCancel, {
          inflight: true,
          connectState: 'ready',
          readiness: nonLlmDown.readiness,
        }),
      ),
    ).toContain('data-chrome="inflight-cancel"');
  });
});
