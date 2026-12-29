import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import type { PortraitReading } from '../src/frame/types';
import {
  AVATAR_LOOP_HOLD_MS,
  avatarRequestFor,
  heldRequest,
  requestedClipEntry,
  VIGIL_AVATAR_ACTIONS,
  VIGIL_AVATAR_VOCABULARY,
  VULPI_AVATAR_CLIPS,
} from '../src/portrait/avatarRequest';
import { VULPI_MANIFEST } from '../src/portrait/clipRigLoad';
import { PortraitScreen } from '../src/portrait/PortraitScreen';
import type { VigilRig } from '../src/portrait/rig';


const set = VULPI_MANIFEST.clips!;

describe('the bind declares the vulpi clip rig', () => {
  test('the verbs and v4\'s ten names are the contract example', () => {
    expect([...VIGIL_AVATAR_ACTIONS]).toEqual(['set_expression', 'set_state', 'play_animation', 'clear']);
    expect(VIGIL_AVATAR_VOCABULARY).toEqual({
      set_expression: [],
      play_animation: ['idle', 'thinking', 'roam', 'working', 'sleeping', 'attention', 'notification', 'error', 'juggling', 'affection'],
      presence_draws_tools: true,
    });
  });

  test('every declared name draws a clip on the committed rig (affection is a reaction)', () => {
    for (const name of VULPI_AVATAR_CLIPS) expect(requestedClipEntry(set, name)).not.toBeNull();
    expect(requestedClipEntry(set, 'affection')!.file).toBe('assets/affection.apng');
    expect(requestedClipEntry(set, 'dance')).toBeNull();
    expect(requestedClipEntry(set, 'juggling')!.file).toBe('assets/juggling.apng');
  });
});

describe('an action becomes a request', () => {
  test('set_state maps through the rig, play_animation names a clip, clear drops it', () => {
    expect(avatarRequestFor({ type: 'set_state', state: 'thinking' }, 5)).toEqual({ clip: 'thinking', at: 5 });
    expect(avatarRequestFor({ type: 'set_state', state: 'reacting' }, 5)).toEqual({ clip: 'attention', at: 5 });
    expect(avatarRequestFor({ type: 'set_state', state: 'listening' }, 5)).toEqual({ clip: 'idle', at: 5 });
    expect(avatarRequestFor({ type: 'play_animation', animation: 'error', source: 'llm_directive' }, 7)).toEqual({ clip: 'error', at: 7 });
    expect(avatarRequestFor({ type: 'play_animation', name: 'roam' }, 7)).toEqual({ clip: 'roam', at: 7 });
    expect(avatarRequestFor({ type: 'play_animation', name: 'waking' }, 7)).toBeNull();
    expect(avatarRequestFor({ type: 'clear' }, 7)).toBe('clear');
    expect(avatarRequestFor({ type: 'play_animation', animation: 'dance' }, 7)).toBeNull();
    expect(avatarRequestFor({ type: 'set_expression', expression: 'happy' }, 7)).toBeNull();
  });

  test('a one-shot holds for its own length, a loop for the loop hold', () => {
    const error = { clip: 'error', at: 1_000 };
    expect(heldRequest(set, error, 1_000 + 2_999)?.name).toBe('error');
    expect(heldRequest(set, error, 1_000 + 3_000)).toBeNull();
    const working = { clip: 'working', at: 0 };
    expect(heldRequest(set, working, AVATAR_LOOP_HOLD_MS - 1)?.until).toBe(AVATAR_LOOP_HOLD_MS);
    expect(heldRequest(set, working, AVATAR_LOOP_HOLD_MS)).toBeNull();
    expect(heldRequest(undefined, working, 0)).toBeNull();
    expect(heldRequest(set, null, 0)).toBeNull();
  });
});

describe('the clip portrait draws the request over presence', () => {
  const face = { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png' };
  const rig: VigilRig = { kind: 'clip', manifest: VULPI_MANIFEST, baseUrl: '/vulpi' };
  const reading: PortraitReading = { set: face, name: 'Vulpi', level: 0, active: false, state: 'idle', rig };

  test('a held request names its clip; without one the presence plan draws', () => {
    const asked = renderToStaticMarkup(
      <PortraitScreen reading={{ ...reading, avatar: { clip: 'affection', at: performance.now() } }} role="support" tick={0} reducedMotion={false} />,
    );
    expect(asked).toContain('data-rig-state="affection"');
    const plain = renderToStaticMarkup(<PortraitScreen reading={reading} role="support" tick={0} reducedMotion={false} />);
    expect(plain).toContain('data-rig-state="idle"');
    const spent = renderToStaticMarkup(
      <PortraitScreen reading={{ ...reading, avatar: { clip: 'error', at: performance.now() - 60_000 } }} role="support" tick={0} reducedMotion={false} />,
    );
    expect(spent).not.toContain('data-rig-state="error"');
  });
});
