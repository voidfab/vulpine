import { describe, expect, test } from 'bun:test';

import { PAGE_KIND, isSttErrorMessage, pageSpecOf, sttFaultBanner, sttFaultFrom, type PageSpec, type SttFault } from '../src/index';

describe('the page kind and its spec', () => {
  test('PAGE_KIND names page.v1 and a spec of that shape reads back whole', () => {
    expect(PAGE_KIND).toBe('page.v1');
    const spec: PageSpec = { name: 'retro-weather', title: 'Retro weather', summary: 'Retro weather, a web page.', url: 'https://weather.com/retro/' };
    expect(pageSpecOf(spec)).toEqual(spec);
  });
});

describe('the STT fault words', () => {
  test('a fault is built from the wire, said, and an stt_error message is known as one', () => {
    const fault: SttFault = sttFaultFrom({ reason: 'transport_closed', recoverable: true, session_id: 's1' }, 5);
    expect(fault).toEqual({ reason: 'transport_closed', recoverable: true, sessionId: 's1', atMs: 5 });
    expect(sttFaultBanner(fault, 'my client')).toContain('the recogniser closed');
    expect(isSttErrorMessage('stt_error: transport_closed')).toBe(true);
    expect(isSttErrorMessage(' stt_error ')).toBe(true);
    expect(isSttErrorMessage('brain_timeout: slow')).toBe(false);
  });
});
