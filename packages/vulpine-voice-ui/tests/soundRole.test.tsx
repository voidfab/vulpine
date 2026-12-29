import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  SOUND_ROLES,
  SoundCue,
  earcon,
  earconAllowed,
  isSoundRole,
  soundRoleCategory,
} from '../src/index';

describe('SOUND_ROLES', () => {
  test('is the closed 17-role table', () => {
    expect(SOUND_ROLES).toHaveLength(17);
    expect(isSoundRole('notification.error')).toBe(true);
    expect(isSoundRole('notification.alert')).toBe(false);
    expect(soundRoleCategory('notification.error')).toBe('notification');
  });
});

describe('earconAllowed', () => {
  test('inherit follows prefers-reduced-motion; force-off still allows; force-on never does', () => {
    expect(earconAllowed('inherit', false)).toBe(true);
    expect(earconAllowed('inherit', true)).toBe(false);
    expect(earconAllowed('force-off', true)).toBe(true);
    expect(earconAllowed('force-on', false)).toBe(false);
  });
});

describe('earcon', () => {
  test('hero roles default off; other roles honour the reduced-motion gate', () => {
    expect(earcon('hero.complete').allowed).toBe(false);
    expect(earcon('hero.complete', { heroEnabled: true }).allowed).toBe(true);
    expect(earcon('notification.error', { prefersReducedMotion: true }).allowed).toBe(false);
    expect(earcon('interaction.confirm').allowed).toBe(true);
  });
});

describe('SoundCue', () => {
  test('exposes role and allowed as data without playing audio', () => {
    const html = renderToStaticMarkup(<SoundCue role="notification.error" />);
    expect(html).toContain('data-chrome="earcon"');
    expect(html).toContain('data-role="notification.error"');
    expect(html).toContain('data-allowed="true"');
    expect(html).not.toContain('<audio');
  });

  test('closes data-role against SOUND_ROLES with empty fallback and disallowed state', () => {
    for (const bad of ['toString', 'constructor', 'notification.alert', 'hero.complete\x1b[31m', 'interaction.tap\uD800', '', null, undefined]) {
      const html = renderToStaticMarkup(Reflect.apply(SoundCue, undefined, [{ role: bad }]));
      expect(html).toContain('data-role=""');
      expect(html).toContain('data-allowed="false"');
    }
  });
});
