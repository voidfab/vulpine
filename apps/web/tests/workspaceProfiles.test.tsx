import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React from 'react';
import { flushSync } from 'react-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFile } from 'node:fs/promises';
import { pluginReadingsFromCounts } from '@voidfab/vulpine-voice-client/presentation';
import { WorkspaceProfileControls, type WorkspaceProfileControlsProps } from '../src/operations/WorkspaceProfileControls';
import { OperationsPanel, type OperationsPanelProps } from '../src/operations/OperationsPanel';
import type { VigilOptions } from '../src/operations/vigilOptions';
import type { VigilSession } from '../src/session/useVigilSession';
import type { WorkspaceControls } from '../src/frame/types';
import { NO_VOICE_PROFILES } from '../src/session/sessionChoices';
import { vigilVoiceChrome } from '../src/voiceChrome';
import { installDom, waitFor, type Dom } from './dom/harness';
import { inertUiOptions, inertUiSession } from './dom/uiFixtureEvidence';

const noop = () => {};

function session(overrides: Partial<VigilSession> = {}): VigilSession {
  return inertUiSession({
    phase: 'idle', connected: true, error: null, sessionId: 'own-session', linkRow: 'linked',
    supportCharacter: 'operator', characters: [{ id: 'operator', displayName: 'The Operator', speakerName: 'Operator', frequency: '140.85' }],
    llmModel: 'first-model', availableModels: ['first-model', 'second-model'], pendingModel: '',
    observing: null, observeSwitch: null, voiceProfiles: NO_VOICE_PROFILES,
    inputLevel: 0, sttStatus: 'Microphone off', micFault: '', pttActive: false, autoMicEnabled: false,
    micChoice: { deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false }, micDevices: [],
    transcript: [], diagnostics: [], liveSessions: null, render: null, brainContext: null, directVerbs: null,
    switchModel: noop, switchVoice: () => true, requestAvatar: noop, sendAvatar: () => false, avatarSend: null,
    newCall: noop, reconnect: noop, clearDiagnostics: noop, offersControl: () => false,
    ...overrides,
  });
}

function options(overrides: Partial<VigilOptions> = {}): VigilOptions {
  return inertUiOptions(overrides);
}

function profile(overrides: Partial<WorkspaceProfileControlsProps> = {}): WorkspaceProfileControlsProps {
  return { party: 'assistant', options: options(), session: session(), avatar: { enabled: false, load: noop, unload: noop }, openMemory: noop, ...overrides };
}

function settings(workspace?: WorkspaceControls, overrides: Partial<OperationsPanelProps> = {}): OperationsPanelProps {
  return {
    session: session(), options: options(),
    runtime: { gatewayUrl: 'ws://127.0.0.1:9/voice', agent: 'operator', workspace: '', loadout: 'vigil', persona: '', model: '', debugTraces: false, bargeInMinimumLevel: 0.18 },
    chrome: vigilVoiceChrome({ session: 'idle' }), plugins: pluginReadingsFromCounts(),
    frameChoice: 'eros', activeFrame: 'eros', mirror: <div data-heavy-mirror>Do not mount</div>,
    pinnedMood: '', shownMood: 'steady', onPinMood: noop, onChooseFrame: noop,
    onCopyTranscript: noop, onCopyDiagnostics: noop, onClose: noop, workspace,
    ...overrides,
  };
}

function workspace(overrides: Partial<WorkspaceControls> = {}): WorkspaceControls {
  return {
    panels: { assistant: true, user: true }, mode: 'screen', setMode: noop, setPanelVisible: noop, avatarEnabled: false,
    profiles: { assistant: <span data-actual-assistant-controls>Actual assistant controls</span>, user: <span data-actual-user-controls>Actual camera controls</span> },
    ...overrides,
  };
}

function ownedRoots(host: HTMLElement): HTMLElement[] {
  return [host, ...[...host.querySelectorAll<HTMLButtonElement>('.workspaceProfileDisclosure > button[aria-expanded="true"]')]
    .map((trigger) => host.ownerDocument.getElementById(trigger.getAttribute('aria-controls') ?? ''))
    .filter((root): root is HTMLElement => root !== null && !host.contains(root))];
}
function query<T extends Element = Element>(host: HTMLElement, selector: string): T | null {
  return ownedRoots(host).reverse().map((root) => root.querySelector<T>(selector)).find((node) => node !== null) ?? null;
}
const contents = (host: HTMLElement) => ownedRoots(host).map((root) => root.textContent ?? '').join('\n');
const button = (host: HTMLElement, text: string) => {
  const found = ownedRoots(host).reverse().flatMap((root) => [...root.querySelectorAll<HTMLButtonElement>('button')]).find((candidate) => candidate.textContent === text);
  if (!found) throw new Error(`Missing button: ${text}`);
  return found;
};

function inputFor(host: HTMLElement, words: string): HTMLInputElement | HTMLSelectElement {
  const label = ownedRoots(host).reverse().flatMap((root) => [...root.querySelectorAll<HTMLLabelElement>('label')]).find((candidate) => (candidate.querySelector('span')?.textContent ?? candidate.textContent)?.trim() === words);
  if (!label?.htmlFor) throw new Error(`Missing label: ${words}`);
  const field = host.ownerDocument.getElementById(label.htmlFor);
  if (!field || !ownedRoots(host).some((root) => root.contains(field))) throw new Error(`Missing field: ${words}`);
  if (!(field instanceof HTMLInputElement || field instanceof HTMLSelectElement)) throw new Error(`Unexpected field element: ${words}`);
  return field;
}
function checkboxFor(host: HTMLElement, words: string): HTMLInputElement {
  const field = inputFor(host, words);
  if (!(field instanceof HTMLInputElement)) throw new Error(`Expected input for: ${words}`);
  return field;
}
function selectFor(host: HTMLElement, words: string): HTMLSelectElement {
  const field = inputFor(host, words);
  if (!(field instanceof HTMLSelectElement)) throw new Error(`Expected select for: ${words}`);
  return field;
}

describe('workspace profiles use real controls without acquiring resources', () => {
  test('the primary affordances are visible text and mounting is inert, with no duplicate media', () => {
    const calls: string[] = [];
    const opt = options();
    opt.camera.start = () => { calls.push('camera'); };
    opt.camera.refresh = () => { calls.push('enumerate'); };
    const props = profile({ options: opt, avatar: { enabled: false, load: () => calls.push('avatar'), unload: noop } });
    const html = renderToStaticMarkup(<><WorkspaceProfileControls {...props} /><WorkspaceProfileControls {...props} party="user" /></>);
    expect(html).toContain('Model &amp; profile');
    expect(html).toContain('Start camera');
    expect(html).toContain('Camera settings');
    expect(html).toContain('The Operator');
    expect(html).toContain('Avatar unloaded');
    expect(html).toContain('No microphone audio');
    expect(html).not.toMatch(/<(video|canvas|img|audio)\b|PortraitScreen|data-heavy-mirror/);
    expect(calls).toEqual([]);
  });

  test('Eros uses neutral Settings with actual workspace controls; legacy operations stay unchanged', () => {
    const html = renderToStaticMarkup(<OperationsPanel {...settings(workspace())} />);
    expect(html).toContain('aria-label="Settings"');
    expect(html).toContain('paired assistant and camera profiles');
    expect(html).toContain('data-actual-assistant-controls');
    expect(html).toContain('data-actual-user-controls');
    expect(html).not.toContain('data-heavy-mirror');
    expect(html).not.toContain('VULPINE / VIGIL');
    expect(html).not.toContain('without portraits or visual effects');
    for (const activeFrame of ['restored'] as const) {
      expect(renderToStaticMarkup(<OperationsPanel {...settings(undefined, { activeFrame })} />)).toContain('VULPINE / VIGIL');
    }
    const minimal = renderToStaticMarkup(<OperationsPanel {...settings(undefined, { activeFrame: 'minimal', frameChoice: 'minimal' })} />);
    expect(minimal).toContain('without portraits or visual effects');
    expect(minimal).not.toContain('data-actual-assistant-controls');
  });

  test('profile forms use bounded square token-based controls, not popover chrome or fixed tiny type', async () => {
    const css = await readFile(new URL('../src/operations/WorkspaceProfileControls.css', import.meta.url), 'utf8');
    for (const token of ['surface', 'field', 'line', 'text', 'muted', 'accent', 'accent-ink', 'danger', 'ring', 'font', 'mono']) expect(css).toContain(`var(--workspace-${token}`);
    expect(css).toContain('min-height: 44px');
    expect(css).toContain('border-radius: 0');
    expect(css).toContain('overflow: auto');
    expect(css).toContain('minmax(0, 1fr)');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|backdrop-filter|text-transform:\s*uppercase/);
    for (const declaration of css.matchAll(/box-shadow:\s*([^;]+);/g)) expect(declaration[1]?.trim()).toBe('none');
  });
});

describe('workspace profile interactions with stubbed authorities', () => {
  let dom: Dom;
  beforeEach(async () => { dom = await installDom(); });
  afterEach(async () => { await dom.uninstall(); });

  const change = (field: HTMLInputElement | HTMLSelectElement, value: string) => {
    if (field.tagName === 'INPUT') {
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(field, value);
      flushSync(() => field.dispatchEvent(new Event('input', { bubbles: true })));
    } else {
      field.value = value;
      flushSync(() => field.dispatchEvent(new Event('change', { bubbles: true })));
    }
  };
  const key = (target: Element, value: string) => flushSync(() => target.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })));
  const open = async (host: HTMLElement, text = 'Model & profile') => {
    const opener = button(host, text);
    flushSync(() => opener.click());
    await waitFor(() => opener.getAttribute('aria-expanded') === 'true');
    return opener;
  };
  const submit = (host: HTMLElement) => flushSync(() => query(host, 'form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));

  test('select arrows are decorative rather than part of the source or device label', async () => {
    for (const party of ['assistant', 'user'] as const) {
      const page = await dom.render(<WorkspaceProfileControls {...profile({ party })} />);
      await open(page.host, party === 'assistant' ? 'Model & profile' : 'Camera settings');
      const select = inputFor(page.host, party === 'assistant' ? 'Avatar source' : 'Camera device');
      const arrow = select.closest('label')?.querySelector('.workspaceProfileSelectArrow');
      expect(arrow?.getAttribute('aria-hidden')).toBe('true');
      page.unmount();
    }
  });

  test('camera action failures are readable within the owning camera dialog', async () => {
    const opt = options();
    opt.camera.start = () => { throw new Error('Fixture camera unavailable'); };
    const page = await dom.render(<WorkspaceProfileControls {...profile({ party: 'user', options: opt })} />);
    const opener = await open(page.host, 'Camera settings');
    const dialog = dom.document.getElementById(opener.getAttribute('aria-controls')!)!;
    button(dialog, 'Start camera').click();
    await waitFor(() => dialog.querySelector('[role="alert"]')?.textContent === 'Fixture camera unavailable');
    expect(page.host.querySelector('[data-camera-state]')?.getAttribute('data-camera-state')).toBe('off');
    page.unmount();
  });

  test('a viewport profile dialog escapes the narrow party track, owns focus and retains an unapplied source draft', async () => {
    const calls: unknown[] = [];
    const opt = options({ update: (name, value) => { calls.push([name, value]); } });
    const page = await dom.render(<WorkspaceProfileControls {...profile({ options: opt, mode: 'plate' })} />);
    const opener = await open(page.host);
    const panel = dom.document.getElementById(opener.getAttribute('aria-controls')!)!;
    expect(panel?.getAttribute('role')).toBe('dialog');
    expect(panel?.getAttribute('aria-modal')).toBe('true');
    expect(panel?.closest('.workspaceProfileOverlay')?.getAttribute('data-mode')).toBe('plate');
    expect(page.host.contains(panel)).toBe(false);
    expect(dom.document.activeElement?.textContent).toBe('Close');
    change(inputFor(panel, 'Avatar source'), 'clip');
    change(inputFor(panel, 'Clip folder'), '/served/unapplied');
    button(panel, 'Close').click();
    await waitFor(() => dom.document.getElementById(opener.getAttribute('aria-controls')!) === null);
    expect(dom.document.activeElement === opener).toBe(true);
    await open(page.host);
    const reopened = dom.document.getElementById(opener.getAttribute('aria-controls')!)!;
    expect(inputFor(reopened, 'Avatar source').value).toBe('clip');
    expect(inputFor(reopened, 'Clip folder').value).toBe('/served/unapplied');
    expect(calls).toEqual([]);
    key(reopened, 'Escape');
    await waitFor(() => opener.getAttribute('aria-expanded') === 'false');
    expect(dom.document.activeElement === opener).toBe(true);
  });

  test('opening, typing and changing source remain drafts until explicit Load; unload remains explicit', async () => {
    const calls: unknown[] = [];
    const opt = options({ update: (name, value) => { calls.push([name, value]); } });
    const props = profile({ options: opt, avatar: { enabled: false, load: () => calls.push('load'), unload: () => calls.push('unload') } });
    const page = await dom.render(<WorkspaceProfileControls {...props} />);
    await open(page.host);
    change(inputFor(page.host, 'Avatar source'), 'clip');
    change(inputFor(page.host, 'Clip folder'), '/served/fox clips');
    expect(calls).toEqual([]);
    expect(page.host.querySelector('form form') === null).toBe(true);
    submit(page.host);
    expect(calls).toEqual([['portrait', { ...opt.settings.portrait, kind: 'clip', folder: '/served/fox clips' }], 'load']);
    expect(page.host.textContent).toContain('Avatar unloaded');
    page.rerender(<WorkspaceProfileControls {...props} avatar={{ ...props.avatar, enabled: true }} options={{ ...opt, portraitStatus: 'loading the clip folder…' }} />);
    await waitFor(() => page.host.textContent?.includes('loading the clip folder…') === true);
    button(page.host, 'Unload avatar').click();
    expect(calls.at(-1)).toBe('unload');
    page.unmount();
  });

  test('Live2D folders and .model3.json URLs commit once on submit, preserving the inactive folder', async () => {
    const calls: unknown[] = [];
    const opt = options({ update: (name, value) => { calls.push([name, value]); } });
    const page = await dom.render(<WorkspaceProfileControls {...profile({ options: opt, avatar: { enabled: false, load: () => calls.push('load'), unload: noop } })} />);
    await open(page.host);
    change(inputFor(page.host, 'Avatar source'), 'live2d');
    const model = inputFor(page.host, 'Live2D model');
    change(model, 'https://models.example/fox/fox.model3.json');
    expect(calls).toEqual([]);
    submit(page.host);
    expect(calls).toEqual([['portrait', { ...opt.settings.portrait, kind: 'live2d', model: 'https://models.example/fox/fox.model3.json' }], 'load']);
    page.unmount();
  });

  test('unsafe model URLs are refused by the existing parser, without loading or persisting', async () => {
    const calls: unknown[] = [];
    const opt = options({ update: (name) => { calls.push(name); } });
    const page = await dom.render(<WorkspaceProfileControls {...profile({ options: opt, avatar: { enabled: false, load: () => calls.push('load'), unload: noop } })} />);
    await open(page.host);
    for (const source of ['clip', 'live2d']) {
      change(inputFor(page.host, 'Avatar source'), source);
      const field = inputFor(page.host, source === 'clip' ? 'Clip folder' : 'Live2D model');
      for (const target of ['file:///private/model', 'javascript:alert(1)', 'data:application/json,{}']) {
        change(field, target);
        submit(page.host);
        expect(query(page.host, '[role="alert"]')?.textContent).toContain('served');
      }
    }
    expect(calls).toEqual([]);
    page.unmount();
  });

  test('loading and failures come from the real options status, never an invented success', async () => {
    const opt = options();
    opt.settings.portrait.kind = 'live2d';
    const props = profile({ options: { ...opt, portraitStatus: 'Live2D model not found: HTTP 404' }, avatar: { enabled: true, load: noop, unload: noop } });
    const page = await dom.render(<WorkspaceProfileControls {...props} />);
    expect(page.host.textContent).toContain('Live2D model not found: HTTP 404');
    expect(page.host.textContent).not.toContain('loaded successfully');
    page.rerender(<WorkspaceProfileControls {...props} avatar={{ ...props.avatar, enabled: false }} />);
    await waitFor(() => page.host.textContent?.includes('Avatar unloaded') === true);
    expect(page.host.textContent).not.toContain('HTTP 404');
    page.unmount();
  });

  test('assistant persona opens the real Memory picker and brain models use the gateway action', async () => {
    const calls: string[] = [];
    const props = profile({ openMemory: () => calls.push('memory'), session: session({ pendingModel: 'second-model', switchModel: (model) => calls.push(model) }) });
    const page = await dom.render(<WorkspaceProfileControls {...props} />);
    const opener = await open(page.host);
    flushSync(() => button(page.host, 'Change assistant').click());
    expect(opener.getAttribute('aria-expanded')).toBe('false');
    await open(page.host);
    query<HTMLButtonElement>(page.host, '.modelDropdownButton')!.click();
    await waitFor(() => query(page.host, '[role="option"]') !== null);
    button(page.host, 'second-model').click();
    expect(calls).toEqual(['memory', 'second-model']);
    expect(contents(page.host)).toContain('waiting for gateway confirmation');
    page.unmount();
  });

  test('offline and observing profiles disable persona/model mutation, including pending observer binds', async () => {
    for (const state of [{ connected: false }, { observing: 'other' }, { observeSwitch: true as const }]) {
      const calls: string[] = [];
      const page = await dom.render(<WorkspaceProfileControls {...profile({ openMemory: () => calls.push('memory'), session: session({ ...state, switchModel: () => calls.push('model') }) })} />);
      await open(page.host);
      const memory = button(page.host, 'Change assistant');
      expect(memory.disabled).toBe(true);
      memory.click();
      const model = query<HTMLButtonElement>(page.host, '.modelDropdownButton')!;
      expect(model.closest('fieldset:disabled') !== null).toBe(true);
      expect(contents(page.host)).toContain(state.connected === false ? 'Connect' : 'read only');
      expect(calls).toEqual([]);
      page.unmount();
    }
  });

  test('camera startup, cancellation and status are controlled only by existing callbacks', async () => {
    const calls: string[] = [];
    const opt = options();
    opt.camera.start = () => { calls.push('start'); };
    opt.camera.stop = () => { calls.push('stop'); };
    opt.camera.refresh = () => { calls.push('refresh'); };
    const props = profile({ party: 'user', options: opt });
    const page = await dom.render(<WorkspaceProfileControls {...props} />);
    expect(calls).toEqual([]);
    button(page.host, 'Start camera').click();
    expect(calls).toEqual(['start']);
    expect(page.host.textContent).not.toContain('Camera live');
    for (const state of ['starting', 'live'] as const) {
      page.rerender(<WorkspaceProfileControls {...props} options={{ ...opt, camera: { ...opt.camera, state, word: state === 'starting' ? 'starting…' : 'live' } }} />);
      await waitFor(() => page.host.querySelector('[data-camera-state]')?.getAttribute('data-camera-state') === state);
      button(page.host, 'Stop camera').click();
    }
    expect(calls).toEqual(['start', 'stop', 'stop']);
    page.rerender(<WorkspaceProfileControls {...props} options={{ ...opt, camera: { ...opt.camera, state: 'denied', word: 'denied (allow the camera in site settings)' } }} />);
    await waitFor(() => page.host.textContent?.includes('Camera permission needed') === true);
    await open(page.host, 'Camera settings');
    expect(contents(page.host)).toContain('denied (allow the camera in site settings)');
    expect(button(page.host, 'Start camera').disabled).toBe(false);
    page.unmount();
  });

  test('camera devices refresh only on request; explicit iPhone and automatic choices use the existing API', async () => {
    const calls: unknown[] = [];
    const opt = options();
    opt.camera = {
      ...opt.camera, refresh: () => { calls.push('refresh'); }, choose: (choice) => { calls.push(choice); },
      cameras: [{ deviceId: 'built-in', label: 'FaceTime HD Camera', kind: 'videoinput' }, { deviceId: 'phone', label: 'My iPhone Camera', kind: 'videoinput' }],
    };
    const page = await dom.render(<WorkspaceProfileControls {...profile({ party: 'user', options: opt })} />);
    await open(page.host, 'Camera settings');
    const device = inputFor(page.host, 'Camera device');
    device.focus();
    expect(calls).toEqual([]);
    expect(contents(page.host)).toContain('never an iPhone');
    expect(device.textContent).toContain('My iPhone Camera (iPhone, Continuity)');
    button(page.host, 'Refresh cameras').click();
    change(device, 'phone');
    change(device, '');
    expect(calls).toEqual(['refresh', { deviceId: 'phone', deviceLabel: 'My iPhone Camera' }, { deviceId: '', deviceLabel: '' }]);
    page.unmount();
  });

  test('a saved unlisted camera is named truthfully and can be explicitly cleared to automatic', async () => {
    const chosen: unknown[] = [];
    const opt = options();
    opt.camera = { ...opt.camera, choice: { deviceId: 'missing', deviceLabel: 'Desk camera' }, choose: (choice) => chosen.push(choice) };
    const page = await dom.render(<WorkspaceProfileControls {...profile({ party: 'user', options: opt })} />);
    await open(page.host, 'Camera settings');
    const device = selectFor(page.host, 'Camera device');
    expect(device.selectedOptions[0]?.textContent).toContain('Desk camera');
    expect(device.value === '').toBe(false);
    change(device, '');
    expect(chosen).toEqual([{ deviceId: '', deviceLabel: '' }]);
    page.unmount();
  });

  test('callback errors remain readable without fabricating capture or avatar state', async () => {
    const opt = options();
    opt.camera.start = () => { throw new Error('Fixture camera unavailable'); };
    const page = await dom.render(<WorkspaceProfileControls {...profile({ party: 'user', options: opt })} />);
    button(page.host, 'Start camera').click();
    await waitFor(() => page.host.textContent?.includes('Fixture camera unavailable') === true);
    expect(page.host.querySelector('[data-camera-state]')?.getAttribute('data-camera-state')).toBe('off');
    page.unmount();
    const avatar = await dom.render(<WorkspaceProfileControls {...profile({ avatar: { enabled: false, load: () => { throw new Error('Fixture avatar unavailable'); }, unload: noop } })} />);
    await open(avatar.host);
    submit(avatar.host);
    await waitFor(() => contents(avatar.host).includes('Fixture avatar unavailable'));
    expect(avatar.host.textContent).toContain('Avatar unloaded');
    avatar.unmount();
  });

  test('existing emotes, clip actions and ASCII settings remain real local controls', async () => {
    const calls: unknown[] = [];
    const opt = options({
      live2d: { emotes: ['Emote-Smile'], worn: null, wear: (name) => calls.push(['wear', name]) },
      update: (name, value) => { calls.push([name, value]); },
    });
    opt.settings.portrait.kind = 'live2d';
    const props = profile({ options: opt, avatar: { enabled: true, load: noop, unload: noop } });
    const page = await dom.render(<WorkspaceProfileControls {...props} />);
    await open(page.host);
    button(page.host, 'smile').click();
    button(page.host, 'Rest expression').click();
    checkboxFor(page.host, 'ASCII effect').click();
    expect(calls).toEqual([['wear', 'Emote-Smile'], ['wear', null], ['effect', { ...opt.settings.effect, kind: 'ascii' }]]);
    opt.settings.portrait.kind = 'clip';
    page.rerender(<WorkspaceProfileControls {...props} options={{ ...opt, rigNames: ['wave'] }} session={session({ requestAvatar: (action) => calls.push(['local', action]) })} />);
    await waitFor(() => contents(page.host).includes('wave'));
    button(page.host, 'wave').click();
    expect(calls.at(-1)).toEqual(['local', { type: 'play_animation', animation: 'wave' }]);
    page.rerender(<WorkspaceProfileControls {...props} options={{ ...opt, rigNames: ['wave'], clipRoute: true }} session={session({ sendAvatar: (action) => { calls.push(['gateway', action]); return true; } })} />);
    await waitFor(() => checkboxFor(page.host, 'Send clips through the gateway').checked);
    button(page.host, 'wave').click();
    expect(calls.at(-1)).toEqual(['gateway', { type: 'play_animation', animation: 'wave' }]);
    page.unmount();
  });

  test('simultaneous primary/settings instances have unique inputs, and only Load submits', async () => {
    const props = profile();
    const page = await dom.render(<><WorkspaceProfileControls {...props} /><WorkspaceProfileControls {...props} /><WorkspaceProfileControls {...props} party="user" /><WorkspaceProfileControls {...props} party="user" /></>);
    for (const trigger of page.host.querySelectorAll<HTMLButtonElement>('.workspaceProfileDisclosure > button')) {
      flushSync(() => trigger.click());
      await waitFor(() => trigger.getAttribute('aria-expanded') === 'true');
    }
    const roots = ownedRoots(page.host);
    expect(roots.length).toBe(5);
    const fields = roots.flatMap((root) => [...root.querySelectorAll('[id]')]);
    const ids = fields.map((field) => field.id);
    expect(ids.length > 4).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    for (const root of roots) {
      for (const label of root.querySelectorAll<HTMLLabelElement>('label[for]')) expect(fields.filter((field) => field.id === label.htmlFor).length).toBe(1);
      for (const control of root.querySelectorAll<HTMLButtonElement>('button')) expect(control.type).toBe(control.textContent === 'Load avatar' ? 'submit' : 'button');
      expect(root.querySelector('form form') === null).toBe(true);
    }
    page.unmount();
  });

  test('nested Escape closes the model menu, then profile, then Settings, restoring each opener', async () => {
    let closed = 0;
    const props = profile();
    const page = await dom.render(<OperationsPanel {...settings(workspace({ profiles: { assistant: <WorkspaceProfileControls {...props} />, user: null } }), { onClose: () => { closed += 1; } })} />);
    const opener = await open(page.host);
    expect(dom.document.activeElement?.getAttribute('aria-label')).toBe('Close model & profile');
    const trigger = query<HTMLButtonElement>(page.host, '.modelDropdownButton')!;
    trigger.click();
    await waitFor(() => query(page.host, '.modelDropdownSearch') !== null);
    key(query(page.host, '.modelDropdownSearch')!, 'Escape');
    expect(query(page.host, '.modelDropdownMenu') === null).toBe(true);
    expect(dom.document.activeElement === trigger).toBe(true);
    expect(closed).toBe(0);
    key(trigger, 'Escape');
    expect(opener.getAttribute('aria-expanded')).toBe('false');
    expect(dom.document.activeElement === opener).toBe(true);
    expect(closed).toBe(0);
    key(opener, 'Escape');
    expect(closed).toBe(1);
    page.unmount();
  });

  test('Escape from a focused model option dismisses only the picker and restores its trigger', async () => {
    const page = await dom.render(<WorkspaceProfileControls {...profile()} />);
    const opener = await open(page.host);
    query<HTMLButtonElement>(page.host, '.modelDropdownButton')!.click();
    await waitFor(() => query(page.host, '[role="option"]') !== null);
    const option = query<HTMLButtonElement>(page.host, '[role="option"]')!;
    option.focus();
    key(option, 'Escape');
    expect(query(page.host, '.modelDropdownMenu') === null).toBe(true);
    const trigger = query<HTMLButtonElement>(page.host, '.modelDropdownButton')!;
    expect(dom.document.activeElement === trigger).toBe(true);
    expect(opener.getAttribute('aria-expanded')).toBe('true');
    key(trigger, 'Escape');
    expect(dom.document.activeElement === opener).toBe(true);
    expect(opener.getAttribute('aria-expanded')).toBe('false');
    page.unmount();
  });

  test('Eros mode and both independent visibility picks use workspace state, never media callbacks', async () => {
    const calls: unknown[] = [];
    const state = workspace({ setMode: (mode) => calls.push(['mode', mode]), setPanelVisible: (party, visible) => calls.push([party, visible]) });
    const page = await dom.render(<OperationsPanel {...settings(state)} />);
    change(inputFor(page.host, 'Color mode'), 'plate');
    checkboxFor(page.host, 'Show assistant profile').click();
    checkboxFor(page.host, 'Show your camera profile').click();
    expect(calls).toEqual([['mode', 'plate'], ['assistant', false], ['user', false]]);
    expect(page.host.querySelector('[data-actual-assistant-controls]') !== null).toBe(true);
    expect(page.host.querySelector('[data-actual-user-controls]') !== null).toBe(true);
    const style = page.host.querySelector<HTMLSelectElement>('#minimal-settings-style')!;
    expect([...style.options].some((option) => option.value === 'eros')).toBe(true);
    expect([...style.options].some((option) => option.value === 'minimal')).toBe(true);
    page.unmount();
  });

  test('camera profile rejects prototype states, ignores whitespace/ANSI saved choices, and prevents stale async error races', async () => {
    let rejectFirst: (reason?: unknown) => void = noop;
    const firstStart = new Promise<void>((_, reject) => { rejectFirst = reject; });
    const opt = options();
    opt.camera = {
      ...opt.camera,
      state: 'constructor' as VigilOptions['camera']['state'],
      choice: { deviceId: '   ', deviceLabel: '\x1b[31m \u200b' },
      cameras: [
        { deviceId: '', label: '', kind: 'videoinput' },
        { deviceId: '', label: '', kind: 'videoinput' },
      ],
      start: () => firstStart,
      refresh: () => Promise.resolve(),
    };
    const page = await dom.render(<WorkspaceProfileControls {...profile({ party: 'user', options: opt })} />);
    expect(page.host.querySelector('[data-camera-state]')?.textContent).toBe('Camera unavailable');
    await open(page.host, 'Camera settings');
    const device = selectFor(page.host, 'Camera device');
    expect(device.value).toBe('');
    expect(device.textContent).not.toContain('(saved; not listed)');
    button(page.host, 'Start camera').click();
    button(page.host, 'Refresh cameras').click();
    rejectFirst(new Error('stale start failure'));
    await Promise.resolve();
    await Promise.resolve();
    expect(query(page.host, '[role="alert"]')).toBeNull();
    page.unmount();
  });

  test('avatar controls catch async load/unload rejections and isolate throwing action callbacks', async () => {
    const opt = options({
      live2d: { emotes: ['Emote-Wave', 'Emote-Wave'], worn: null, wear: () => { throw new Error('\x1b[31mWear failed'); } },
    });
    opt.settings.portrait.kind = 'live2d';
    const page = await dom.render(<WorkspaceProfileControls {...profile({
      options: opt,
      avatar: {
        enabled: true,
        load: () => Promise.reject(Object.create(null)),
        unload: () => Promise.reject(new Error('\x1b[31mUnload rejected')),
      },
    })} />);
    await open(page.host);
    submit(page.host);
    await waitFor(() => query(page.host, '[role="alert"]')?.textContent === 'Action failed.');
    button(page.host, 'Unload avatar').click();
    await waitFor(() => query(page.host, '[role="alert"]')?.textContent === 'Unload rejected');
    button(page.host, 'wave').click();
    await waitFor(() => query(page.host, '[role="alert"]')?.textContent === 'Wear failed');
    page.unmount();
  });
});
