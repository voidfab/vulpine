import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { basePaletteForMood, pluginReadingsFromCounts } from '@voidfab/vulpine-voice-client/presentation';

import { frameFor } from '../src/frame/registry';
import { VIGIL_FRAME_IDS, type VigilFrameProps, type PortraitEffect, type PortraitReading, type WorkspaceControls } from '../src/frame/types';
import { PortraitScreen } from '../src/portrait/PortraitScreen';
import { operatorCamera } from '../src/showcase/effects';
import { vigilVoiceChrome } from '../src/voiceChrome';
import { testDouble, testVigilSession } from './dom/harness';


const face = { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png', eyes1: 'blink.png' };
const noop = () => {};
const stream = testDouble<MediaStream>({ id: 'fake-camera', getTracks: () => [], getVideoTracks: () => [] });
const ascii: PortraitEffect = { kind: 'ascii' };

function props(operatorExtra: Pick<PortraitReading, 'feed' | 'effect'>, supportExtra: Pick<PortraitReading, 'effect'> = {}): VigilFrameProps {
  const chrome = vigilVoiceChrome({ session: 'listening', inputLevel: 0.2, outputLevel: 0 });
  const session = testVigilSession({
    phase: 'listening', gatewayMood: 'wry', notice: null, toolActivity: { activity: null, word: null, tone: null }, transcript: [], assistantResponse: '',
    supportCharacter: 'operator', characters: [{ id: 'operator', displayName: 'Operator', speakerName: 'Operator', frequency: '140.85' }],
    inputLevel: 0.2, outputLevel: 0, error: null, connected: true, liveCaption: '', sttStatus: 'showcase', llmModel: 'codex', pendingModel: '',
    availableModels: ['codex'], pttActive: false, showStatus: true, autoMicEnabled: true, sessionId: 's1', diagnostics: [], herdrFocusChallenge: null,
    herdrCommandChallenge: null, decideHerdrFocus: noop, decideHerdrCommand: noop, placeCall: async () => {}, startPushToTalk: async () => {}, stopTalking: noop,
    interrupt: noop, newCall: noop, testCall: noop, toggleStatus: noop, toggleAutoMic: noop, switchCharacter: noop, switchModel: noop,
    clearDiagnostics: noop,
  });
  return {
    session, chrome,
    support: { set: face, name: 'Colonel', level: 0, active: false, state: 'listening', ...supportExtra },
    operator: { set: face, name: 'You', level: 0.2, active: true, state: 'listening', ...operatorExtra },
    frequency: '140.85', dialogLines: [], systemNotice: 'showcase', plugins: pluginReadingsFromCounts(),
    mood: { name: 'wry', palette: basePaletteForMood('wry') }, tick: 0, reducedMotion: false,
    openMemory: noop, openOperations: noop, copyTranscript: noop, openTranscript: noop,
  };
}

const VOID = new Set(['img', 'input', 'br', 'hr', 'meta', 'source', 'col', 'area', 'wbr', 'link', 'embed', 'track']);

function videoAncestors(html: string): string[][] {
  const stack: { tag: string; open: string }[] = [];
  const found: string[][] = [];
  for (const match of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>/g)) {
    const [whole, closing, tag, , selfClosing] = match;
    if (closing) {
      const at = stack.map((entry) => entry.tag).lastIndexOf(tag!);
      if (at >= 0) stack.length = at;
      continue;
    }
    if (tag === 'video') found.push([...stack.map((entry) => entry.open), whole]);
    if (!selfClosing && !VOID.has(tag!)) stack.push({ tag: tag!, open: whole });
  }
  return found;
}

const operatorStation = (tag: string) => tag.includes('data-role="operator"') || /class="portraitPane right/.test(tag);
const supportStation = (tag: string) => tag.includes('data-role="support"') || /class="portraitPane left/.test(tag);

const workspace = (overrides: Partial<WorkspaceControls> = {}): WorkspaceControls => ({
  panels: { assistant: true, user: true }, setPanelVisible: noop, mode: 'screen', setMode: noop, avatarEnabled: false,
  profiles: { assistant: 'Assistant profile fixture', user: 'Your profile fixture' }, ...overrides,
});

describe('the showcase camera sits in the You position', () => {
  test('operatorCamera: nothing until the stream is live; the feed, then the pass over it when ascii is on', () => {
    expect(operatorCamera(null, ascii)).toEqual({});
    expect(operatorCamera(stream, null)).toEqual({ feed: { stream } });
    expect(operatorCamera(stream, ascii)).toEqual({ feed: { stream }, effect: ascii });
  });

  for (const id of VIGIL_FRAME_IDS.filter((id) => id !== 'eros' && id !== 'minimal')) {
    test(`${id}: the video is inside the operator station; the support station keeps the portrait`, () => {
      const html = renderToStaticMarkup(<>{frameFor(id).render(props(operatorCamera(stream, null)))}</>);
      const videos = videoAncestors(html);
      expect(videos).toHaveLength(1);
      expect(videos[0]!.some(operatorStation)).toBe(true);
      expect(videos[0]!.some(supportStation)).toBe(false);
      expect(html).toContain('base.png');
    });
  }

  test('Minimal stays intentionally portraitless even when supplied a camera, effects and an enabled avatar', () => {
    expect(frameFor('minimal').portraits).toBe(false);
    const input = { ...props(operatorCamera(stream, ascii), { effect: ascii }), workspace: workspace({ avatarEnabled: true }) };
    const html = renderToStaticMarkup(<>{frameFor('minimal').render(input)}</>);
    expect(videoAncestors(html)).toHaveLength(0);
    expect(html).not.toContain('portraitScreen');
    expect(html).not.toContain('portraitArt');
    expect(html).not.toContain('portraitEffect');
    expect(html).not.toContain('base.png');
    expect(html).not.toContain('<canvas');
    expect(html).toContain('aria-label="Conversation workspace"');
  });

  test('Eros: an existing feed draws only on Your side; an available assistant face is not an avatar opt-in', () => {
    for (const controls of [undefined, workspace()]) {
      const input = { ...props(operatorCamera(stream, null)), workspace: controls };
      const html = renderToStaticMarkup(<>{frameFor('eros').render(input)}</>);
      const videos = videoAncestors(html);
      expect(videos).toHaveLength(1);
      expect(videos[0]!.some(operatorStation)).toBe(true);
      expect(videos[0]!.some(supportStation)).toBe(false);
      expect(videos[0]!.some((tag) => tag.includes('data-party="user"'))).toBe(true);
      expect(html).not.toContain('data-role="support"');
      expect(html).not.toContain('base.png');
      expect(html).toContain('Avatar not loaded');
      expect(html).toContain('Camera on');
    }
  });

  test('Eros: explicitly enabling the assistant preserves its portrait beside the mirrored operator camera and pass', () => {
    const input = { ...props(operatorCamera(stream, ascii)), workspace: workspace({ avatarEnabled: true }) };
    const html = renderToStaticMarkup(<>{frameFor('eros').render(input)}</>);
    const videos = videoAncestors(html);
    expect(videos).toHaveLength(1);
    expect(videos[0]!.some(operatorStation)).toBe(true);
    expect(videos[0]!.some(supportStation)).toBe(false);
    expect(html).toContain('data-role="support"');
    expect(html).toContain('base.png');
    expect(html).toMatch(/<video[^>]*class="portraitFeed"[^>]*data-mirror="true"/);
    expect(html).toContain('portraitEffect');
    expect(html).not.toContain('Avatar not loaded');
  });

  test('Eros: enabling an assistant avatar never substitutes an operator face for a camera that is off', () => {
    const input = { ...props({}), workspace: workspace({ avatarEnabled: true }) };
    const html = renderToStaticMarkup(<>{frameFor('eros').render(input)}</>);
    expect(videoAncestors(html)).toHaveLength(0);
    expect(html).toContain('data-role="support"');
    expect(html).toContain('base.png');
    expect(html).not.toContain('data-role="operator"');
    expect(html).toContain('Camera off');
  });

  test('Eros: hidden parties do not mount their supplied avatar or camera; the other party remains independent', () => {
    for (const assistant of [false, true]) {
      for (const user of [false, true]) {
        const input = { ...props(operatorCamera(stream, null)), workspace: workspace({ avatarEnabled: true, panels: { assistant, user } }) };
        const html = renderToStaticMarkup(<>{frameFor('eros').render(input)}</>);
        expect(html.includes('data-party="assistant"')).toBe(assistant);
        expect(html.includes('data-party="user"')).toBe(user);
        expect(html.includes('data-role="support"')).toBe(assistant);
        expect(html.includes('base.png')).toBe(assistant);
        expect(html.includes('Assistant profile fixture')).toBe(assistant);
        expect(html.includes('Your profile fixture')).toBe(user);
        const videos = videoAncestors(html);
        expect(videos).toHaveLength(user ? 1 : 0);
        if (user) {
          expect(videos[0]!.some(operatorStation)).toBe(true);
          expect(videos[0]!.some(supportStation)).toBe(false);
        }
      }
    }
  });

  test('no stream: no video anywhere, including both workspace frames', () => {
    for (const id of VIGIL_FRAME_IDS) expect(videoAncestors(renderToStaticMarkup(<>{frameFor(id).render(props({}))}</>))).toHaveLength(0);
  });

  test('the operator portrait with a feed: a muted, mirrored video in place of the art, the pass over it; the support side has none', () => {
    const operator = renderToStaticMarkup(<PortraitScreen reading={props(operatorCamera(stream, ascii)).operator} role="operator" tick={0} reducedMotion={false} />);
    expect(operator).toContain('data-feed="camera"');
    expect(operator).toMatch(/<video[^>]*class="portraitFeed"[^>]*data-mirror="true"/);
    expect(operator).not.toContain('portraitArt');
    expect(operator).toContain('portraitEffect');
    const support = renderToStaticMarkup(<PortraitScreen reading={props({}, { effect: ascii }).support} role="support" tick={0} reducedMotion={false} />);
    expect(support).not.toContain('<video');
    expect(support).toContain('portraitArt');
  });
});
