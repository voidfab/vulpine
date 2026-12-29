import { describe, expect, test } from 'bun:test';

import {
  deriveVoiceChrome,
  describeVoiceChrome,
  phaseLedMode,
  type VoiceChromeRowId,
} from '../src/index';

const ROW_IDS: VoiceChromeRowId[] = [
  'session',
  'presentation',
  'led',
  'input',
  'output',
  'effective',
  'reduced-motion',
  'error',
  'ended',
  'capabilities',
];

describe('describeVoiceChrome', () => {
  test('emits a stable closed row list including LED mode as data', () => {
    const chrome = deriveVoiceChrome({
      session: 'speaking',
      outputLevel: 0.5,
      capabilities: { speech: true },
    });
    const rows = describeVoiceChrome(chrome);
    expect(rows.map((row) => row.id)).toEqual(ROW_IDS);
    expect(rows.find((row) => row.id === 'session')?.value).toBe('speaking');
    expect(rows.find((row) => row.id === 'presentation')?.value).toBe('speaking');
    expect(rows.find((row) => row.id === 'led')?.value).toBe('blinking');
    expect(rows.find((row) => row.id === 'effective')?.value).toBe('0.50');
    expect(rows.find((row) => row.id === 'capabilities')?.value).toBe('speech');
    expect(rows.find((row) => row.id === 'error')?.value).toBe('none');
    expect(rows.find((row) => row.id === 'ended')?.value).toBe('none');
    expect(JSON.parse(JSON.stringify(rows))).toEqual(rows);
  });

  test('never invents connected and maps error endedReason', () => {
    const rows = describeVoiceChrome(
      deriveVoiceChrome({
        session: 'error',
        error: { message: 'gateway lost' },
      }),
    );
    expect(JSON.stringify(rows)).not.toContain('connected');
    expect(rows.find((row) => row.id === 'error')?.value).toBe('gateway lost');
    expect(rows.find((row) => row.id === 'ended')?.value).toBe('error');
    expect(rows.find((row) => row.id === 'led')?.value).toBe('off');
    expect(rows.find((row) => row.id === 'capabilities')?.value).toBe('none');
  });

  test('reports reduced-motion as data and zeros energy', () => {
    const rows = describeVoiceChrome(
      deriveVoiceChrome({
        session: 'listening',
        inputLevel: 0.8,
        prefersReducedMotion: true,
      }),
    );
    expect(rows.find((row) => row.id === 'reduced-motion')?.value).toBe('active');
    expect(rows.find((row) => row.id === 'input')?.value).toBe('0.00');
    expect(rows.find((row) => row.id === 'effective')?.value).toBe('0.00');
    expect(rows.find((row) => row.id === 'led')?.value).toBe('on');
  });
});

describe('phaseLedMode', () => {
  test('lives on the view-model so TUI hosts do not need React', () => {
    expect(phaseLedMode('speaking')).toBe('blinking');
    expect(phaseLedMode('connecting')).toBe('watch');
    expect(phaseLedMode('armed')).toBe('on');
    expect(phaseLedMode('idle')).toBe('off');
  });
});
