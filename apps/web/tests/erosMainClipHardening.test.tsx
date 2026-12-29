import { afterEach, describe, expect, test } from 'bun:test';
import React from 'react';
import {
  basePaletteForMood,
  initialRigClock,
  initialTurnLog,
  pluginReadingsFromCounts,
  type RigClock,
} from '@voidfab/vulpine-voice-client/presentation';
import { ErosFrame, erosConnectionState, normalizeWorkspaceMode } from '../src/frame/ErosFrame';
import type { VigilFrameProps, WorkspaceControls } from '../src/frame/types';
import {
  clampRigDelayMs,
  clipDraw,
  clipFrameReader,
  ClipPortrait,
  framesKey,
  framesKeyParts,
  nextRigDeadline,
  prefetchUrls,
  travelStyle,
} from '../src/portrait/ClipPortrait';
import { CLIP_FRAME_SCALE, type ClipFrameSource } from '../src/portrait/clipFrames';
import type { ClipSet } from '../src/portrait/manifest';
import type { VigilRig } from '../src/portrait/rig';
import { vigilVoiceChrome } from '../src/voiceChrome';
import { installDom, testDouble, type Dom } from './dom/harness';
import { loadVigilMainForTest } from './dom/sessionHarness';
import { inertUiSession } from './dom/uiFixtureEvidence';

let dom: Dom | undefined;
afterEach(async () => {
  if (dom) {
    await dom.uninstall();
    dom = undefined;
  }
});

describe('ErosFrame hardening', () => {
  test('erosConnectionState and normalizeWorkspaceMode guard prototype keys and malformed inputs', () => {
    expect(erosConnectionState(false, 'idle', null, 'speaking')).toBe('Offline');
    expect(erosConnectionState(true, 'error', null, 'idle')).toBe('Needs attention');
    expect(erosConnectionState(true, 'idle', 'fault', 'idle')).toBe('Needs attention');
    expect(erosConnectionState(true, 'idle', null, 'toString')).toBe('Ready');
    expect(erosConnectionState(true, 'idle', null, 'constructor')).toBe('Ready');
    expect(erosConnectionState(true, 'idle', null, '__proto__')).toBe('Ready');
    expect(erosConnectionState(true, 'idle', null, 42)).toBe('Ready');
    expect(erosConnectionState(true, 'idle', null, 'asleep')).toBe('Standby');
    expect(normalizeWorkspaceMode('plate')).toBe('plate');
    expect(normalizeWorkspaceMode('screen')).toBe('screen');
    expect(normalizeWorkspaceMode('__proto__')).toBe('screen');
    expect(normalizeWorkspaceMode(null)).toBe('screen');
  });

  test('renders safely with prototype-key presentation, dirty display names, and missing workspace profiles', async () => {
    dom = await installDom();
    const face = { base: '', mouth1: '', mouth2: '', eyes1: '' };
    const session = inertUiSession({
      connected: true,
      phase: 'idle',
      error: null,
      transcript: [],
      turnLog: initialTurnLog,
      wire: { sttBanner: null, micReason: null, read: null, door: null },
    });
    const chrome = {
      ...vigilVoiceChrome({ session: 'idle' }),
      presentation: testDouble<VigilFrameProps['chrome']['presentation']>('toString'),
    };
    const workspace = testDouble<WorkspaceControls>({
      panels: { assistant: true, user: true },
      setPanelVisible: () => {},
      mode: 'unknown-mode',
      setMode: () => {},
      avatarEnabled: false,
      profiles: undefined,
    });
    const props: VigilFrameProps = {
      session,
      chrome,
      frequency: '140.85',
      dialogLines: [],
      support: { set: face, name: '\x1b[31mFox\u202e\nName', level: 0, active: false, state: 'idle' },
      operator: { set: face, name: testDouble<string>(null), level: 0, active: false, state: 'idle' },
      plugins: pluginReadingsFromCounts(),
      mood: { name: 'steady', palette: basePaletteForMood('steady') },
      systemNotice: '',
      tick: 0,
      reducedMotion: true,
      openMemory: () => {},
      openOperations: () => {},
      copyTranscript: () => {},
      openTranscript: () => {},
      workspace,
    };
    const { host } = await dom.render(<ErosFrame {...props} />);
    expect(host.querySelector('.erosFrame')?.getAttribute('data-mode')).toBe('screen');
    expect(host.querySelector('.erosConnection')?.textContent).toBe('Ready');
    expect(host.querySelector('.erosPersona')?.textContent).toBe('Fox Name');
    expect(host.querySelectorAll('.erosProfileFallback')).toHaveLength(2);
  });
});

describe('main.tsx hardening', () => {
  test('tuneStepValue, resolveStationFrequency, and resolveSystemNotice clamp non-finite timings and sanitize inputs', async () => {
    const main = await loadVigilMainForTest();
    expect(main.resolveStationFrequency('\x1b[32m141.12\u202e\n')).toBe('141.12');
    expect(main.resolveStationFrequency('')).toBe('140.85');
    expect(main.resolveStationFrequency(null)).toBe('140.85');

    expect(main.tuneStepValue(140.85, 141.12, -50, 700, '141.12')).toEqual({ text: '140.85', done: false });
    expect(main.tuneStepValue(140.85, 141.12, 350, 700, '141.12')).toEqual({ text: '140.99', done: false });
    expect(main.tuneStepValue(140.85, 141.12, 700, 700, '141.12')).toEqual({ text: '141.12', done: true });
    expect(main.tuneStepValue(140.85, 141.12, Number.NaN, 700, '141.12')).toEqual({ text: '141.12', done: true });
    expect(main.tuneStepValue(Number.NaN, 141.12, 100, 700, '141.12')).toEqual({ text: '141.12', done: true });
    expect(main.tuneStepValue(140.85, 141.12, 100, 0, '141.12')).toEqual({ text: '141.12', done: true });

    const baseVigil = inertUiSession({
      error: null,
      notice: null,
      sttStatus: 'Mic ready',
      wire: { sttBanner: null, micReason: null, read: null, door: null },
      transcript: [
        testDouble<{ speaker: string; text: string; time: string }>(null),
        { speaker: 'system', text: 'System notice', time: '12:00:00' },
        { speaker: 'user', text: 'Hi', time: '12:00:01' },
      ],
    });
    expect(main.resolveSystemNotice({ copyNotice: '', vigil: baseVigil, presentation: 'legacy' })).toBe('System notice');
    expect(main.resolveSystemNotice({ copyNotice: '', vigil: baseVigil, presentation: 'minimal' })).toBe('');
    expect(main.resolveSystemNotice({ copyNotice: 'Copied!', vigil: baseVigil, presentation: 'minimal' })).toBe('Copied!');

    const support = main.buildSupportReading({
      vigil: baseVigil,
      options: testDouble({ supportRig: undefined, supportEffect: undefined, reportRig: undefined }),
      chrome: vigilVoiceChrome({ session: 'idle' }),
      portraits: { support: false, operator: false },
      tuning: true,
    });
    expect(support.state).toBe('tuning');
    const operator = main.buildOperatorReading({
      vigil: { ...baseVigil, error: 'link down' },
      options: testDouble({ operatorFeed: {} }),
      chrome: vigilVoiceChrome({ session: 'idle' }),
      portraits: { support: false, operator: true },
    });
    expect(operator.state).toBe('error');
  });
});

describe('ClipPortrait hardening', () => {
  test('framesKey, clipFrameReader, clipDraw, nextRigDeadline, clampRigDelayMs, travelStyle, and prefetchUrls guard edge values', () => {
    expect(framesKey('https://rig.test/a.apng', Number.NaN)).toBe(`${CLIP_FRAME_SCALE}:cell@https://rig.test/a.apng`);
    expect(framesKey('https://rig.test/a.apng', 2)).toBe(`${CLIP_FRAME_SCALE}:cell@https://rig.test/a.apng`);
    expect(framesKeyParts('no-at-separator')).toEqual({ url: '', scale: CLIP_FRAME_SCALE, composeAtScale: true });
    expect(framesKeyParts('NaN:full@https://rig.test/a.apng')).toEqual({
      url: 'https://rig.test/a.apng',
      scale: CLIP_FRAME_SCALE,
      composeAtScale: false,
    });

    const elapsedSeen: number[] = [];
    const fakeSource = testDouble<ClipFrameSource>({
      plays: 0,
      shown: 3,
      frameAt: (elapsed: number) => {
        elapsedSeen.push(elapsed);
        return testDouble<TexImageSource>({ ok: true });
      },
    });
    clipFrameReader(fakeSource, 500, false, () => 200)();
    clipFrameReader(fakeSource, Number.NaN, false, () => 200)();
    expect(elapsedSeen).toEqual([0, 0]);

    expect(clipDraw('idle', false, { kind: 'snapshots', decodeMs: Number.NaN, heldBytes: Number.POSITIVE_INFINITY, scale: 2 })).toEqual({
      state: 'idle',
      decode: 'snapshots',
      decodeMs: null,
    });
    expect(clipDraw('idle', false, { kind: 'snapshots', decodeMs: 12.6, heldBytes: 1024, scale: 2 })).toEqual({
      state: 'idle',
      decode: 'snapshots',
      decodeMs: 13,
      heldBytes: 1024,
      scale: null,
    });

    const badOneShot: RigClock = { ...initialRigClock, state: 'attention', oneShot: 'attention', oneShotUntil: Number.NaN };
    expect(nextRigDeadline(badOneShot, 1000)).toBe(0);
    expect(nextRigDeadline({ ...initialRigClock, lastChangeAt: Number.POSITIVE_INFINITY }, 1000)).toBe(0);
    expect(clampRigDelayMs(Number.NaN, 100)).toBeNull();
    expect(clampRigDelayMs(0, 100)).toBeNull();
    expect(clampRigDelayMs(1e15, 100)).toBe(2_147_483_647);

    const badTravel: RigClock = {
      ...initialRigClock,
      state: 'roam',
      travel: { from: 0, to: Number.NaN, startedAt: Number.NaN, until: Number.POSITIVE_INFINITY },
    };
    expect(travelStyle(badTravel, Number.NaN)).toEqual({
      stage: { translate: '0% 0', transition: 'translate 0ms linear' },
      mirror: false,
    });
    expect(travelStyle({ ...initialRigClock, x: Number.NaN }, 0)).toEqual({ stage: undefined, mirror: false });

    const protoSet = testDouble<ClipSet>({ states: Object.create({ thinking: { file: 'evil.apng', loop: true } }) });
    expect(prefetchUrls(protoSet, 'https://rig.test', 'idle')).toEqual([]);
  });

  test('ClipStill clamps invalid canvas sides safely', async () => {
    dom = await installDom();
    const rig: Extract<VigilRig, { kind: 'clip' }> = {
      kind: 'clip',
      baseUrl: 'https://rig.invalid',
      manifest: {
        version: 1,
        id: 'still-bounds',
        neutral: 'idle.apng',
        mouths: [],
        canvas: { w: Number.NaN, h: -40 },
        clips: { states: { idle: { file: 'idle.apng', loop: true } }, sleepAfterMs: 0 },
      },
    };
    const { host } = await dom.render(<ClipPortrait rig={rig} reading={{ state: 'idle' }} reducedMotion />);
    const canvas = host.querySelector<HTMLCanvasElement>('canvas.rigClipStill');
    expect(canvas).not.toBeNull();
    expect(canvas?.width).toBe(320);
    expect(canvas?.height).toBe(320);
  });
});
