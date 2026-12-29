import { describe, expect, test } from 'bun:test';

import {
  confirmationRender,
  createBusyHold,
  createConfirmationGate,
  describeWindowLifecycle,
  deviceLifecycle,
  type DeviceInventoryRowModel,
} from '../src';
import * as chromeModel from './tla/chromeLifecycle.tla';

const MIC: DeviceInventoryRowModel = {
  deviceId: 'mic-1',
  label: 'Studio Mic',
  kind: 'audioinput',
  groupId: 'grp-1',
};

function assertChromeInvariants(): void {
  expect(chromeModel.noStuckBusyConfirmLatch()).toBe(true);
  expect(chromeModel.noBusyHoldWhenDisconnectedOrQuit()).toBe(true);
  expect(chromeModel.noOrphanedConfirmationAttempt()).toBe(true);
  expect(chromeModel.settledConfirmationNeverLive()).toBe(true);
  expect(chromeModel.deviceInteractiveAndLoaderMutuallyExclusive()).toBe(true);
  expect(chromeModel.deviceOnRequiresHealthyLiveSession()).toBe(true);
  expect(chromeModel.staleOrHiddenRequiresRetire()).toBe(true);
  expect(chromeModel.quitModeLastWindowClosesApp()).toBe(true);
}

describe('TLA-ts chromeLifecycle parity (window + busy + confirmation + device lifecycle)', () => {
  test('chromeLifecycle.tla.ts actions and invariants match window, busyHold, confirmationGate, and deviceLifecycle', async () => {
    const busy = createBusyHold();
    const gate = createConfirmationGate();

    assertChromeInvariants();
    expect(describeWindowLifecycle({ quitMode: 'default' }).find((r) => r.id === 'quitMode')?.value).toBe('default');
    expect(deviceLifecycle({ permission: 'notAsked' })).toMatchObject({
      phase: 'uninitialized',
      interactive: false,
      loader: true,
      retire: false,
    });

    chromeModel.onProbeStart();
    expect(deviceLifecycle({ probing: true })).toMatchObject({ phase: 'probing', interactive: false, loader: true });
    assertChromeInvariants();

    chromeModel.onProbeResult('granted', 'ok');
    expect(deviceLifecycle({ permission: 'granted', devices: [MIC], selectedDeviceId: 'mic-1' })).toMatchObject({
      phase: 'off',
      interactive: true,
      loader: false,
      retire: false,
    });
    assertChromeInvariants();

    chromeModel.onToggleDevice(true);
    expect(
      deviceLifecycle({ permission: 'granted', devices: [MIC], selectedDeviceId: 'mic-1', active: true }),
    ).toMatchObject({ phase: 'on', interactive: true, loader: false, retire: false });
    assertChromeInvariants();

    chromeModel.onSetHidden(true);
    expect(
      deviceLifecycle({ permission: 'granted', devices: [MIC], selectedDeviceId: 'mic-1', active: true, hidden: true }),
    ).toMatchObject({ phase: 'on', interactive: true, retire: true });
    chromeModel.onSetHidden(false);
    assertChromeInvariants();

    chromeModel.onDeviceUnplug();
    expect(
      deviceLifecycle({
        permission: 'granted',
        devices: [],
        selectedDeviceId: 'mic-1',
        trackReadyState: 'ended',
      }),
    ).toMatchObject({ phase: 'stale', interactive: false, retire: true });
    assertChromeInvariants();

    chromeModel.onRetireDevice();
    expect(deviceLifecycle({ permission: 'granted', devices: [] })).toMatchObject({
      phase: 'unavailable',
      interactive: false,
      retire: false,
    });
    assertChromeInvariants();

    chromeModel.onHoldSession();
    busy.hold('session');
    chromeModel.onOpenConfirm(true);
    const h1 = gate.open('act-1', { streaming: true });
    busy.hold('confirm');
    expect(confirmationRender(h1).status).toBe('streaming');
    expect(confirmationRender(h1).respond).toBeUndefined();
    expect(busy.size()).toBe(2);
    assertChromeInvariants();

    chromeModel.onConfirmReady();
    h1.ready();
    expect(confirmationRender(h1).status).toBe('executable');
    chromeModel.onConfirmDecide();
    expect(confirmationRender(h1).respond?.('confirm')).toBe('confirm');
    busy.release('confirm');
    expect(busy.ids()).toEqual(['session']);
    assertChromeInvariants();

    chromeModel.onReleaseSession();
    busy.release('session');
    expect(busy.active()).toBe(false);
    assertChromeInvariants();

    chromeModel.onOpenConfirm(false);
    const h2 = gate.open('act-2');
    busy.hold('confirm');
    const abortedChoice = h2.choice.catch((err: unknown) => (err instanceof Error ? err.message : String(err)));
    chromeModel.onConfirmAbort();
    h2.abort();
    busy.release('confirm');
    expect(await abortedChoice).toContain('aborted');
    expect(busy.active()).toBe(false);
    assertChromeInvariants();

    chromeModel.onProbeStart();
    chromeModel.onProbeResult('granted', 'ok');
    chromeModel.onToggleDevice(true);
    chromeModel.onHoldSession();
    busy.hold('session');
    chromeModel.onOpenConfirm(false);
    const h3 = gate.open('act-3');
    busy.hold('confirm');
    chromeModel.onDisconnectOrTimeout();
    gate.restart();
    busy.release('confirm');
    busy.release('session');
    expect(await h3.choice).toBe('expired');
    expect(busy.active()).toBe(false);
    assertChromeInvariants();

    chromeModel.onReconnect();
    chromeModel.onProbeStart();
    chromeModel.onProbeResult('denied', 'unavailable');
    expect(deviceLifecycle({ permission: 'denied', error: 'unavailable' })).toMatchObject({
      phase: 'denied',
      interactive: false,
      loader: false,
    });
    assertChromeInvariants();

    chromeModel.onSetQuitMode('explicit');
    expect(describeWindowLifecycle({ quitMode: 'explicit' }).find((r) => r.id === 'quitMode')?.value).toBe('explicit');
    chromeModel.onCloseWindow();
    assertChromeInvariants();
    chromeModel.onReopenWindow();
    assertChromeInvariants();

    chromeModel.onCloseWindow();
    chromeModel.onSetQuitMode('last-window-closed');
    expect(
      describeWindowLifecycle({ quitMode: 'last-window-closed' }).find((r) => r.id === 'quitMode')?.value,
    ).toBe('last-window-closed');
    assertChromeInvariants();

    chromeModel.onExplicitQuit();
    assertChromeInvariants();
  });
});
