import { describe, expect, test } from 'bun:test';
import { rigReportControl } from '@voidfab/vulpine-voice-client/presentation';

import { clipDraw } from '../src/portrait/ClipPortrait';
import { rigClipNames, VULPI_AVATAR_CLIPS } from '../src/portrait/avatarRequest';
import { VULPI_MANIFEST } from '../src/portrait/clipRigLoad';
import { PORTRAIT_RIG, clipFiles, clipUrl, hasClipQueryOrFragment, rigInputFor, rigReport, rigReportWire, type VigilRig } from '../src/portrait/rig';
import { VIGIL_AVATAR_VOCABULARY } from '../src/portrait/avatarRequest';


const fox: VigilRig = { kind: 'clip', manifest: VULPI_MANIFEST, baseUrl: '/vulpi' };

describe('the declared names are the rig\'s clip states (464)', () => {
  test('vulpi v4 declares its nine states and the affection reaction, in the table\'s order', () => {
    expect([...VULPI_AVATAR_CLIPS]).toEqual(['idle', 'thinking', 'roam', 'working', 'sleeping', 'attention', 'notification', 'error', 'juggling', 'affection']);
    expect(VIGIL_AVATAR_VOCABULARY.play_animation).toEqual([...VULPI_AVATAR_CLIPS]);
    expect(VULPI_AVATAR_CLIPS).not.toContain('waking');
  });

  test('a fallback name is not declared; a reaction sharing a state\'s file is not declared twice', () => {
    const names = rigClipNames(/* SAFETY: test fixture narrows runtime value to asserted type */ {
      states: { idle: { file: 'a/idle.apng', loop: true, durationMs: 1 }, attention: { file: 'a/attention.apng', loop: false, durationMs: 1 } },
      fallbacks: { sweeping: 'idle' },
      reactions: { clickLeft: { file: 'a/wave.apng', loop: false, durationMs: 1 }, double: { file: 'a/attention.apng', loop: false, durationMs: 1 } },
    } as never);
    expect(names).toEqual(['idle', 'attention', 'wave']);
    expect(rigClipNames(undefined)).toEqual([]);
  });
});

describe('the rig row the Admin reads (567)', () => {
  test('a clip under reduced motion is a still; the pass\'s decoder carries its time; else the <img>', () => {
    expect(clipDraw('idle', true, { kind: 'snapshots', decodeMs: 500 })).toEqual({ state: 'idle', decode: 'still', decodeMs: null });
    expect(clipDraw('thinking', false, { kind: 'snapshots', decodeMs: 569.4 })).toEqual({ state: 'thinking', decode: 'snapshots', decodeMs: 569 });
    expect(clipDraw('idle', false, null)).toEqual({ state: 'idle', decode: 'img', decodeMs: null });
  });

  test('the report names the manifest, kind, state and decode, in the wire\'s words', () => {
    const report = rigReport(fox, 'thinking', { decode: 'image-decoder', decodeMs: 340 });
    expect(report).toEqual({ manifestId: 'vulpi v4', kind: 'clip', state: 'thinking', decode: 'image-decoder', decodeMs: 340 });
    expect(rigReportControl(rigReportWire(report))).toEqual({
      type: 'rig_report', kind: 'clip', manifest_id: 'vulpi v4', state: 'thinking', decode: 'image_decoder', decode_ms: 340,
    });
    expect(rigReportControl(rigReportWire(rigReport(PORTRAIT_RIG)))).toEqual({ type: 'rig_report', kind: 'portrait' });
  });
});

describe('rig.ts boundary hardening', () => {
  test('rigInputFor validates closed tool/activity allowlists and blocks prototype leaks and hostile getters', () => {
    const inherited = Object.create({ state: 'thinking', tool: 'error', activity: 'searching' });
    expect(rigInputFor(inherited)).toEqual({ phase: 'idle', activity: null, outcome: null });

    const hostile = {
      get state() { throw new Error('boom'); },
      get tool() { throw new Error('boom'); },
      get activity() { throw new Error('boom'); },
    };
    expect(rigInputFor(/* SAFETY: test fixture passes hostile getter reading */ hostile as never)).toEqual({
      phase: 'idle',
      activity: null,
      outcome: null,
    });

    expect(rigInputFor(/* SAFETY: test fixture passes unknown enum strings */ {
      state: 'thinking\u0007\n',
      tool: '__proto__',
      activity: 'constructor',
    } as never)).toEqual({ phase: 'thinking', activity: null, outcome: null });
  });

  test('clipUrl, hasClipQueryOrFragment, and clipFiles block multi-pass encodings, credentials, triple-slash, and hostile getters', () => {
    expect(hasClipQueryOrFragment('%25253fv=1')).toBe(true);
    expect(hasClipQueryOrFragment('%252523frag')).toBe(true);
    expect(hasClipQueryOrFragment(/* SAFETY: test fixture passes non-string */ null as never)).toBe(true);
    expect(hasClipQueryOrFragment('/clips/assets/idle.apng')).toBe(false);

    for (const badBase of [
      'https://user:pass@vigil.test/clips',
      'https://user@vigil.test/clips',
      'http:///evil.test/clips',
      '%2f%2fevil.test/clips',
      '%256a%2561%2576%2561%2573%2563%2572%2569%2570%2574%253aalert(1)',
      '/clips/%25252e%25252e/secret',
      '/clips/\u2028fox',
    ]) {
      expect(clipUrl(badBase, 'assets/idle.apng')).toBe('');
    }
    for (const badFile of [
      '%25252e%25252e/secret.apng',
      '%256a%2561%2576%2561%2573%2563%2572%2569%2570%2574%253aalert(1)',
      'assets/\u2029idle.apng',
    ]) {
      expect(clipUrl('/clips', badFile)).toBe('');
    }

    const hostileRig = {
      get baseUrl() { throw new Error('boom'); },
      get pictures() { throw new Error('boom'); },
    };
    expect(clipFiles(/* SAFETY: test fixture passes hostile rig */ hostileRig as never, 'assets/idle.apng')).toEqual({
      picture: '',
      decode: '',
    });
    const hostilePics = {
      baseUrl: '/clips',
      pictures: {
        get 'assets/idle.apng'() { throw new Error('boom'); },
      },
    };
    expect(clipFiles(hostilePics, 'assets/idle.apng')).toEqual({
      picture: '/clips/assets/idle.apng',
      decode: '/clips/assets/idle.apng',
    });
  });

  test('rigReport and rigReportWire sanitize display strings, validate closed decode allowlist, clamp timings/memory, and isolate hostile getters', () => {
    const dirtyLive2d = { kind: 'live2d', plan: { name: `fox\n\u202e${'a'.repeat(80)}` } };
    const l2 = rigReport(/* SAFETY: test fixture passes minimal live2d rig */ dirtyLive2d as never, 'rest\u0007\n');
    expect(l2.manifestId?.startsWith('live2d fox ')).toBe(true);
    expect(l2.manifestId?.length).toBeLessThanOrEqual(64);
    expect(l2.state).toBe('rest');
    expect(rigReportControl(rigReportWire(l2))).toEqual({
      type: 'rig_report',
      kind: 'portrait',
      manifest_id: l2.manifestId!,
      state: 'rest',
    });

    const missingNameLive2d = { kind: 'live2d', plan: {} };
    expect(rigReport(/* SAFETY: test fixture omits plan.name */ missingNameLive2d as never).manifestId).toBeNull();

    const badNums = rigReport(fox, 'thinking', /* SAFETY: test fixture passes invalid decode and non-finite metrics */ {
      decode: '__proto__',
      decodeMs: Number.NaN,
      heldBytes: 2 ** 32 + 1,
      scale: 1.5,
    } as never);
    expect(badNums).toEqual({ manifestId: 'vulpi v4', kind: 'clip', state: 'thinking', decode: null, decodeMs: null });

    const negZero = rigReport(fox, 'idle', { decode: 'snapshots', decodeMs: -0, heldBytes: 1024, scale: 0.001 });
    expect(Object.is(negZero.decodeMs, 0)).toBe(true);
    const wire = rigReportWire(negZero);
    expect(wire.heldBytes).toBe(1024);
    expect(wire.scalePct).toBeUndefined();

    const hostile = {
      get kind() { throw new Error('boom'); },
      get manifest() { throw new Error('boom'); },
    };
    expect(rigReport(/* SAFETY: test fixture passes hostile rig */ hostile as never)).toEqual({
      manifestId: null,
      kind: 'portrait',
      state: null,
      decode: null,
      decodeMs: null,
    });
    expect(rigReportWire(/* SAFETY: test fixture passes hostile report */ hostile as never)).toEqual({
      kind: 'portrait',
      manifestId: null,
      state: null,
      decode: null,
      decodeMs: null,
    });
  });
});
