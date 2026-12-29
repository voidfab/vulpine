import { describe, expect, test } from 'bun:test';

import {
  avatarFaceMap,
  buildAvatarFaceMap,
  operatorFace,
  resolveOperatorFace,
  resolveSupportFace,
  supportFaceFor,
  type FaceSet,
} from '../src/portrait/faces';

const FALLBACK: FaceSet = { base: '/fallback.svg', mouth1: '/fallback.svg', mouth2: '/fallback.svg' };

function untyped<T>(raw: unknown): T {
  return raw as T;
}

describe('portrait/faces: buildAvatarFaceMap, operatorFace, and supportFaceFor', () => {
  test('imports cleanly outside Vite and exposes bounded defaults', () => {
    expect(avatarFaceMap).toBeInstanceOf(Map);
    expect(operatorFace.base.length).toBeGreaterThan(0);
    expect(supportFaceFor('unknown-agent', [])).toBeDefined();
  });

  test('matches uppercase hex face ids case-insensitively and sorts deterministically regardless of entry order', () => {
    const entries: [string, string][] = [
      ['../../../../catalog/agents/vulpi/assets/avatar/vulpi_normal/frame__id_ABCD__mouth_2__composed__03.png', '/m2-late.png'],
      ['../../../../catalog/agents/vulpi/assets/avatar/vulpi_normal/frame__id_ABCD__mouth_2__composed__01.png', '/m2-early.png'],
      ['../../../../catalog/agents/vulpi/assets/avatar/vulpi_normal/frame__id_ABCD__mouth_1__composed__02.png', '/m1-abcd.png'],
      ['../../../../catalog/agents/vulpi/assets/avatar/vulpi_normal/frame__id_ABCD__base__source__01.png', '/base-abcd.png'],
      ['../../../../catalog/agents/vulpi/assets/avatar/vulpi_normal/frame__id_ABCD__eyes_1__composed__04.png', '/e1-abcd.png'],
      ['../../../../catalog/agents/vulpi/assets/avatar/vulpi_normal/frame__id_ffff__base__source__09.png', '/base-ffff.png'],
      ['../../../../catalog/agents/vulpi/assets/avatar/vulpi_normal/frame__id_ffff__mouth_1__composed__09.png', '/m1-ffff.png'],
      ['../../../../catalog/agents/vulpi/assets/avatar/vulpi_normal/frame__id_ffff__mouth_2__composed__09.png', '/m2-ffff.png'],
    ];
    const forward = buildAvatarFaceMap(Object.fromEntries(entries), {});
    const reversed = buildAvatarFaceMap(Object.fromEntries([...entries].reverse()), {});

    const expected: FaceSet = {
      base: '/base-abcd.png',
      mouth1: '/m1-abcd.png',
      mouth2: '/m2-early.png',
      eyes1: '/e1-abcd.png',
      eyes2: undefined,
    };
    expect(forward.get('vulpi')?.get('vulpi_normal')).toEqual(expected);
    expect(reversed.get('vulpi')?.get('vulpi_normal')).toEqual(expected);
  });

  test('rejects unsafe URLs, directory-spoofed tags, incomplete avatars, and hostile inputs', () => {
    const poisoned = {
      '../../../../catalog/agents/vulpi/assets/avatar/vulpi_normal/a__id_aa__base__source__01.png': 'javascript:alert(1)',
      '../../../../catalog/agents/vulpi/assets/avatar/vulpi_normal/b__id_aa__base__source__02.png': '//evil.example/x.png',
      '../../../../catalog/agents/vulpi/assets/avatar/vulpi_normal/c__id_aa__base__source__03.png': ' /leading-space.png',
      '../../../../catalog/agents/vulpi/assets/avatar/vulpi_normal/d__id_aa__base__source__04.png': 'data:image/png;base64,AA==',
      '../../../../catalog/agents/vulpi/assets/avatar/vulpi_normal/e__id_aa__mouth_1__composed__01.png': '/valid-m1.png',
      '../../../../catalog/agents/vulpi/assets/avatar/vulpi_normal/f__id_aa__mouth_2__composed__01.png': '/valid-m2.png',
      '../../../../catalog/agents/ghost/assets/avatar/only_base/a__id_bb__base__source__01.png': '/ghost-base.png',
      '../../../../catalog/agents/spoof/assets/avatar/dir__base__id_cc__/not_a_role.png': '/spoof.png',
    };
    Object.defineProperty(poisoned, '../../../../catalog/agents/vulpi/assets/avatar/vulpi_normal/z__id_aa__eyes_1__composed__01.png', {
      enumerable: true,
      get() {
        throw new Error('poisoned getter');
      },
    });

    const map = buildAvatarFaceMap(poisoned, null);
    expect(map.get('vulpi')?.get('vulpi_normal')).toEqual({
      base: 'data:image/png;base64,AA==',
      mouth1: '/valid-m1.png',
      mouth2: '/valid-m2.png',
      eyes1: undefined,
      eyes2: undefined,
    });
    expect(map.has('ghost')).toBe(false);
    expect(map.has('spoof')).toBe(false);
    expect(buildAvatarFaceMap(null, {}).size).toBe(0);
  });

  test('resolves operator and support faces across trimmed env, operator persona aliases, and malformed lists', () => {
    const opNormal: FaceSet = { base: '/op-n.png', mouth1: '/op-n.png', mouth2: '/op-n.png' };
    const opAlt: FaceSet = { base: '/op-alt.png', mouth1: '/op-alt.png', mouth2: '/op-alt.png' };
    const map = new Map<string, Map<string, FaceSet>>([
      ['operator', new Map([['operator_alt', opAlt], ['operator_normal', opNormal]])],
    ]);

    expect(resolveOperatorFace(map, FALLBACK, '  operator  ')).toEqual(opNormal);
    expect(resolveOperatorFace(map, FALLBACK, '   ')).toEqual(opNormal);
    expect(resolveOperatorFace(map, FALLBACK, 'missing')).toEqual(FALLBACK);

    const characters = [
      untyped<{ id: string; displayName: string; speakerName: string }>(null),
      { id: 'operator', displayName: 'Operator', speakerName: 'Operator', avatar: 'operator_alt' },
    ];
    expect(resolveSupportFace(map, FALLBACK, 'vulpi-operator', characters)).toEqual(opAlt);
    expect(resolveSupportFace(map, FALLBACK, untyped<string>(123), untyped<[]>(null))).toEqual(FALLBACK);
  });
});
