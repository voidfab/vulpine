import { describe, expect, test } from 'bun:test';

import {
  STT_WAKING_WORDS,
  initialWireNotices,
  readWireNotices,
  reduceWireNotices,
  type WireNotices,
} from '../src/index';


const loading = (session_id?: string) => ({ type: 'stt_loading', sttLoading: session_id ? { session_id } : {} });
const ready = (session_id?: string) => ({ type: 'stt_ready', sttReady: session_id ? { session_id } : {} });
const after = <E extends Parameters<typeof reduceWireNotices>[1]>(state: WireNotices, event: E) =>
  reduceWireNotices(state, event, 10);

describe('the recogniser is loading', () => {
  test('stt_loading starts the line and stt_ready ends it', () => {
    const waking = after(initialWireNotices, loading('s-1'));
    expect(readWireNotices(waking, 20).waking).toBe(STT_WAKING_WORDS);
    expect(STT_WAKING_WORDS).toBe('Fox is waking up');
    expect(readWireNotices(after(waking, ready('s-1')), 20).waking).toBeNull();
    expect(readWireNotices(initialWireNotices, 20).waking).toBeNull();
  });

  test('stt_ready with no session id, or the loading one without it, ends it; another session\'s does not', () => {
    const waking = after(initialWireNotices, loading('s-1'));
    expect(readWireNotices(after(waking, ready()), 20).waking).toBeNull();
    expect(readWireNotices(after(waking, ready('s-9')), 20).waking).toBe(STT_WAKING_WORDS);
    const anonymous = after(initialWireNotices, loading());
    expect(readWireNotices(after(anonymous, ready('s-9')), 20).waking).toBeNull();
  });

  test('an stt_error ends it, and the fault still shows', () => {
    const waking = after(initialWireNotices, loading('s-1'));
    const failed = after(waking, { type: 'stt_error', sttError: { reason: 'load_failed', recoverable: false } });
    const reading = readWireNotices(failed, 20);
    expect(reading.waking).toBeNull();
    expect(reading.sttBanner).not.toBeNull();
  });

  test('a new session or a dropped connection ends it; the same session\'s own event does not', () => {
    const waking = after(initialWireNotices, loading('s-1'));
    expect(readWireNotices(after(waking, { type: 'session', sessionId: 's-1' }), 20).waking).toBe(STT_WAKING_WORDS);
    expect(readWireNotices(after(waking, { type: 'session', sessionId: 's-2' }), 20).waking).toBeNull();
    expect(readWireNotices(after(waking, { type: 'disconnected' }), 20).waking).toBeNull();
  });

  test('the recogniser\'s own words prove it is up and end it too', () => {
    const waking = after(initialWireNotices, loading('s-1'));
    expect(readWireNotices(after(waking, { type: 'user_transcript' }), 20).waking).toBeNull();
    expect(readWireNotices(after(waking, { type: 'dictation_partial' }), 20).waking).toBeNull();
  });

  test('other events leave it as it was, and a state built before it reads as not waking', () => {
    const waking = after(initialWireNotices, loading('s-1'));
    expect(after(waking, { type: 'phase' })).toBe(waking);
    expect(after(waking, { type: 'stt_recovered' })).toBe(waking);
    expect(readWireNotices({ sttFault: null, door: null, readEnded: null }, 20).waking).toBeNull();
  });

  test('stt_loading for a new session clears an older session sttFault banner', () => {
    const faulted = after(initialWireNotices, {
      type: 'stt_error',
      sttError: { reason: 'transport_closed', recoverable: false, session_id: 's-1' },
    });
    expect(readWireNotices(faulted, 20).sttBanner).not.toBeNull();

    const nextSession = after(faulted, loading('s-2'));
    const nextReading = readWireNotices(nextSession, 20);
    expect(nextReading.waking).toBe(STT_WAKING_WORDS);
    expect(nextReading.sttBanner).toBeNull();

    const anonFault = after(initialWireNotices, {
      type: 'stt_error',
      sttError: { reason: 'load_failed', recoverable: true },
    });
    const namedAfterAnon = after(anonFault, loading('s-3'));
    expect(readWireNotices(namedAfterAnon, 20).sttBanner).toBeNull();
    expect(readWireNotices(namedAfterAnon, 20).waking).toBe(STT_WAKING_WORDS);

    const sameSession = after(faulted, loading('s-1'));
    expect(readWireNotices(sameSession, 20).sttBanner).not.toBeNull();
    expect(readWireNotices(sameSession, 20).waking).toBe(STT_WAKING_WORDS);

    const anonLoading = after(faulted, loading());
    expect(readWireNotices(anonLoading, 20).sttBanner).not.toBeNull();
    expect(readWireNotices(anonLoading, 20).waking).toBe(STT_WAKING_WORDS);
  });
});
