import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';

import { TrackConsent, trackConsent } from '../src/index';

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), '../src');

describe('trackConsent', () => {
  test('pending or withheld consent disables tracks before server ack', () => {
    expect(trackConsent({ consent: true })).toEqual({
      enabled: true,
      pending: false,
      teardownConfirmed: false,
    });
    expect(trackConsent({ consent: true, consentPending: true })).toEqual({
      enabled: false,
      pending: true,
      teardownConfirmed: false,
    });
    expect(trackConsent({ consent: false })).toMatchObject({ enabled: false, pending: false });
  });

  test('stop without ack is not confirmed teardown', () => {
    expect(trackConsent({ consent: false, stopped: true }).teardownConfirmed).toBe(false);
    expect(trackConsent({ stopped: true, stopAcked: true }).teardownConfirmed).toBe(true);
  });
});

describe('TrackConsent', () => {
  test('exposes enabled and pending as data without owning capture', () => {
    const html = renderToStaticMarkup(<TrackConsent consent consentPending />);
    expect(html).toContain('data-chrome="track-consent"');
    expect(html).toContain('data-enabled="false"');
    expect(html).toContain('data-pending="true"');
    expect(html).toContain('data-teardown-confirmed="false"');
  });
});

describe('track consent source', () => {
  test('does not adopt Realtime or getUserMedia', () => {
    const consent = readFileSync(join(SRC_DIR, 'consent.ts'), 'utf8');
    const chrome = readFileSync(join(SRC_DIR, 'TrackConsent.tsx'), 'utf8');
    for (const src of [consent, chrome]) {
      expect(src).not.toContain('getUserMedia');
      expect(src).not.toContain('RTCPeerConnection');
      expect(src).not.toContain('WebRTC');
    }
  });
});
