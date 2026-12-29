import { describe, expect, test } from 'bun:test';
import { personaPortraits } from '../src/portrait/personaPortraits';
import { testDouble } from './dom/harness';

describe('portrait/personaPortraits hardening', () => {
  test('fails closed on non-plain-object module bags and isolates throwing getters', () => {
    expect(personaPortraits(testDouble<Record<string, string>>(null)).size).toBe(0);
    expect(personaPortraits(testDouble<Record<string, string>>(undefined)).size).toBe(0);
    expect(personaPortraits(testDouble<Record<string, string>>(['bad'])).size).toBe(0);

    const poisoned: Record<string, string> = {};
    Object.defineProperty(poisoned, '../../../../catalog/personas/broken/vigil/portrait.png', {
      enumerable: true,
      get() {
        throw new Error('poisoned getter');
      },
    });
    poisoned['../../../../catalog/personas/healthy/vigil/portrait.png'] = '/assets/healthy.png';

    const result = personaPortraits(poisoned);
    expect([...result.entries()]).toEqual([['healthy', '/assets/healthy.png']]);
  });

  test('rejects prototype-polluting persona IDs and leading/trailing whitespace on module keys or URLs', () => {
    const result = personaPortraits({
      '../../../../catalog/personas/__proto__/vigil/portrait.png': '/assets/proto.png',
      '../../../../catalog/personas/constructor/vigil/portrait.png': '/assets/ctor.png',
      '../../../../catalog/personas/prototype/vigil/portrait.png': '/assets/ptype.png',
      ' ../../../../catalog/personas/leading/vigil/portrait.png': '/assets/leading.png',
      '../../../../catalog/personas/nbsp-url/vigil/portrait.png': '\u00a0/assets/nbsp.png',
      '../../../../catalog/personas/trailing-nbsp/vigil/portrait.png': '/assets/nbsp.png\u00a0',
      '../../../../catalog/personas/valid-id/vigil/portrait.png': '/assets/valid.png',
    });
    expect([...result.entries()]).toEqual([['valid-id', '/assets/valid.png']]);
  });

  test('validates data:image payloads for empty bodies, invalid base64, SVG script injection, and size ceiling', () => {
    const result = personaPortraits({
      '../../../../catalog/personas/empty-b64/vigil/portrait.png': 'data:image/png;base64,',
      '../../../../catalog/personas/bad-b64/vigil/portrait.png': 'data:image/png;base64,<script>alert(1)</script>',
      '../../../../catalog/personas/padded-b64/vigil/portrait.png': 'data:image/png;base64,iVBORw0KGgo= ',
      '../../../../catalog/personas/svg-xss/vigil/portrait.png': 'data:image/svg+xml,<svg onload=alert(1)></svg>',
      '../../../../catalog/personas/svg-encoded-xss/vigil/portrait.png': 'data:image/svg+xml,%3Csvg%3E%3Cscript%3Ealert(1)%3C/script%3E%3C/svg%3E',
      '../../../../catalog/personas/huge-data/vigil/portrait.png': `data:image/png;base64,${'A'.repeat(2 * 1024 * 1024 + 8)}`,
      '../../../../catalog/personas/good-b64/vigil/portrait.png': 'data:image/png;base64,iVBORw0KGgo=',
      '../../../../catalog/personas/good-svg/vigil/portrait.png': 'data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22/%3E',
    });
    expect([...result.entries()].sort()).toEqual([
      ['good-b64', 'data:image/png;base64,iVBORw0KGgo='],
      ['good-svg', 'data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22/%3E'],
    ]);
  });
});
