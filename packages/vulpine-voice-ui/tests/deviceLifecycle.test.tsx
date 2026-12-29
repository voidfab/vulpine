import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  DEVICE_LIFECYCLE_PHASES,
  DeviceLifecycle,
  deviceLifecycle,
  isDeviceLifecyclePhase,
  type DeviceInventoryRowModel,
} from '../src/index';

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), '../src');

const MIC: DeviceInventoryRowModel = {
  deviceId: 'mic-1',
  label: 'Scarlett',
  kind: 'audioinput',
  groupId: 'grp',
};

describe('DEVICE_LIFECYCLE_PHASES', () => {
  test('is the closed seven-phase table', () => {
    expect(DEVICE_LIFECYCLE_PHASES).toEqual([
      'uninitialized',
      'probing',
      'denied',
      'unavailable',
      'stale',
      'off',
      'on',
    ]);
    expect(isDeviceLifecyclePhase('probing')).toBe(true);
    expect(isDeviceLifecyclePhase('initializing')).toBe(false);
  });
});

describe('deviceLifecycle', () => {
  test('starts uninitialized with a loader and no interaction', () => {
    expect(deviceLifecycle()).toEqual({
      phase: 'uninitialized',
      interactive: false,
      loader: true,
      retire: false,
      selected: null,
    });
    expect(deviceLifecycle({ permission: 'notAsked' }).phase).toBe('uninitialized');
  });

  test('probing wins over denied and stale evidence', () => {
    const model = deviceLifecycle({
      probing: true,
      permission: 'denied',
      selectedDeviceId: 'gone',
      devices: [MIC],
    });
    expect(model.phase).toBe('probing');
    expect(model.loader).toBe(true);
    expect(model.interactive).toBe(false);
  });

  test('denied is not unavailable', () => {
    expect(deviceLifecycle({ permission: 'denied' }).phase).toBe('denied');
    expect(deviceLifecycle({ error: 'blocked' }).phase).toBe('denied');
    expect(deviceLifecycle({ error: 'no_microphone' }).phase).toBe('unavailable');
    expect(deviceLifecycle({ error: 'in_use' }).phase).toBe('unavailable');
    expect(deviceLifecycle({ permission: 'granted', devices: [] }).phase).toBe('unavailable');
    expect(deviceLifecycle({ permission: 'denied' }).interactive).toBe(false);
    expect(deviceLifecycle({ error: 'blocked' }).loader).toBe(false);
  });

  test('missing selected id, ended track, or row stale invalidates and retires', () => {
    expect(
      deviceLifecycle({
        permission: 'granted',
        devices: [MIC],
        selectedDeviceId: 'gone',
      }),
    ).toMatchObject({ phase: 'stale', retire: true, selected: null, interactive: false });
    expect(
      deviceLifecycle({
        permission: 'granted',
        devices: [MIC],
        selectedDeviceId: 'mic-1',
        trackReadyState: 'ended',
      }),
    ).toMatchObject({ phase: 'stale', retire: true, selected: MIC });
    expect(
      deviceLifecycle({
        permission: 'granted',
        devices: [{ ...MIC, stale: true }],
        selectedDeviceId: 'mic-1',
        active: true,
      }),
    ).toMatchObject({ phase: 'stale', retire: true });
  });

  test('retires on selected row readyState ended without top-level trackReadyState, ignoring unselected ended rows', () => {
    const endedMic: DeviceInventoryRowModel = { ...MIC, readyState: 'ended' };
    const liveMic: DeviceInventoryRowModel = { ...MIC, readyState: 'live' };
    const otherEndedMic: DeviceInventoryRowModel = {
      ...MIC,
      deviceId: 'mic-2',
      label: 'USB Mic',
      readyState: 'ended',
    };
    expect(
      deviceLifecycle({
        permission: 'granted',
        devices: [endedMic],
        selectedDeviceId: 'mic-1',
        active: true,
      }),
    ).toMatchObject({ phase: 'stale', retire: true, interactive: false, selected: endedMic });
    expect(
      deviceLifecycle({
        permission: 'granted',
        devices: [liveMic, otherEndedMic],
        selectedDeviceId: 'mic-1',
        active: true,
      }),
    ).toMatchObject({ phase: 'on', retire: false, interactive: true, selected: liveMic });
  });

  test('interaction is only off or on; hidden retires without changing phase', () => {
    expect(
      deviceLifecycle({
        permission: 'granted',
        devices: [MIC],
        selectedDeviceId: 'mic-1',
      }),
    ).toMatchObject({ phase: 'off', interactive: true, loader: false, retire: false, selected: MIC });
    expect(
      deviceLifecycle({
        permission: 'granted',
        devices: [MIC],
        selectedDeviceId: 'mic-1',
        active: true,
      }),
    ).toMatchObject({ phase: 'on', interactive: true, loader: false, retire: false });
    expect(
      deviceLifecycle({
        permission: 'granted',
        devices: [MIC],
        selectedDeviceId: 'mic-1',
        active: true,
        hidden: true,
      }),
    ).toMatchObject({ phase: 'on', interactive: true, retire: true });
  });
});

describe('DeviceLifecycle', () => {
  test('exposes phase flags as data without probing media', () => {
    const html = renderToStaticMarkup(
      <DeviceLifecycle permission="granted" devices={[MIC]} selectedDeviceId="mic-1" />,
    );
    expect(html).toContain('data-chrome="device-lifecycle"');
    expect(html).toContain('data-phase="off"');
    expect(html).toContain('data-interactive="true"');
    expect(html).toContain('data-loader="false"');
    expect(html).toContain('data-retire="false"');
    expect(html).toContain('data-selected-id="mic-1"');
    expect(html).not.toContain('getUserMedia');
  });
});

describe('device lifecycle source', () => {
  test('does not own capture, permissions, or document', () => {
    const lifecycle = readFileSync(join(SRC_DIR, 'lifecycle.ts'), 'utf8');
    const chrome = readFileSync(join(SRC_DIR, 'DeviceLifecycle.tsx'), 'utf8');
    for (const src of [lifecycle, chrome]) {
      expect(src).not.toContain('getUserMedia');
      expect(src).not.toContain('permissions.query');
      expect(src).not.toContain('document');
      expect(src).not.toContain('navigator');
      expect(src).not.toContain('wakeLock');
    }
  });
});
