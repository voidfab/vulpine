import { describe, expect, test } from 'bun:test';
import { rigReportControl } from '@voidfab/vulpine-voice-client/presentation';

import { clipDraw } from '../src/portrait/ClipPortrait';
import { avatarRequestFor, redeclaredVocabulary, rigAvatarVocabulary, VIGIL_AVATAR_VOCABULARY, VULPI_AVATAR_CLIPS } from '../src/portrait/avatarRequest';
import { VULPI_MANIFEST } from '../src/portrait/clipRigLoad';
import type { ClipSet } from '../src/portrait/manifest';
import { rigReportWire } from '../src/portrait/rig';


const committed = VULPI_MANIFEST.clips!;

function otherFox(): ClipSet {
  const states = /* SAFETY: test fixture narrows runtime value to asserted type */ { ...committed.states } as Record<string, ClipSet['states'][string]>;
  states.pounce = states.attention;
  delete states.juggling;
  return { ...committed, states, reactions: {} };
}

describe('the vocabulary follows the loaded rig (629)', () => {
  test('the committed table re-declares nothing: the bind already declared it', () => {
    expect(redeclaredVocabulary(committed)).toBeNull();
    expect(redeclaredVocabulary(undefined)).toBeNull();
  });

  test('a theme.json with other clip names re-declares them, with the reactor opt-out', () => {
    const vocabulary = redeclaredVocabulary(otherFox())!;
    expect(vocabulary.presence_draws_tools).toBe(true);
    expect(vocabulary.play_animation).toContain('pounce');
    expect(vocabulary.play_animation).not.toContain('juggling');
    expect(vocabulary.play_animation).not.toContain('affection');
  });

  test('a routed name plays only when the rig declared it', () => {
    const names = redeclaredVocabulary(otherFox())!.play_animation;
    expect(avatarRequestFor({ type: 'play_animation', animation: 'pounce' }, 5, names)).toEqual({ clip: 'pounce', at: 5 });
    expect(avatarRequestFor({ type: 'play_animation', animation: 'juggling' }, 5, names)).toBeNull();
    expect(avatarRequestFor({ type: 'play_animation', animation: 'juggling' }, 5)).toEqual({ clip: 'juggling', at: 5 });
    expect(avatarRequestFor({ type: 'play_animation', animation: 'pounce' }, 5)).toBeNull();
  });
});

describe('the clip rig draws tool outcomes itself (586)', () => {
  test('the bind declares presence_draws_tools beside the committed names', () => {
    expect(VIGIL_AVATAR_VOCABULARY).toEqual(rigAvatarVocabulary(VULPI_AVATAR_CLIPS));
    expect(VIGIL_AVATAR_VOCABULARY.presence_draws_tools).toBe(true);
  });
});

describe('the img under the pass is its own decode word (630)', () => {
  test('clipDraw says img_under_pass while the pass waits for frames, and the decoder once they are ready', () => {
    expect(clipDraw('idle', false, null, true)).toEqual({ state: 'idle', decode: 'img_under_pass', decodeMs: null });
    expect(clipDraw('idle', false, null, false)).toEqual({ state: 'idle', decode: 'img', decodeMs: null });
    expect(clipDraw('idle', false, { kind: 'snapshots', decodeMs: 12.4 }, true)).toEqual({ state: 'idle', decode: 'snapshots', decodeMs: 12 });
    expect(clipDraw('idle', true, null, true)).toEqual({ state: 'idle', decode: 'still', decodeMs: null });
  });

  test('the wire carries the word', () => {
    const wire = rigReportWire({ manifestId: 'vulpi v4', kind: 'clip', state: 'idle', decode: 'img_under_pass', decodeMs: null });
    expect(rigReportControl(wire)).toEqual({ type: 'rig_report', kind: 'clip', manifest_id: 'vulpi v4', state: 'idle', decode: 'img_under_pass' });
  });
});
