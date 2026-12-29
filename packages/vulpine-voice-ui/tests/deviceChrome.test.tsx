import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  ClientAgentStatus,
  ConnectControl,
  DeviceInventoryRow,
  MicUnavailableText,
  connectControl,
  deviceErrorFromMedia,
  micUnavailableText,
  sortDevicesByLabel,
  type DeviceInventoryRowModel,
} from '../src/index';

describe('connectControl', () => {
  test('enables connect from disconnected or initialized', () => {
    expect(connectControl('disconnected')).toEqual({
      state: 'disconnected',
      disabled: false,
      loading: false,
      action: 'connect',
    });
    expect(connectControl('initialized')).toEqual({
      state: 'initialized',
      disabled: false,
      loading: false,
      action: 'connect',
    });
  });

  test('enables disconnect from ready; connected is display-only disconnect', () => {
    expect(connectControl('ready')).toEqual({
      state: 'ready',
      disabled: false,
      loading: false,
      action: 'disconnect',
    });
    expect(connectControl('connected')).toEqual({
      state: 'connected',
      disabled: true,
      loading: true,
      action: 'disconnect',
    });
  });

  test('treats connecting and error as loading, never optimistic connected', () => {
    expect(connectControl('connecting').disabled).toBe(true);
    expect(connectControl('connecting').loading).toBe(true);
    expect(connectControl('connecting').action).toBe('connect');
    expect(connectControl('error').action).toBe('connect');
    expect(JSON.stringify(connectControl('connecting'))).not.toContain('"connected"');
  });
});

describe('micUnavailableText', () => {
  test('maps closed DeviceErrorReason values', () => {
    expect(micUnavailableText('blocked')).toBe('Microphone permission blocked');
    expect(micUnavailableText('in_use')).toBe('Microphone in use');
    expect(micUnavailableText('no_microphone')).toBe('No microphone');
    expect(micUnavailableText('not_supported')).toBe('Microphone not supported');
    expect(micUnavailableText('unavailable')).toBe('Microphone unavailable');
  });
});

describe('deviceErrorFromMedia', () => {
  test('maps DOMException names onto closed reasons and ignores mixed copy', () => {
    expect(deviceErrorFromMedia({ name: 'NotAllowedError' })).toBe('blocked');
    expect(deviceErrorFromMedia({ name: 'NotFoundError' })).toBe('no_microphone');
    expect(deviceErrorFromMedia({ name: 'NotReadableError' })).toBe('in_use');
    expect(deviceErrorFromMedia({ name: 'OverconstrainedError' })).toBe('not_supported');
    expect(deviceErrorFromMedia({ name: 'AbortError' })).toBe('unavailable');
    expect(deviceErrorFromMedia(new Error('Gateway is offline; model change was not sent.'))).toBeNull();
    expect(deviceErrorFromMedia('permission denied')).toBeNull();
  });
});

describe('sortDevicesByLabel', () => {
  test('sorts by label then deviceId without enumerating', () => {
    const devices: DeviceInventoryRowModel[] = [
      { deviceId: 'b', label: 'USB Mic', kind: 'audioinput', groupId: 'g2' },
      { deviceId: 'a', label: 'USB Mic', kind: 'audioinput', groupId: 'g1' },
      { deviceId: 'c', label: 'Built-in', kind: 'audioinput', groupId: 'g0' },
    ];
    expect(sortDevicesByLabel(devices).map((row) => row.deviceId)).toEqual(['c', 'a', 'b']);
  });
});

describe('ConnectControl', () => {
  test('renders a disabled loading control while connecting', () => {
    const html = renderToStaticMarkup(
      <ConnectControl state="connecting" onConnect={() => {}} onDisconnect={() => {}} />,
    );
    expect(html).toContain('data-state="connecting"');
    expect(html).toContain('data-loading="true"');
    expect(html).toContain('disabled');
    expect(html).toContain('data-action="connect"');
  });

  test('renders an enabled disconnect control when ready', () => {
    const html = renderToStaticMarkup(
      <ConnectControl state="ready" onConnect={() => {}} onDisconnect={() => {}} />,
    );
    expect(html).toContain('data-action="disconnect"');
    expect(html).not.toContain('disabled');
  });
});

describe('DeviceInventoryRow', () => {
  test('surfaces inventory vocabulary as data attributes', () => {
    const html = renderToStaticMarkup(
      <DeviceInventoryRow
        device={{
          deviceId: 'mic-1',
          label: 'Scarlett',
          kind: 'audioinput',
          groupId: 'grp',
          enabled: true,
          muted: false,
          readyState: 'live',
          supportedConstraints: ['echoCancellation'],
          selected: true,
          stale: false,
        }}
      />,
    );
    expect(html).toContain('Scarlett');
    expect(html).toContain('data-kind="audioinput"');
    expect(html).toContain('data-device-id="mic-1"');
    expect(html).toContain('data-group-id="grp"');
    expect(html).toContain('data-ready-state="live"');
    expect(html).toContain('data-enabled="true"');
    expect(html).toContain('data-muted="false"');
    expect(html).toContain('data-selected="true"');
    expect(html).toContain('echoCancellation');
  });

  test('closes data-kind and data-ready-state against closed allowlists with empty fallback', () => {
    for (const kind of ['audioinput', 'audiooutput', 'videoinput'] as const) {
      for (const readyState of ['live', 'ended'] as const) {
        const html = renderToStaticMarkup(
          <DeviceInventoryRow
            device={{ deviceId: 'd1', label: 'Mic', kind, groupId: 'g', readyState }}
          />,
        );
        expect(html).toContain(`data-kind="${kind}"`);
        expect(html).toContain(`data-ready-state="${readyState}"`);
        expect(html).toContain(`<span data-field="readyState">${readyState}</span>`);
      }
    }
    for (const bad of ['toString', 'constructor', 'audioinput\x1b[31m', 'live\uD800', 'bogus', '', null, undefined]) {
      const html = renderToStaticMarkup(
        Reflect.apply(DeviceInventoryRow, undefined, [
          { device: { deviceId: 'd1', label: 'Mic', kind: bad, groupId: 'g', readyState: bad } },
        ]),
      );
      expect(html).toContain('data-kind=""');
      expect(html).toContain('data-ready-state=""');
      expect(html).toContain('<span data-field="kind"></span>');
      expect(html).not.toContain('data-field="readyState"');
    }
  });
});

describe('ClientAgentStatus', () => {
  test('renders client transport and agent status as two aggregates', () => {
    const html = renderToStaticMarkup(
      <ClientAgentStatus client="connecting" agent="ready" />,
    );
    expect(html).toContain('data-kind="client"');
    expect(html).toContain('data-status="connecting"');
    expect(html).toContain('data-kind="agent"');
    expect(html).toContain('data-status="ready"');
  });

  test('falls back to closed disconnected vocabulary on invalid or adversarial statuses', () => {
    const badInputs: readonly unknown[] = [
      'toString',
      'evil\x1b[31m',
      'bad\uD800status',
      'initialized',
      'error',
      '',
      null,
      undefined,
    ];
    for (const raw of badInputs) {
      const html = renderToStaticMarkup(
        Reflect.apply(ClientAgentStatus, undefined, [{ client: raw === 'initialized' || raw === 'error' ? 'bogus' : raw, agent: raw }]),
      );
      expect(html).toContain('<span data-kind="client" data-status="disconnected">client disconnected</span>');
      expect(html).toContain('<span data-kind="agent" data-status="disconnected">agent disconnected</span>');
    }
    const clientOnly = renderToStaticMarkup(
      <ClientAgentStatus client="initialized" agent="connected" />,
    );
    expect(clientOnly).toContain('<span data-kind="client" data-status="initialized">client initialized</span>');
    expect(clientOnly).toContain('<span data-kind="agent" data-status="connected">agent connected</span>');
    const clientErr = renderToStaticMarkup(
      <ClientAgentStatus client="error" agent="disconnected" />,
    );
    expect(clientErr).toContain('<span data-kind="client" data-status="error">client error</span>');
  });
});

describe('MicUnavailableText', () => {
  test('renders closed-reason copy', () => {
    const html = renderToStaticMarkup(<MicUnavailableText reason="blocked" />);
    expect(html).toContain('Microphone permission blocked');
    expect(html).toContain('data-reason="blocked"');
  });

  test('falls back to closed unavailable data-reason matching copy fallback', () => {
    const badReasons: readonly unknown[] = [
      'toString',
      'constructor',
      'blocked\x1b[31m',
      'in_use\uD800',
      'bogus_reason',
      '',
      null,
      undefined,
    ];
    for (const raw of badReasons) {
      const html = renderToStaticMarkup(
        Reflect.apply(MicUnavailableText, undefined, [{ reason: raw }]),
      );
      expect(html).toContain('data-reason="unavailable"');
      expect(html).toContain('Microphone unavailable');
    }
  });
});
