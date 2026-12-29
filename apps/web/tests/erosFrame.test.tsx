import { afterEach, beforeEach, expect, test } from 'bun:test';
import React, { useState } from 'react';
import { basePaletteForMood, initialTurnLog, pluginReadingsFromCounts, reduceTurnLog, type RenderFrame } from '@voidfab/vulpine-voice-client/presentation';
import { ErosFrame } from '../src/frame/ErosFrame';
import type { VigilFrameProps, ParticipantParty, ParticipantVisibility, WorkspaceControls } from '../src/frame/types';
import type { VigilSession } from '../src/session/useVigilSession';
import { MIC_BLOCKED } from '../src/session/actionGate';
import { vigilVoiceChrome } from '../src/voiceChrome';
import { installDom, waitFor, type Dom } from './dom/harness';
import { emptyUiMediaStream, inertUiSession } from './dom/uiFixtureEvidence';

const face = { base: '', mouth1: '', mouth2: '', eyes1: '' };
let dom: Dom;
beforeEach(async () => { dom = await installDom(); });
afterEach(async () => { await dom.uninstall(); });

function fixture(overrides: Partial<VigilSession> = {}, actions: string[] = []): VigilFrameProps {
  const session = inertUiSession({
    connected: true, phase: 'idle', error: null, micFault: '', pttActive: false, autoMicEnabled: false,
    observing: null, observeSwitch: null, transcript: [], turnLog: initialTurnLog, liveCaption: '',
    assistantResponse: '', supportCharacter: 'operator', characters: [],
    wire: { sttBanner: null, micReason: null, read: null, door: null },
    startPushToTalk: async () => { actions.push('talk'); }, stopTalking: () => { actions.push('send voice'); },
    interrupt: () => { actions.push('interrupt'); }, reconnect: () => { actions.push('reconnect'); },
    retryMicrophone: async () => { actions.push('retry microphone'); },
    sendTypedText: (text: string) => { actions.push(`typed:${text}`); return true; }, ...overrides,
  });
  return {
    session, chrome: vigilVoiceChrome({ session: session.phase }), frequency: '140.85', dialogLines: [],
    support: { set: face, name: 'Operator', level: 0, active: false, state: 'idle' },
    operator: { set: face, name: 'You', level: 0, active: false, state: 'idle' },
    plugins: pluginReadingsFromCounts(), mood: { name: 'steady', palette: basePaletteForMood('steady') },
    systemNotice: '', tick: 0, reducedMotion: true,
    openMemory: () => { actions.push('Memory'); }, openOperations: () => { actions.push('Settings'); },
    openTranscript: () => { actions.push('Full log'); }, copyTranscript: () => { actions.push('Copy'); },
  };
}

function button(host: HTMLElement, name: string): HTMLButtonElement {
  const found = [...host.querySelectorAll<HTMLButtonElement>('button')].find((node) => (node.getAttribute('aria-label') ?? node.textContent?.trim()) === name);
  if (!found) throw new Error(`Missing button: ${name}`);
  return found;
}
function party(host: HTMLElement, name: ParticipantParty) { return host.querySelector(`[data-party="${name}"]`); }
function pressEscape(node: HTMLElement) { node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); }
function workspace(overrides: Partial<WorkspaceControls> = {}): WorkspaceControls {
  return { panels: { assistant: true, user: true }, setPanelVisible: () => {}, mode: 'screen', setMode: () => {}, avatarEnabled: false,
    profiles: { assistant: <button type="button">Assistant profile fixture</button>, user: <button type="button">User profile fixture</button> }, ...overrides };
}
function geometry(node: HTMLElement, height: number) {
  Object.defineProperties(node, { scrollHeight: { configurable: true, value: height }, clientHeight: { configurable: true, value: 200 } });
}

function replyLog(text: string) {
  let log = reduceTurnLog(initialTurnLog, { type: 'user_transcript', sessionId: 'eros-fixture', text: 'A real log fixture question', final: true }, 1);
  log = reduceTurnLog(log, { type: 'turn_started', turnId: 'eros-turn', character: 'operator' }, 2);
  return reduceTurnLog(log, { type: 'assistant_delta', turnId: 'eros-turn', delta: text }, 3);
}

test('Eros mounts an honest paired presence stage and one real conversation/composer without starting media', async () => {
  const actions: string[] = [];
  const { host } = await dom.render(<ErosFrame {...fixture({}, actions)} />);
  expect(host.querySelector('.erosFrame') !== null).toBe(true);
  expect(party(host, 'assistant') !== null && party(host, 'user') !== null).toBe(true);
  expect(host.querySelectorAll('[aria-label="Conversation turns"]').length).toBe(1);
  expect(host.querySelectorAll('textarea').length).toBe(1);
  expect(host.querySelector('[role="dialog"], img, video, canvas, [data-phase], [data-voice]') === null).toBe(true);
  expect(host.textContent).toContain('Avatar not loaded');
  expect(host.textContent).toContain('Camera off');
  expect(host.textContent).toContain('Nothing said yet.');
  expect(actions).toEqual([]);
});

test('inactive parties have distinct static placeholder portraits, not loaded avatars or remote imagery', async () => {
  const actions: string[] = [];
  const { host } = await dom.render(<ErosFrame {...fixture({}, actions)} />);
  const portraits = [...host.querySelectorAll<SVGSVGElement>('svg[data-presence-placeholder]')];
  expect(portraits.length).toBe(2);
  expect(portraits.map((node) => node.dataset.presencePlaceholder)).toEqual(['assistant', 'user']);
  for (const node of portraits) {
    expect(node.getAttribute('aria-hidden')).toBe('true');
    expect(node.getAttribute('focusable')).toBe('false');
    expect(node.getAttribute('viewBox')).toBe('0 0 128 128');
    expect(node.querySelector('path') !== null).toBe(true);
    expect(node.querySelector('image, script, foreignObject, animate, animateTransform') === null).toBe(true);
    expect(node.closest('[data-party]')?.getAttribute('data-party')).toBe(node.dataset.presencePlaceholder!);
  }
  const shapes = portraits.map((node) => [...node.querySelectorAll('path')].map((path) => path.getAttribute('d')).join('|'));
  expect(shapes[0] === shapes[1]).toBe(false);
  expect(host.textContent).toContain('Avatar not loaded');
  expect(host.textContent).toContain('Camera off');
  expect(host.querySelector('img, video, canvas, .portraitScreen') === null).toBe(true);
  expect(actions).toEqual([]);
});

test('each local fallback panel hides independently and Panels remains reachable after both disappear', async () => {
  const { host } = await dom.render(<ErosFrame {...fixture()} />);
  const opener = button(host, 'Panels');
  button(host, 'Hide assistant panel').focus();
  button(host, 'Hide assistant panel').click();
  await waitFor(() => party(host, 'assistant') === null);
  expect(party(host, 'user') !== null).toBe(true);
  expect(host.querySelectorAll('[data-presence-placeholder]').length).toBe(1);
  expect(document.activeElement === opener).toBe(true);
  button(host, 'Hide your panel').click();
  await waitFor(() => party(host, 'user') === null);
  expect(host.querySelector('.erosStage') === null).toBe(true);
  expect(host.querySelector('[data-presence-placeholder]') === null).toBe(true);
  expect(host.querySelector('textarea') !== null).toBe(true);
  opener.click();
  await waitFor(() => opener.getAttribute('aria-expanded') === 'true');
  button(host, 'Show both').click();
  await waitFor(() => party(host, 'assistant') !== null && party(host, 'user') !== null);
  expect(host.querySelectorAll('[data-presence-placeholder]').length).toBe(2);
  expect(opener.getAttribute('aria-expanded')).toBe('true');
});

test('Panels supports individual restoration, outside dismissal and Escape focus restoration', async () => {
  const { host } = await dom.render(<ErosFrame {...fixture()} />);
  button(host, 'Hide assistant panel').click();
  await waitFor(() => party(host, 'assistant') === null);
  const opener = button(host, 'Panels');
  opener.click();
  await waitFor(() => opener.getAttribute('aria-expanded') === 'true');
  const assistant = button(host, 'Assistant');
  expect(assistant.getAttribute('aria-pressed')).toBe('false');
  assistant.click();
  await waitFor(() => party(host, 'assistant') !== null);
  expect(assistant.getAttribute('aria-pressed')).toBe('true');
  assistant.focus(); pressEscape(assistant);
  await waitFor(() => opener.getAttribute('aria-expanded') === 'false');
  expect(document.activeElement === opener).toBe(true);
  opener.click();
  await waitFor(() => opener.getAttribute('aria-expanded') === 'true');
  host.querySelector('textarea')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  await waitFor(() => opener.getAttribute('aria-expanded') === 'false');
});

test('pointer-opened Panels dismisses with Escape when macOS leaves focus in the composer, but respects a consumed key', async () => {
  const { host } = await dom.render(<ErosFrame {...fixture()} />);
  const input = host.querySelector('textarea')!;
  const opener = button(host, 'Panels');
  input.focus();
  opener.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await waitFor(() => opener.getAttribute('aria-expanded') === 'true');
  expect(document.activeElement === input).toBe(true);
  const escape = () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  input.addEventListener('keydown', (event) => event.preventDefault(), { once: true });
  escape();
  expect(opener.getAttribute('aria-expanded')).toBe('true');
  escape();
  await waitFor(() => opener.getAttribute('aria-expanded') === 'false');
  expect(document.activeElement === opener).toBe(true);
});

test('controlled visibility stays authoritative and both real profile slots live in their respective panels', async () => {
  const calls: string[] = [];
  const props = fixture();
  const controls = workspace({ setPanelVisible: (name, visible) => { calls.push(`${name}:${visible}`); } });
  const mounted = await dom.render(<ErosFrame {...props} workspace={controls} />);
  expect(party(mounted.host, 'assistant')?.textContent).toContain('Assistant profile fixture');
  expect(party(mounted.host, 'user')?.textContent).toContain('User profile fixture');
  button(mounted.host, 'Hide assistant panel').click();
  expect(calls).toEqual(['assistant:false']);
  expect(party(mounted.host, 'assistant') !== null).toBe(true);
  mounted.rerender(<ErosFrame {...props} workspace={{ ...controls, panels: { assistant: false, user: true } }} />);
  await waitFor(() => party(mounted.host, 'assistant') === null);
  expect(mounted.host.textContent).not.toContain('Assistant profile fixture');
  expect(mounted.host.textContent).toContain('User profile fixture');
});

test('controlled panels can both hide and restore without a second visibility authority', async () => {
  function Controlled() {
    const [panels, setPanels] = useState<ParticipantVisibility>({ assistant: true, user: true });
    return <ErosFrame {...fixture()} workspace={workspace({ panels, setPanelVisible: (name, visible) => setPanels((old) => ({ ...old, [name]: visible })) })} />;
  }
  const { host } = await dom.render(<Controlled />);
  const opener = button(host, 'Panels'); opener.click();
  await waitFor(() => opener.getAttribute('aria-expanded') === 'true');
  button(host, 'Hide both').click();
  await waitFor(() => host.querySelector('.erosStage') === null);
  button(host, 'Your side').click();
  await waitFor(() => party(host, 'user') !== null);
  expect(party(host, 'assistant') === null).toBe(true);
  button(host, 'Show both').click();
  await waitFor(() => party(host, 'assistant') !== null);
});

test('only an explicitly enabled avatar and an existing operator feed mount PortraitScreen', async () => {
  const props = fixture();
  const mounted = await dom.render(<ErosFrame {...props} workspace={workspace()} />);
  expect(mounted.host.querySelector('.portraitScreen') === null).toBe(true);
  expect(mounted.host.querySelectorAll('[data-presence-placeholder]').length).toBe(2);
  mounted.rerender(<ErosFrame {...props} workspace={workspace({ avatarEnabled: true })} />);
  await waitFor(() => mounted.host.querySelector('.portraitScreen[data-role="support"]') !== null);
  expect(mounted.host.querySelector('.portraitScreen[data-role="operator"]') === null).toBe(true);
  expect(mounted.host.querySelector('[data-presence-placeholder="assistant"]') === null).toBe(true);
  expect(mounted.host.querySelector('[data-presence-placeholder="user"]') !== null).toBe(true);
  mounted.rerender(<ErosFrame {...props} operator={{ ...props.operator, feed: { stream: emptyUiMediaStream(dom) } }} workspace={workspace({ avatarEnabled: true })} />);
  await waitFor(() => mounted.host.querySelector('.portraitScreen[data-role="operator"] video') !== null);
  expect(mounted.host.textContent).toContain('Camera on');
  expect(mounted.host.querySelector('[data-presence-placeholder]') === null).toBe(true);
  mounted.rerender(<ErosFrame {...props} workspace={workspace({ avatarEnabled: true, panels: { assistant: false, user: false } })} />);
  await waitFor(() => mounted.host.querySelector('.portraitScreen') === null);
  expect(mounted.host.querySelector('[data-presence-placeholder]') === null).toBe(true);
  mounted.rerender(<ErosFrame {...props} workspace={workspace()} />);
  await waitFor(() => mounted.host.querySelectorAll('[data-presence-placeholder]').length === 2);
});

test('screen/plate mode is controlled when supplied and usable in a standalone fixture', async () => {
  const modes: string[] = [];
  const props = fixture();
  const mounted = await dom.render(<ErosFrame {...props} workspace={workspace({ setMode: (mode) => { modes.push(mode); } })} />);
  button(mounted.host, 'Switch to plate mode').click();
  expect(modes).toEqual(['plate']);
  expect(mounted.host.querySelector('.erosFrame')?.getAttribute('data-mode')).toBe('screen');
  mounted.rerender(<ErosFrame {...props} workspace={workspace({ mode: 'plate' })} />);
  await waitFor(() => mounted.host.querySelector('.erosFrame')?.getAttribute('data-mode') === 'plate');
  const fallback = await dom.render(<ErosFrame {...props} />);
  button(fallback.host, 'Switch to plate mode').click();
  await waitFor(() => fallback.host.querySelector('.erosFrame')?.getAttribute('data-mode') === 'plate');
});

test('session navigation and literal Copy delegate to the existing callbacks', async () => {
  const actions: string[] = [];
  const { host } = await dom.render(<ErosFrame {...fixture({}, actions)} />);
  for (const name of ['Memory', 'Settings', 'Full log', 'Copy']) button(host, name).click();
  expect(actions).toEqual(['Memory', 'Settings', 'Full log', 'Copy']);
  button(host, 'Conversation').click();
  expect(document.activeElement === host.querySelector('[aria-label="Conversation turns"]')).toBe(true);
});

test('the real typed fallback sends through session exactly once even with a microphone permission fault', async () => {
  const actions: string[] = [];
  const { host } = await dom.render(<ErosFrame {...fixture({ micFault: MIC_BLOCKED }, actions)} />);
  const textarea = host.querySelector('textarea')!;
  Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '  Typed fixture question  ');
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  const send = button(host, 'Send message');
  await waitFor(() => !send.disabled);
  send.click(); send.click();
  await waitFor(() => textarea.value === '');
  expect(actions).toEqual(['typed:Typed fixture question']);
  expect(button(host, 'Talk').disabled).toBe(true);
});

test('Talk, Send voice, recovery and read-only behavior reuse the existing dock authority', async () => {
  const actions: string[] = [];
  const props = fixture({}, actions);
  const mounted = await dom.render(<ErosFrame {...props} />);
  button(mounted.host, 'Talk').click();
  await waitFor(() => actions.includes('talk'));
  mounted.rerender(<ErosFrame {...props} session={{ ...props.session, pttActive: true }} />);
  await waitFor(() => mounted.host.textContent?.includes('Send voice') === true);
  button(mounted.host, 'Send voice').click();
  expect(actions).toEqual(['talk', 'send voice']);
  mounted.rerender(<ErosFrame {...props} session={{ ...props.session, connected: false, error: 'Fixture link unavailable' }} />);
  await waitFor(() => mounted.host.textContent?.includes('Offline') === true);
  expect(button(mounted.host, 'Talk').disabled).toBe(true);
  button(mounted.host, 'Reconnect').click();
  expect(actions.at(-1)).toBe('reconnect');
  mounted.rerender(<ErosFrame {...props} session={{ ...props.session, observing: 'fixture-observed', phase: 'speaking', pttActive: true }} />);
  await waitFor(() => mounted.host.querySelector('textarea')?.readOnly === true);
  expect(mounted.host.textContent).toContain('read only');
  for (const node of mounted.host.querySelectorAll<HTMLButtonElement>('[data-action="voice"], [data-action="interrupt"]')) {
    expect(node.disabled).toBe(true); node.click();
  }
  expect(actions).toEqual(['talk', 'send voice', 'reconnect']);
});

test('phase labels remain truthful when the gateway goes offline', async () => {
  const props = fixture({ phase: 'thinking' });
  const mounted = await dom.render(<ErosFrame {...props} />);
  expect(mounted.host.querySelector('.erosConnection')?.textContent).toContain('Thinking');
  mounted.rerender(<ErosFrame {...props} session={{ ...props.session, connected: false }} />);
  await waitFor(() => mounted.host.querySelector('.erosConnection')?.textContent === 'Offline');
  expect(party(mounted.host, 'assistant')?.textContent).not.toContain('Thinking');
});

test('one live visual response has an inline home while older panels stay attached to the real turn log', async () => {
  const current: RenderFrame = { renderId: 'current', kind: 'table.v1', status: 'complete', data: { columns: ['Fixture'], rows: [['Old visual']] }, ttlMs: null, turnId: 'eros-turn' };
  const old = { ...current, renderId: 'old' };
  const log = replyLog('An authoritative reply');
  const props = fixture({ render: current, turnLog: { ...log, turns: log.turns.map((turn) => ({ ...turn, panels: [old, current].map((frame) => ({ renderId: frame.renderId, kind: frame.kind, frame, atMs: 1, updates: 1, expiresAtMs: null, boundBy: 'turn_id' as const })) })) } });
  const { host } = await dom.render(<ErosFrame {...props} panel={<aside data-fixture-panel>Current visual fixture</aside>} />);
  expect(host.querySelectorAll('[data-fixture-panel]').length).toBe(1);
  expect(host.querySelector('[data-fixture-panel]')?.closest('[data-panel-home="rail"]') !== null).toBe(true);
  expect(host.querySelectorAll('.clPanel').length).toBe(1);
  expect(host.textContent).toContain('A real log fixture question');
  expect(host.textContent).toContain('An authoritative reply');
});

test('history reading survives streaming and panel visibility changes, with explicit latest/focus restoration', async () => {
  const props = fixture({ turnLog: replyLog('initial') });
  const mounted = await dom.render(<ErosFrame {...props} />);
  const reader = mounted.host.querySelector<HTMLElement>('[aria-label="Conversation turns"]')!;
  geometry(reader, 1000);
  mounted.rerender(<ErosFrame {...props} session={{ ...props.session, turnLog: replyLog('following') }} />);
  await waitFor(() => mounted.host.textContent?.includes('following') === true);
  expect(reader.scrollTop).toBeGreaterThanOrEqual(800);
  reader.scrollTop = 100; reader.dispatchEvent(new Event('scroll', { bubbles: true }));
  await waitFor(() => mounted.host.textContent?.includes('Reading history') === true);
  button(mounted.host, 'Hide assistant panel').click();
  geometry(reader, 1200);
  mounted.rerender(<ErosFrame {...props} session={{ ...props.session, turnLog: replyLog('more while reading') }} panel={<p>Visual update fixture</p>} />);
  await waitFor(() => mounted.host.textContent?.includes('more while reading') === true);
  expect(reader.scrollTop).toBe(100);
  expect(mounted.host.querySelector('[aria-label="Conversation turns"]') === reader).toBe(true);
  button(mounted.host, 'Jump to latest').click();
  await waitFor(() => mounted.host.querySelector('[data-action="latest"]') === null);
  expect(reader.scrollTop).toBeGreaterThanOrEqual(1000);
  expect(document.activeElement === reader).toBe(true);
});

test('tiny-width layout reserves readable identities and navigation without hiding a live or pending camera stop', async () => {
  const css = await Bun.file(new URL('../src/frame/ErosFrame.css', import.meta.url)).text();
  const narrow = css.match(/@container vigil-screen \(max-width: 359px\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
  expect(narrow.length).toBeGreaterThan(0);
  expect(narrow).toMatch(/\.erosPartyHeading\s*>\s*div\s*\{\s*display:\s*contents/);
  expect(narrow).toMatch(/\.erosPartyHeading h2\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/);
  expect(narrow).toMatch(/aria-label="Conversation"[^}]*flex-grow:\s*1\.35/);
  expect(narrow).toContain('.workspaceProfileStatus:not([data-camera-state="starting"], [data-camera-state="live"])');
  expect(narrow).toMatch(/workspaceProfileDisclosure\s*>\s*button\s*\{[^}]*grid-column:\s*1/);
});

test('the complete Eros skin scopes canonical tokens, workspace aliases and sibling surfaces without legacy chrome', async () => {
  const css = await Bun.file(new URL('../src/frame/ErosFrame.css', import.meta.url)).text();
  for (const token of ['--eros-void: #06070A', '--eros-panel: #0B0C10', '--eros-raised: #12141A', '--eros-accent: #7B3DFF', '--eros-accent-text: #9B6BFF', "'Chakra Petch'", "'JetBrains Mono'"]) expect(css).toContain(token);
  for (const alias of ['bg', 'surface', 'field', 'line', 'text', 'muted', 'accent', 'accent-ink', 'danger', 'ring', 'font', 'mono']) expect(css).toContain(`--workspace-${alias}:`);
  for (const surface of ['.minimalMemoryOverlay', '.minimalTranscriptOverlay', '.minimalSettingsOverlay', '.minimalLoadingOverlay', '.modelDropdownMenu', '.vigilFault', '.renderPanel']) expect(css).toContain(surface);
  expect(css).toContain('.frame-eros[data-mode="plate"]');
  expect(css).toContain('.portraitScan');
  expect(css).toContain('outline-offset: -3px');
  expect(css).toContain('min-height: 44px');
  expect(css).toContain('overflow-y: auto');
  expect(/linear-gradient|radial-gradient|backdrop-filter:\s*blur/.test(css)).toBe(false);
  expect([...css.matchAll(/box-shadow:\s*([^;}]+);/g)].every((match) => match[1].trim() === 'none')).toBe(true);
  expect(css).not.toContain('.frame-minimal');
});
