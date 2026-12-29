import { describe, expect, test } from 'bun:test';
import { wideValue } from '../src/VigilKitChrome';
import { modelWord } from '../src/ModelDropdown';
import {
  MIC_BLOCKED, MIC_GONE, MIC_MISSING, micFaultFrom, micFaultOnDeviceChange, micFaultOnPermission, microphoneApiFault,
  NO_LINK, NO_MIC_API, noLinkLine, NOTHING_TO_SEND, REDIAL, talkBlocked,
} from '../src/session/actionGate';

describe('every press answers when there is no link', () => {
  test('the line names the rule, then what was not sent', () => {
    expect(NO_LINK).toBe('No link: connect first.');
    expect(noLinkLine('call')).toBe('No link: connect first. Call not sent.');
    expect(noLinkLine('interrupt')).toBe('No link: connect first. Interrupt not sent.');
    expect(noLinkLine('test call')).toBe('No link: connect first. Test call not sent.');
  });

  test('NEW SESSION with no link redials and says so; SEND with nothing open says there is nothing to send', () => {
    expect(REDIAL).toStartWith('No link: ');
    expect(REDIAL).toContain('dialing the gateway again');
    expect(NOTHING_TO_SEND).toBe('Nothing to send: the microphone is not open.');
  });
});

describe('push to talk is gated on the link, then the microphone', () => {
  test('no link wins over a microphone fault; a linked page with a fault names the fault; otherwise nothing blocks', () => {
    expect(talkBlocked(false, '')).toBe(NO_LINK);
    expect(talkBlocked(false, MIC_BLOCKED)).toBe(NO_LINK);
    expect(talkBlocked(true, MIC_BLOCKED)).toBe(MIC_BLOCKED);
    expect(talkBlocked(true, '')).toBe('');
  });

  test('a failed start leaves a fault only for a denial, a missing device or a chosen input that is gone', () => {
    expect(micFaultFrom('NotAllowedError')).toBe(MIC_BLOCKED);
    expect(micFaultFrom('SecurityError')).toBe(MIC_BLOCKED);
    expect(micFaultFrom('NotFoundError')).toBe(MIC_MISSING);
    expect(micFaultFrom('OverconstrainedError')).toBe(MIC_GONE);
    for (const other of ['NotReadableError', 'AbortError', 'Error', 'TypeError', undefined]) expect(micFaultFrom(other)).toBe('');
  });

  test('the browser permission blocks on denied and lifts only a block on granted or prompt', () => {
    expect(micFaultOnPermission('denied', '')).toBe(MIC_BLOCKED);
    expect(micFaultOnPermission('granted', MIC_BLOCKED)).toBe('');
    expect(micFaultOnPermission('prompt', MIC_BLOCKED)).toBe('');
    expect(micFaultOnPermission('granted', MIC_MISSING)).toBe(MIC_MISSING);
    expect(micFaultOnPermission('prompt', '')).toBe('');
  });

  test('an input that appears or goes lifts a missing or gone device, never a denial', () => {
    expect(micFaultOnDeviceChange(MIC_MISSING)).toBe('');
    expect(micFaultOnDeviceChange(MIC_GONE)).toBe('');
    expect(micFaultOnDeviceChange(MIC_BLOCKED)).toBe(MIC_BLOCKED);
    expect(micFaultOnDeviceChange('')).toBe('');
  });

  test('a page with no getUserMedia (plain http on a LAN address) can never open the microphone', () => {
    expect(microphoneApiFault(undefined)).toBe(NO_MIC_API);
    expect(microphoneApiFault({})).toBe(NO_MIC_API);
    expect(microphoneApiFault({ getUserMedia: async () => null })).toBe('');
    expect(NO_MIC_API).toContain('https');
  });
});

describe('the grid and the model word', () => {
  test('a value longer than one grid cell holds is wide', () => {
    expect(wideValue('offline')).toBe(false);
    expect(wideValue('catalog/agents/operator')).toBe(false);
    expect(wideValue('Rust Voice Gateway mic streaming')).toBe(true);
    expect(wideValue('x'.repeat(24))).toBe(false);
    expect(wideValue('x'.repeat(25))).toBe(true);
  });

  test('one word for the model while the gateway names none', () => {
    expect(modelWord('')).toBe('gateway default');
    expect(modelWord(null)).toBe('gateway default');
    expect(modelWord(undefined)).toBe('gateway default');
    expect(modelWord('codex')).toBe('codex');
  });
});
