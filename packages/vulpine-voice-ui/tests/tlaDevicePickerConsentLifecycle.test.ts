import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  DeviceLifecycle,
  DevicePicker,
  TrackConsent,
  deviceLifecycle,
  isDeviceSelectable,
  isPickerSelectionConfirmable,
  trackConsent,
  type DeviceInventoryRowModel,
  type DevicePickerSelection,
} from '../src';
import * as model from './tla/devicePickerConsentLifecycle.tla';

const MIC1_LIVE: DeviceInventoryRowModel = {
  deviceId: 'mic-1',
  label: 'Studio Mic',
  kind: 'audioinput',
  groupId: 'grp-1',
  readyState: 'live',
};

const MIC2_LIVE: DeviceInventoryRowModel = {
  deviceId: 'mic-2',
  label: 'USB Mic',
  kind: 'audioinput',
  groupId: 'grp-2',
  readyState: 'live',
};

function assertInvariants(): void {
  expect(model.dpInvNeverCaptureWithStaleOrEndedDevice()).toBe(true);
  expect(model.dpInvNeverCaptureWithoutValidConsent()).toBe(true);
  expect(model.dpInvConsentPendingOrStoppedDisablesTrack()).toBe(true);
  expect(model.dpInvTeardownConfirmedRequiresStoppedAndAcked()).toBe(true);
  expect(model.dpInvSelectedRowEndedRetiresAndDisablesInteractive()).toBe(true);
  expect(model.dpInvDraftStaleOrEndedIsNotConfirmable()).toBe(true);
  expect(model.dpInvDeniedOrProbingNeverInteractiveOrCapturing()).toBe(true);
  expect(model.dpInvHiddenAlwaysMarksRetireAndStopsCapture()).toBe(true);
}

describe('TLA-ts devicePickerConsentLifecycle parity (DevicePicker + TrackConsent + DeviceLifecycle)', () => {
  test('devicePickerConsentLifecycle.tla.ts actions and invariants match DevicePicker, trackConsent, and deviceLifecycle', () => {
    assertInvariants();

    model.dpProbeStart();
    assertInvariants();
    expect(deviceLifecycle({ probing: true })).toMatchObject({ phase: 'probing', interactive: false, loader: true });

    model.dpProbeResolve('granted', 'live', 'live');
    assertInvariants();
    model.dpPickDraft('mic2');
    model.dpCancelPicker();
    assertInvariants();
    model.dpPickDraft('mic1');
    model.dpConfirmPicker();
    assertInvariants();
    expect(isPickerSelectionConfirmable([MIC1_LIVE, MIC2_LIVE], { audioinput: 'mic-1' })).toBe(true);
    expect(
      deviceLifecycle({ permission: 'granted', devices: [MIC1_LIVE, MIC2_LIVE], selectedDeviceId: 'mic-1' }),
    ).toMatchObject({ phase: 'off', interactive: true, retire: false });

    model.dpRequestConsent();
    model.dpToggleCapture(true);
    assertInvariants();
    expect(trackConsent({ consent: true, consentPending: true })).toEqual({
      enabled: false,
      pending: true,
      teardownConfirmed: false,
    });

    model.dpResolveConsent(true);
    model.dpToggleCapture(true);
    assertInvariants();
    expect(trackConsent({ consent: true, consentPending: false })).toEqual({
      enabled: true,
      pending: false,
      teardownConfirmed: false,
    });
    expect(
      deviceLifecycle({
        permission: 'granted',
        devices: [MIC1_LIVE, MIC2_LIVE],
        selectedDeviceId: 'mic-1',
        trackReadyState: 'live',
        active: true,
      }),
    ).toMatchObject({ phase: 'on', interactive: true, retire: false });

    model.dpMutateRowHealth('mic2', 'ended');
    assertInvariants();
    const mic2Ended: DeviceInventoryRowModel = { ...MIC2_LIVE, readyState: 'ended' };
    expect(isDeviceSelectable(mic2Ended)).toBe(false);
    expect(
      deviceLifecycle({
        permission: 'granted',
        devices: [MIC1_LIVE, mic2Ended],
        selectedDeviceId: 'mic-1',
        active: true,
      }),
    ).toMatchObject({ phase: 'on', interactive: true, retire: false });

    model.dpTrackEnded();
    assertInvariants();
    expect(
      deviceLifecycle({
        permission: 'granted',
        devices: [MIC1_LIVE, mic2Ended],
        selectedDeviceId: 'mic-1',
        trackReadyState: 'ended',
        active: true,
      }),
    ).toMatchObject({ phase: 'stale', interactive: false, retire: true });

    model.dpMutateRowHealth('mic1', 'ended');
    model.dpToggleCapture(true);
    assertInvariants();
    const mic1Ended: DeviceInventoryRowModel = { ...MIC1_LIVE, readyState: 'ended' };
    expect(isPickerSelectionConfirmable([mic1Ended, mic2Ended], { audioinput: 'mic-1' })).toBe(false);
    expect(
      deviceLifecycle({
        permission: 'granted',
        devices: [mic1Ended, mic2Ended],
        selectedDeviceId: 'mic-1',
        active: true,
      }),
    ).toMatchObject({ phase: 'stale', interactive: false, retire: true });

    model.dpRetireSelected();
    model.dpSetHidden(true);
    assertInvariants();
    model.dpSetHidden(false);
    model.dpRequestStop();
    assertInvariants();
    expect(trackConsent({ consent: true, stopped: true })).toEqual({
      enabled: false,
      pending: false,
      teardownConfirmed: false,
    });
    model.dpAckStop();
    assertInvariants();
    expect(trackConsent({ consent: true, stopped: true, stopAcked: true })).toEqual({
      enabled: false,
      pending: false,
      teardownConfirmed: true,
    });

    model.dpProbeStart();
    model.dpProbeResolve('denied', 'live', 'absent');
    model.dpToggleCapture(true);
    assertInvariants();
    expect(deviceLifecycle({ permission: 'denied', devices: [MIC1_LIVE], selectedDeviceId: 'mic-1' })).toMatchObject({
      phase: 'denied',
      interactive: false,
    });
  });

  test('regression: DevicePicker refuses stale/ended/missing selection confirmation and TrackConsent blocks stopAcked re-enable', () => {
    const endedMic: DeviceInventoryRowModel = { ...MIC1_LIVE, readyState: 'ended' };
    const staleMic: DeviceInventoryRowModel = { ...MIC2_LIVE, stale: true };

    expect(isDeviceSelectable(endedMic)).toBe(false);
    expect(isDeviceSelectable(staleMic)).toBe(false);
    expect(isDeviceSelectable(MIC1_LIVE)).toBe(true);

    expect(isPickerSelectionConfirmable([endedMic], { audioinput: 'mic-1' })).toBe(false);
    expect(isPickerSelectionConfirmable([staleMic], { audioinput: 'mic-2' })).toBe(false);
    expect(isPickerSelectionConfirmable([MIC1_LIVE], { audioinput: 'gone-mic' })).toBe(false);
    expect(isPickerSelectionConfirmable([MIC1_LIVE, endedMic], { audioinput: 'mic-1' })).toBe(true);

    const endedHtml = renderToStaticMarkup(
      createElement(DevicePicker, {
        devices: [endedMic],
        selected: { audioinput: 'mic-1' },
        onSelect: () => {},
        onConfirm: () => {},
        onCancel: () => {},
      }),
    );
    expect(endedHtml).toContain('data-confirmable="false"');
    expect(endedHtml).toMatch(/<button[^>]*data-action="confirm"[^>]*disabled/);
    expect(endedHtml).not.toContain('role="button"');

    const healthyHtml = renderToStaticMarkup(
      createElement(DevicePicker, {
        devices: [MIC1_LIVE],
        selected: { audioinput: 'mic-1' },
        onSelect: () => {},
        onConfirm: () => {},
        onCancel: () => {},
      }),
    );
    expect(healthyHtml).toContain('data-confirmable="true"');
    expect(healthyHtml).toContain('role="button"');
    expect(healthyHtml).not.toMatch(/<button[^>]*data-action="confirm"[^>]*disabled/);

    expect(trackConsent({ consent: true, stopAcked: true })).toEqual({
      enabled: false,
      pending: false,
      teardownConfirmed: false,
    });
    expect(renderToStaticMarkup(createElement(TrackConsent, { consent: true, stopAcked: true }))).toContain(
      'data-enabled="false"',
    );
    expect(
      renderToStaticMarkup(
        createElement(DeviceLifecycle, {
          permission: 'granted',
          devices: [endedMic],
          selectedDeviceId: 'mic-1',
          active: true,
        }),
      ),
    ).toContain('data-phase="stale"');

    const emptySelection: DevicePickerSelection = {};
    expect(isPickerSelectionConfirmable([MIC1_LIVE], emptySelection)).toBe(true);
  });
});
