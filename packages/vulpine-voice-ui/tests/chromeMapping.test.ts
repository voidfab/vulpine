import { describe, expect, test } from 'bun:test';

import { agentRuntimeStatus, clientTransportStatus, phaseLedMode } from '../src/index';

describe('phaseLedMode', () => {
  test('maps session onto the closed LED table', () => {
    expect(phaseLedMode('speaking')).toBe('blinking');
    expect(phaseLedMode('thinking')).toBe('watch');
    expect(phaseLedMode('connecting')).toBe('watch');
    expect(phaseLedMode('listening')).toBe('on');
    expect(phaseLedMode('armed')).toBe('on');
    expect(phaseLedMode('interrupted')).toBe('on');
    expect(phaseLedMode('idle')).toBe('off');
    expect(phaseLedMode('error')).toBe('off');
  });
});

describe('clientTransportStatus', () => {
  test('never paints optimistic connected', () => {
    expect(clientTransportStatus(false, 'connecting')).toBe('connecting');
    expect(clientTransportStatus(true, 'listening')).toBe('ready');
    expect(clientTransportStatus(false, 'error')).toBe('error');
    expect(clientTransportStatus(false, 'idle')).toBe('disconnected');
    expect(JSON.stringify(clientTransportStatus(true, 'connecting'))).not.toContain('"connected"');
  });
});

describe('agentRuntimeStatus', () => {
  test('keeps agent as a second aggregate', () => {
    expect(agentRuntimeStatus(false, 'connecting')).toBe('connecting');
    expect(agentRuntimeStatus(true, 'speaking')).toBe('ready');
    expect(agentRuntimeStatus(false, 'idle')).toBe('disconnected');
  });
});
