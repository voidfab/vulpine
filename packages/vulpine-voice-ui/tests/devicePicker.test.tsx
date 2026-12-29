import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  DEVICE_PICKER_KINDS,
  DevicePicker,
  devicesByKind,
  type DeviceInventoryRowModel,
} from '../src/index';

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), '../src');

const DEVICES: DeviceInventoryRowModel[] = [
  { deviceId: 'mic', label: 'Mic', kind: 'audioinput', groupId: 'g1' },
  { deviceId: 'cam', label: 'Cam', kind: 'videoinput', groupId: 'g2' },
  { deviceId: 'spk', label: 'Spk', kind: 'audiooutput', groupId: 'g3' },
];

describe('devicesByKind', () => {
  test('partitions into the closed three kind columns', () => {
    expect(DEVICE_PICKER_KINDS).toEqual(['audioinput', 'audiooutput', 'videoinput']);
    const columns = devicesByKind(DEVICES);
    expect(columns.audioinput.map((row) => row.deviceId)).toEqual(['mic']);
    expect(columns.audiooutput.map((row) => row.deviceId)).toEqual(['spk']);
    expect(columns.videoinput.map((row) => row.deviceId)).toEqual(['cam']);
  });
});

describe('DevicePicker', () => {
  test('renders three kind columns plus confirm and cancel without enumerating', () => {
    const html = renderToStaticMarkup(
      <DevicePicker
        devices={DEVICES}
        selected={{ audioinput: 'mic' }}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(html).toContain('data-chrome="device-picker"');
    expect(html).toContain('data-kind="audioinput"');
    expect(html).toContain('data-kind="audiooutput"');
    expect(html).toContain('data-kind="videoinput"');
    expect(html).toContain('data-action="confirm"');
    expect(html).toContain('data-action="cancel"');
    expect(html).toContain('data-selected="true"');
    expect(html).not.toContain('getUserMedia');
    expect(html).not.toContain('enumerateDevices');
  });
});

describe('device picker source', () => {
  test('does not copy media hooks', () => {
    const picker = readFileSync(join(SRC_DIR, 'picker.ts'), 'utf8');
    const chrome = readFileSync(join(SRC_DIR, 'DevicePicker.tsx'), 'utf8');
    for (const src of [picker, chrome]) {
      expect(src).not.toContain('getUserMedia');
      expect(src).not.toContain('enumerateDevices');
      expect(src).not.toContain('useGetDevices');
      expect(src).not.toContain('navigator');
    }
  });
});
