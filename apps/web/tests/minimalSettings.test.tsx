import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { flushSync } from 'react-dom';
import { readFile } from 'node:fs/promises';
import { renderToStaticMarkup } from 'react-dom/server';
import { pluginReadingsFromCounts } from '@voidfab/vulpine-voice-client/presentation';
import { MinimalSettingsPanel } from '../src/operations/MinimalSettingsPanel';
import { OperationsPanel, type OperationsPanelProps } from '../src/operations/OperationsPanel';
import type { VigilOptions } from '../src/operations/vigilOptions';
import type { VigilSession } from '../src/session/useVigilSession';
import { MIC_BLOCKED, NO_MIC_API } from '../src/session/actionGate';
import { NO_VOICE_PROFILES } from '../src/session/sessionChoices';
import { vigilVoiceChrome } from '../src/voiceChrome';
import { installDom, waitFor, type Dom } from './dom/harness';
import { flushUiFixture, inertUiOptions, inertUiSession } from './dom/uiFixtureEvidence';
import { findMinimalInterruptButton } from './minimalProbeReadout';

const noop = () => {};
const runtime = { gatewayUrl: 'ws://127.0.0.1:9/voice', agent: 'operator', workspace: '', loadout: 'vigil', persona: '', model: '', debugTraces: false, bargeInMinimumLevel: 0.18 };
const voiceProfiles: VigilSession['voiceProfiles'] = {
  ...NO_VOICE_PROFILES,
  currentPersona: 'operator', currentVoice: 'warm', currentVoiceLabel: 'Warm', voiceSource: 'persona default',
  personas: [{ id: 'operator', displayName: 'Operator', voices: [{ id: 'warm', label: 'Warm' }, { id: 'dry', label: 'Dry' }] }],
};

function session(overrides: Partial<VigilSession> = {}): VigilSession {
  return inertUiSession({
    phase: 'idle', connected: true, error: null, sessionId: 'own-session', linkRow: 'linked',
    supportCharacter: 'operator', characters: [{ id: 'operator', displayName: 'The Operator', speakerName: 'Operator', frequency: '140.85' }],
    transcript: [], diagnostics: [], inputLevel: 0.25, sttStatus: 'Microphone off', micFault: '', pttActive: false, autoMicEnabled: false,
    micChoice: { deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false },
    micDevices: [{ deviceId: 'desk', label: 'Desk microphone', kind: 'audioinput' }],
    llmModel: 'first-model', availableModels: ['first-model', 'second-model'], pendingModel: '',
    voiceProfiles, observeSwitch: null, observing: null, room: 'office', liveSessions: null, render: null, brainContext: null, directVerbs: null,
    startPushToTalk: async () => {}, stopTalking: noop, retryMicrophone: async () => {}, toggleAutoMic: noop, interrupt: noop, testCall: noop,
    chooseMic: noop, refreshMicDevices: async () => {}, newCall: noop, reconnect: noop, switchModel: noop, switchVoice: () => true,
    clearDiagnostics: noop, offersControl: () => false, listSessions: () => true, showRender: noop, dismissRender: noop,
    ...overrides,
  });
}

function options(overrides: Partial<VigilOptions> = {}): VigilOptions {
  return inertUiOptions(overrides);
}

function props(overrides: Partial<OperationsPanelProps> = {}): OperationsPanelProps {
  return {
    session: session(), runtime, chrome: vigilVoiceChrome({ session: 'idle' }), plugins: pluginReadingsFromCounts(),
    mirror: <div data-test-mirror>Must not render</div>, frameChoice: 'auto', activeFrame: 'minimal', onChooseFrame: noop,
    pinnedMood: '', shownMood: 'steady', onPinMood: noop, onCopyTranscript: noop, onCopyDiagnostics: noop, onClose: noop,
    ...overrides,
  };
}

const markup = (overrides: Partial<OperationsPanelProps> = {}) => renderToStaticMarkup(<MinimalSettingsPanel {...props(overrides)} />);

describe('Minimal Settings is its own plain interface', () => {
  test('the real settings entrypoint dispatches Minimal without changing explicit legacy menus', () => {
    const minimal = renderToStaticMarkup(<OperationsPanel {...props()} />);
    expect(minimal).toContain('aria-label="Settings"');
    expect(minimal).not.toContain('VULPINE / VIGIL');
    expect(minimal).not.toContain('opsWorkbench');
    for (const activeFrame of ['restored'] as const) {
      const legacy = renderToStaticMarkup(<OperationsPanel {...props({ activeFrame })} />);
      expect(legacy).toContain('VULPINE / VIGIL');
      expect(legacy).not.toContain('minimalSettingsOverlay');
    }
  });

  test('an unconfigured workspace reads as the gateway default in both runtime grids', () => {
    const row = /<dt>Workspace<\/dt><dd[^>]*>gateway default<\/dd>/;
    expect(markup()).toMatch(row);
    const legacy = renderToStaticMarkup(<OperationsPanel {...props({ activeFrame: 'restored', initialTab: 'diagnostics' })} />);
    expect(legacy).toMatch(row);
    for (const html of [markup(), legacy]) expect(html).not.toContain('catalog/agents/');
    expect(markup({ runtime: { ...runtime, workspace: '/srv/agents/operator' } })).toMatch(/<dt>Workspace<\/dt><dd[^>]*>\/srv\/agents\/operator<\/dd>/);
  });

  test('Settings has four clear tabs, no old workbench, portrait, task numbers or branded heading', () => {
    const html = markup();
    expect(html).toContain('aria-label="Settings"');
    expect(html).toContain('<h2>Settings</h2>');
    for (const label of ['Appearance', 'Voice', 'Session', 'Advanced']) expect(html).toContain(`aria-label="${label}"`);
    for (const forbidden of ['VULPINE / VIGIL', 'opsWorkbench', 'dressingRoom', 'operationsModal', 'opsTabIndex', 'data-test-mirror', 'frameTiles']) expect(html).not.toContain(forbidden);
    expect(html).toContain('class="minimalSettingsOverlay"');
  });

  test('each supported initial tab is selected while all panes remain mounted', () => {
    for (const tab of ['look', 'voice', 'session', 'diagnostics'] as const) {
      const html = markup({ initialTab: tab });
      expect(html).toMatch(new RegExp(`id="ops-tab-${tab}"[^>]+aria-selected="true"`));
      expect(html.match(/role="tabpanel"/g)?.length).toBe(4);
      expect(html.match(/hidden=""/g)?.length).toBe(3);
      expect(html).toMatch(new RegExp(`id="ops-pane-${tab}"[^>]+tabindex="0">`));
    }
  });

  test('styles use shared neutral tokens, ordinary type and a separate responsive surface', async () => {
    const css = await readFile(new URL('../src/operations/MinimalSettingsPanel.css', import.meta.url), 'utf8');
    expect(css).toContain('.minimalSettingsOverlay');
    expect(css).toContain('var(--minimal-paper');
    expect(css).toContain('var(--minimal-accent');
    expect(css).toContain('var(--cl-sans');
    expect(css).toContain('[hidden]');
    expect(css).toContain('@media');
    expect(css).toContain('.minimalSettings select { appearance: menulist-button; height: 44px; }');
    expect(/\.minimalSettings\s*\{([^}]+)\}/.exec(css)?.[1]).toContain('grid-template-columns: minmax(0, 1fr)');
  });
});

describe('Minimal Settings interactions with fixture sessions', () => {
  let dom: Dom;
  beforeEach(async () => { dom = await installDom(); });
  afterEach(async () => { await dom.uninstall(); });

  const change = (input: HTMLInputElement | HTMLSelectElement, value: string) => {
    if (input.tagName === 'INPUT') {
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, value);
      flushSync(() => input.dispatchEvent(new Event('input', { bubbles: true })));
    } else {
      input.value = value;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
  };
  const key = (target: Element, value: string, shiftKey = false) => target.dispatchEvent(new KeyboardEvent('keydown', { key: value, shiftKey, bubbles: true, cancelable: true }));
  const button = (host: HTMLElement, text: string) => {
    const found = [...host.querySelectorAll('button')].find((candidate) => candidate.textContent === text);
    if (!found) throw new Error(`Missing button: ${text}`);
    return found;
  };
  const tab = async (host: HTMLElement, id: string) => {
    host.querySelector<HTMLButtonElement>(`#ops-tab-${id}`)!.click();
    await waitFor(() => host.querySelector(`#ops-tab-${id}`)?.getAttribute('aria-selected') === 'true');
  };

  test('changing tabs reveals the selected control inside its own scroller, not the whole dialog', async () => {
    const mounted = await dom.render(<MinimalSettingsPanel {...props()} />);
    const nav = mounted.host.querySelector<HTMLElement>('.minimalSettingsTabs')!;
    const appearance = mounted.host.querySelector<HTMLButtonElement>('#ops-tab-look')!;
    const advanced = mounted.host.querySelector<HTMLButtonElement>('#ops-tab-diagnostics')!;
    nav.getBoundingClientRect = () => (/* SAFETY: test fixture narrows runtime value to asserted type */ { left: 0, right: 320 } as DOMRect);
    advanced.getBoundingClientRect = () => (/* SAFETY: test fixture narrows runtime value to asserted type */ { left: 350, right: 480 } as DOMRect);
    appearance.getBoundingClientRect = () => (/* SAFETY: test fixture narrows runtime value to asserted type */ { left: -60, right: 80 } as DOMRect);
    await tab(mounted.host, 'diagnostics');
    expect(nav.scrollLeft).toBe(480 - 320 + 8);
    await tab(mounted.host, 'look');
    expect(nav.scrollLeft).toBe(480 - 320 + 8 - 60 - 8);
  });

  test('native style picker preserves Auto, Eros, Minimal and every explicit legacy value through the callback', async () => {
    const choices: string[] = [];
    const page = await dom.render(<MinimalSettingsPanel {...props({ onChooseFrame: (choice) => choices.push(choice) })} />);
    const select = page.host.querySelector<HTMLSelectElement>('#minimal-settings-style')!;
    const values = ['auto', 'eros', 'minimal', 'restored'];
    expect([...select.options].map((option) => option.value)).toEqual(values);
    expect(select.querySelectorAll('optgroup[label="Other styles"] option').length).toBe(values.length - 3);
    for (const value of values) change(select, value);
    expect(choices).toEqual(values);
    page.rerender(<MinimalSettingsPanel {...props({ frameChoice: 'restored' })} />);
    await waitFor(() => select.value === 'restored');
    page.unmount();
  });

  test('arrow, Home and End rove the active tab, wrapping in both directions', async () => {
    const page = await dom.render(<MinimalSettingsPanel {...props()} />);
    const steps = [['look', 'ArrowRight', 'voice'], ['voice', 'ArrowDown', 'session'], ['session', 'End', 'diagnostics'], ['diagnostics', 'ArrowRight', 'look'], ['look', 'ArrowLeft', 'diagnostics'], ['diagnostics', 'Home', 'look'], ['look', 'ArrowUp', 'diagnostics']];
    for (const [from, press, to] of steps) {
      key(page.host.querySelector(`#ops-tab-${from}`)!, press!);
      await waitFor(() => page.host.querySelector(`#ops-tab-${to}`)?.getAttribute('aria-selected') === 'true');
      expect(dom.document.activeElement?.id).toBe(`ops-tab-${to}`);
      expect(page.host.querySelectorAll('[role="tab"][tabindex="0"]').length).toBe(1);
    }
    page.unmount();
  });

  test('hidden session panes retain an unapplied room draft and disclosures', async () => {
    const page = await dom.render(<MinimalSettingsPanel {...props({ initialTab: 'session', options: options() })} />);
    const input = page.host.querySelector<HTMLInputElement>('#vigil-room')!;
    const disclosure = page.host.querySelector<HTMLElement>('#ops-more-session')!;
    page.host.querySelector<HTMLButtonElement>('[aria-controls="ops-more-session"]')!.click();
    await waitFor(() => !disclosure.hidden);
    change(input, 'studio');
    await waitFor(() => !button(page.host, 'set room').disabled);
    await tab(page.host, 'look');
    expect(page.host.querySelector<HTMLElement>('#ops-pane-session')!.hidden).toBe(true);
    await tab(page.host, 'session');
    expect(page.host.querySelector('#vigil-room')).toBe(input);
    expect(input.value).toBe('studio');
    expect(disclosure.hidden).toBe(false);
    page.unmount();
  });

  test('modal scope traps focus, Escape closes once, and unmount returns focus to its opener', async () => {
    const opener = dom.document.createElement('button');
    dom.document.body.append(opener);
    opener.focus();
    let closed = 0;
    const page = await dom.render(<MinimalSettingsPanel {...props({ onClose: () => { closed += 1; } })} />);
    const close = button(page.host, 'Close');
    expect(dom.document.activeElement).toBe(close);
    key(close, 'Tab', true);
    expect(page.host.contains(dom.document.activeElement)).toBe(true);
    expect(dom.document.activeElement?.closest('[hidden]')).toBeNull();
    key(dom.document.activeElement!, 'Tab');
    expect(dom.document.activeElement).toBe(close);
    key(close, 'Escape');
    expect(closed).toBe(1);
    page.unmount();
    expect(dom.document.activeElement).toBe(opener);
    opener.remove();
  });

  test('microphone choices, channel validation and raw capture call existing session APIs', async () => {
    const choices: unknown[] = [];
    let refreshes = 0;
    const vigil = session({ chooseMic: (choice) => choices.push(choice), refreshMicDevices: async () => { refreshes += 1; } });
    const page = await dom.render(<MinimalSettingsPanel {...props({ initialTab: 'voice', session: vigil })} />);
    expect(refreshes).toBe(0);
    const device = page.host.querySelector<HTMLSelectElement>('#vigil-mic-device')!;
    device.focus();
    expect(refreshes).toBe(1);
    change(device, 'desk');
    const channel = page.host.querySelector<HTMLInputElement>('#vigil-mic-channel')!;
    change(channel, '2');
    change(channel, '0');
    change(channel, '1.5');
    page.host.querySelector<HTMLInputElement>('#vigil-mic-raw')!.click();
    expect(choices).toEqual([
      { ...vigil.micChoice, deviceId: 'desk', deviceLabel: 'Desk microphone' },
      { ...vigil.micChoice, inputChannel: 2 },
      { ...vigil.micChoice, rawCapture: true },
    ]);
    expect(page.host.querySelector('[role="meter"]')?.getAttribute('aria-valuenow')).toBe('25');
    page.unmount();
  });

  test('talk, send, automatic microphone, test, interrupt and voice changes reach their own APIs', async () => {
    const calls: string[] = [];
    const vigil = session({
      startPushToTalk: async () => { calls.push('talk'); }, stopTalking: () => calls.push('send'),
      toggleAutoMic: () => calls.push('auto'), testCall: () => calls.push('test'), interrupt: () => calls.push('interrupt'),
      switchVoice: (voice) => { calls.push(voice); return true; },
    });
    const page = await dom.render(<MinimalSettingsPanel {...props({ initialTab: 'voice', session: vigil })} />);
    await flushUiFixture(() => button(page.host, 'Push to talk').click());
    await waitFor(() => !page.host.querySelector<HTMLInputElement>('#minimal-settings-auto-mic')!.disabled);
    button(page.host, 'Send speech').click();
    page.host.querySelector<HTMLInputElement>('#minimal-settings-auto-mic')!.click();
    button(page.host, 'Test call').click();
    button(page.host, 'Interrupt').click();
    change(page.host.querySelector<HTMLSelectElement>('#vigil-voice')!, 'dry');
    expect(calls).toEqual(['talk', 'send', 'auto', 'test', 'interrupt', 'dry']);
    expect(page.host.textContent).toContain('The Operator');
    page.unmount();
  });

  test('pending microphone acquisition coalesces presses, exposes stop, and reports a rejected start', async () => {
    let starts = 0;
    let stops = 0;
    let reject!: (error: Error) => void;
    const pending = new Promise<void>((_, no) => { reject = no; });
    const page = await dom.render(<MinimalSettingsPanel {...props({ initialTab: 'voice', session: session({ startPushToTalk: () => { starts += 1; return pending; }, stopTalking: () => { stops += 1; } }) })} />);
    const talk = button(page.host, 'Push to talk');
    talk.click();
    talk.click();
    expect(starts).toBe(1);
    await waitFor(() => page.host.textContent?.includes('Opening microphone') === true);
    button(page.host, 'Cancel microphone request').click();
    expect(stops).toBe(1);
    reject(new Error('Fixture microphone unavailable'));
    await waitFor(() => page.host.textContent?.includes('Fixture microphone unavailable') === true);
    expect(button(page.host, 'Push to talk').disabled).toBe(false);
    page.unmount();
  });

  test('offline and microphone failures retain their reason, retry only helps a retryable fault', async () => {
    let retried = 0;
    const config = props({ initialTab: 'voice', session: session({ connected: false, micFault: MIC_BLOCKED, sttStatus: 'Permission denied' }) });
    const page = await dom.render(<MinimalSettingsPanel {...config} />);
    expect(button(page.host, 'Push to talk').disabled).toBe(true);
    expect(button(page.host, 'Send speech').disabled).toBe(true);
    expect(page.host.querySelector('#ops-talk-blocked')?.textContent).toBe('No link: connect first.');
    expect(page.host.querySelector('[data-line="mic-status"]')?.textContent).toBe('Permission denied');
    button(page.host, 'Open Session settings').click();
    await waitFor(() => page.host.querySelector('#ops-tab-session')?.getAttribute('aria-selected') === 'true');
    page.rerender(<MinimalSettingsPanel {...config} session={session({ micFault: MIC_BLOCKED, retryMicrophone: async () => { retried += 1; } })} />);
    await waitFor(() => page.host.querySelector('#ops-talk-blocked')?.textContent === MIC_BLOCKED);
    await tab(page.host, 'voice');
    button(page.host, 'Try microphone again').click();
    await waitFor(() => retried === 1);
    page.rerender(<MinimalSettingsPanel {...config} session={session({ micFault: NO_MIC_API })} />);
    await waitFor(() => page.host.querySelector('#ops-talk-blocked')?.textContent === NO_MIC_API);
    expect(page.host.textContent).not.toContain('Try microphone again');
    page.unmount();
  });

  test('a wire refusal cannot be bypassed by capture, retry or enabling automatic microphone', async () => {
    let starts = 0;
    const vigil = session({ micFault: MIC_BLOCKED, wire: { ...session().wire, micReason: 'Gateway refused microphone admission' }, startPushToTalk: async () => { starts += 1; } });
    const page = await dom.render(<MinimalSettingsPanel {...props({ initialTab: 'voice', session: vigil })} />);
    expect(button(page.host, 'Push to talk').disabled).toBe(true);
    expect(page.host.querySelector<HTMLInputElement>('#minimal-settings-auto-mic')!.disabled).toBe(true);
    expect(page.host.textContent).not.toContain('Try microphone again');
    button(page.host, 'Push to talk').click();
    expect(starts).toBe(0);
    page.unmount();
  });

  test('observing or awaiting an observer bind never enables voice or session mutation', async () => {
    for (const observe of [{ observing: 'someone-else', observeSwitch: null }, { observing: null, observeSwitch: true }] as const) {
      const calls: string[] = [];
      const vigil = session({ ...observe, micFault: MIC_BLOCKED, startPushToTalk: async () => { calls.push('talk'); }, testCall: () => calls.push('test'), newCall: () => calls.push('new'), switchVoice: () => { calls.push('voice'); return true; } });
      const page = await dom.render(<MinimalSettingsPanel {...props({ initialTab: 'voice', session: vigil })} />);
      for (const label of ['Push to talk', 'Send speech', 'Test call', 'Interrupt', 'New session']) {
        const control = button(page.host, label);
        expect(control.matches(':disabled')).toBe(true);
        control.click();
      }
      expect(page.host.querySelector('#vigil-voice')!.closest('fieldset:disabled')).not.toBeNull();
      expect(page.host.querySelector('#vigil-mic-device')!.closest('fieldset:disabled')).not.toBeNull();
      expect(page.host.textContent).toContain('read only');
      expect(page.host.textContent).not.toContain('Try microphone again');
      expect(calls).toEqual([]);
      page.unmount();
    }
  });

  test('voice profile locks and pending changes keep the existing VoicePicker safeguards', async () => {
    for (const profiles of [{ ...voiceProfiles, locked: true }, { ...voiceProfiles, pending: { persona: 'operator', voice: 'dry' } }]) {
      const page = await dom.render(<MinimalSettingsPanel {...props({ initialTab: 'voice', session: session({ voiceProfiles: profiles }) })} />);
      expect(page.host.querySelector<HTMLSelectElement>('#vigil-voice')!.disabled).toBe(true);
      page.unmount();
    }
  });

  test('session, model and copy actions work; requested model and live session remain explicit', async () => {
    const calls: string[] = [];
    const vigil = session({ pendingModel: 'second-model', newCall: () => calls.push('new'), reconnect: () => calls.push('reconnect'), switchModel: (model) => calls.push(model) });
    const page = await dom.render(<MinimalSettingsPanel {...props({ initialTab: 'session', session: vigil, onCopyTranscript: () => calls.push('copy') })} />);
    for (const label of ['New session', 'Reconnect', 'Copy transcript']) button(page.host, label).click();
    page.host.querySelector<HTMLButtonElement>('.modelDropdownButton')!.click();
    await waitFor(() => page.host.querySelector('[role="option"]') !== null);
    button(page.host, 'second-model').click();
    expect(calls).toEqual(['new', 'reconnect', 'copy', 'second-model']);
    expect(page.host.textContent).toContain('Requested second-model');
    expect(page.host.textContent).toContain('own-session');
    page.unmount();
  });

  test('room, observer and visual panel controls use existing options, without acquiring media', async () => {
    const calls: unknown[] = [];
    const opt = options({ applyRoom: (room) => { calls.push(['room', room]); }, applyObserve: (choice) => { calls.push(['observe', choice]); }, update: /* SAFETY: test double supplies fields exercised by this case */ ((name: string, value: unknown) => { calls.push([name, value]); }) as VigilOptions['update'] });
    const page = await dom.render(<MinimalSettingsPanel {...props({ initialTab: 'session', options: opt })} />);
    const disclosure = page.host.querySelector<HTMLElement>('#ops-more-session')!;
    page.host.querySelector<HTMLButtonElement>('[aria-controls="ops-more-session"]')!.click();
    await waitFor(() => !disclosure.hidden);
    const room = page.host.querySelector<HTMLInputElement>('#vigil-room')!;
    change(room, 'studio');
    await waitFor(() => !button(page.host, 'set room').disabled);
    button(page.host, 'set room').click();
    page.host.querySelector<HTMLInputElement>('#vigil-observe-on')!.click();
    await waitFor(() => !page.host.querySelector<HTMLInputElement>('#vigil-observe-id')!.disabled);
    const observe = page.host.querySelector<HTMLInputElement>('#vigil-observe-id')!;
    change(observe, 'other-session');
    await waitFor(() => observe.value === 'other-session');
    button(page.host, 'apply').click();
    button(page.host, 'in the conversation').click();
    expect(calls).toEqual([
      ['room', 'studio'], ['observe', { on: true, sessionId: 'other-session' }],
      ['panels', { placement: 'inline', look: opt.settings.panels.look }],
    ]);
    expect(page.host.querySelector('[data-options="brain-context"]')).not.toBeNull();
    expect(page.host.querySelectorAll('[data-plugin-card]').length).toBeGreaterThan(0);
    page.unmount();
  });

  test('Advanced shows actual runtime, presentation and diagnostic data, and copy/clear work', async () => {
    const calls: string[] = [];
    const vigil = session({ linkRow: 'reconnecting · attempt 3, next in 8 s', diagnostics: [{ id: 'd1', at: 1, source: 'client', event: 'fixture_link_failure', data: { reason: 'fixture only' } }], clearDiagnostics: () => calls.push('clear') });
    const page = await dom.render(<MinimalSettingsPanel {...props({ initialTab: 'diagnostics', session: vigil, options: options(), onCopyDiagnostics: () => calls.push('copy') })} />);
    const advanced = page.host.querySelector('#ops-pane-diagnostics')!;
    for (const text of [vigil.linkRow, runtime.gatewayUrl, 'own-session', 'fixture_link_failure', 'fixture only']) expect(advanced.textContent).toContain(text);
    expect(advanced.querySelector('[data-options="presentation"]')).not.toBeNull();
    button(page.host, 'Copy JSON').click();
    button(page.host, 'Clear log').click();
    expect(calls).toEqual(['copy', 'clear']);
    expect(advanced.querySelector('[role="log"]')).not.toBeNull();
    expect([...advanced.querySelectorAll('h3')].map((heading) => heading.textContent).join(' ')).not.toContain('Vigil');
    page.unmount();
  });

  test('browser probes can trigger Voice Interrupt and read Session model acceptance', async () => {
    const calls: string[] = [];
    const pendingSession = session({ llmModel: 'first-model', pendingModel: 'second-model', interrupt: () => calls.push('interrupt') });
    const page = await dom.render(<MinimalSettingsPanel {...props({ initialTab: 'voice', session: pendingSession })} />);
    const interrupt = findMinimalInterruptButton(page.host);
    expect(interrupt).not.toBeNull();
    interrupt?.click();
    expect(calls).toEqual(['interrupt']);
    page.host.querySelector<HTMLButtonElement>('#ops-tab-session')?.click();
    await waitFor(() => !page.host.querySelector<HTMLElement>('#ops-pane-session')?.hidden);
    expect(page.host.querySelector('#ops-pane-session .modelDropdownButton')?.getAttribute('title')).toBe('first-model');
    expect(page.host.querySelector('#ops-pane-session')?.textContent).toContain('waiting for gateway confirmation');
    page.rerender(<MinimalSettingsPanel {...props({ initialTab: 'session', session: session({ llmModel: 'second-model', pendingModel: '' }) })} />);
    await waitFor(() => page.host.querySelector('#ops-pane-session .modelDropdownButton')?.getAttribute('title') === 'second-model');
    expect(page.host.querySelector('#ops-pane-session')?.textContent).not.toContain('waiting for gateway confirmation');
    page.unmount();
  });

  test('prototype-key tabs/plugins and non-finite numeric settings fail closed', () => {
    const basePlugins = pluginReadingsFromCounts();
    const inheritedPlugins = Object.create(basePlugins);
    const inheritedHtml = markup({
      initialTab: JSON.parse('"constructor"'),
      plugins: inheritedPlugins,
      frameChoice: JSON.parse('"toString"'),
      session: session({
        inputLevel: Number.NaN,
        micChoice: { deviceId: '', deviceLabel: '', inputChannel: Number.NaN, rawCapture: false },
      }),
      runtime: { ...runtime, bargeInMinimumLevel: Number.POSITIVE_INFINITY },
    });
    expect(inheritedHtml).toContain('id="ops-tab-look" role="tab" aria-label="Appearance" aria-selected="true"');
    expect(inheritedHtml).not.toContain('data-plugin-card=');
    expect(inheritedHtml).toContain('aria-valuenow="0"');
    expect(inheritedHtml).toContain('style="width:0%"');
    expect(inheritedHtml).toContain('id="vigil-mic-channel" type="number" min="1" max="32" step="1" value="1"');
    expect(inheritedHtml).toContain('<dt>Barge-in floor</dt><dd title="0">0</dd>');
    expect(inheritedHtml).toContain('<option value="auto" selected="">Auto</option>');
    expect(inheritedHtml).not.toContain('NaN');

    const dirtyPlugins = {
      ...basePlugins,
      herdr: {
        ...basePlugins.herdr,
        items: [{ key: 'k1', title: 'task', detail: 'ok', tone: JSON.parse('"constructor"'), atMs: Number.NaN }],
      },
    };
    const dirtyItemHtml = markup({ initialTab: 'session', plugins: dirtyPlugins });
    expect(dirtyItemHtml).toContain('data-plugin-card="herdr"');
    expect(dirtyItemHtml).not.toContain('data-tone="constructor"');
    expect(dirtyItemHtml).not.toContain('Invalid Date');
  });
});
