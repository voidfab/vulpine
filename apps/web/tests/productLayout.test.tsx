import { afterEach, beforeEach, expect, test } from 'bun:test';
import React from 'react';
import { pluginReadingsFromCounts } from '@voidfab/vulpine-voice-client/presentation';
import { OperationsPanel } from '../src/operations/OperationsPanel';
import { TranscriptDrawer } from '../src/TranscriptDrawer';
import { ModelDropdown } from '../src/ModelDropdown';
import { useModalScope } from '../src/useModalScope';
import type { VigilSession } from '../src/session/useVigilSession';
import { vigilVoiceChrome } from '../src/voiceChrome';
import { installDom, waitFor, type Dom } from './dom/harness';

const noop = () => {};
let dom: Dom;
beforeEach(async () => { dom = await installDom(); });
afterEach(async () => { await dom.uninstall(); });

const session = /* SAFETY: test fixture narrows runtime value to asserted type */ {
  connected: false, phase: 'idle', supportCharacter: 'operator', characters: [], inputLevel: 0, micFault: '',
  sttStatus: 'Microphone off', micChoice: { deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false },
  micDevices: [], refreshMicDevices: noop, chooseMic: noop, diagnostics: [], availableModels: [], llmModel: '',
  linkRow: 'No link', sessionId: '', toggleAutoMic: noop, startPushToTalk: noop, stopTalking: noop,
  interrupt: noop, testCall: noop, newCall: noop, reconnect: noop, clearDiagnostics: noop,
} as VigilSession;
const panel = () => <OperationsPanel session={session}
  runtime={{ gatewayUrl: 'ws://127.0.0.1:9', agent: 'operator', workspace: '', loadout: 'vigil', persona: '', model: '', debugTraces: false, bargeInMinimumLevel: 0.18 }}
  chrome={vigilVoiceChrome({ session: 'idle' })} plugins={pluginReadingsFromCounts()} mirror={null}
  frameChoice="auto" activeFrame="restored" onChooseFrame={noop} pinnedMood="" shownMood="steady" onPinMood={noop}
  onCopyTranscript={noop} onCopyDiagnostics={noop} onClose={noop} />;

function key(element: HTMLElement, value: string) {
  const view = element.ownerDocument.defaultView!;
  return element.dispatchEvent(new view.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
}

test('Operations uses one tab stop, arrow/Home/End selection and returns each task to its start', async () => {
  const mounted = await dom.render(panel());
  const tabs = [...mounted.host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const scroller = /* SAFETY: test double models host platform interface */ mounted.host.querySelector('.opsPanes') as HTMLElement;
  expect(tabs.map(tab => tab.tabIndex)).toEqual([0, -1, -1, -1]);
  scroller.scrollTop = 800;
  tabs[0]!.focus(); key(tabs[0]!, 'ArrowRight');
  await waitFor(() => tabs[1]!.getAttribute('aria-selected') === 'true');
  expect(dom.document.activeElement === tabs[1]).toBe(true);
  expect(scroller.scrollTop).toBe(0);
  expect(mounted.host.querySelector('#ops-pane-voice')?.hasAttribute('hidden')).toBe(false);
  key(tabs[1]!, 'End');
  await waitFor(() => tabs[3]!.getAttribute('aria-selected') === 'true');
  key(tabs[3]!, 'ArrowDown');
  await waitFor(() => tabs[0]!.getAttribute('aria-selected') === 'true');
  key(tabs[0]!, 'End'); key(tabs[3]!, 'Home');
  await waitFor(() => tabs[0]!.getAttribute('aria-selected') === 'true');
  expect(mounted.host.querySelector('#ops-pane-look')?.getAttribute('tabindex')).toBe('0');
});

test('switching Operations tasks preserves expanded More controls and their local input state', async () => {
  const mounted = await dom.render(panel());
  const voice = mounted.host.querySelector<HTMLButtonElement>('#ops-tab-voice')!;
  voice.click();
  await waitFor(() => voice.getAttribute('aria-selected') === 'true');
  const more = mounted.host.querySelector<HTMLButtonElement>('[aria-controls="ops-more-mic"]')!;
  more.click();
  await waitFor(() => more.getAttribute('aria-expanded') === 'true');
  mounted.host.querySelector<HTMLButtonElement>('#ops-tab-session')!.click();
  await waitFor(() => mounted.host.querySelector('#ops-tab-session')?.getAttribute('aria-selected') === 'true');
  voice.click();
  await waitFor(() => voice.getAttribute('aria-selected') === 'true');
  expect(more.getAttribute('aria-expanded')).toBe('true');
  expect(mounted.host.querySelector('#ops-more-mic')?.hasAttribute('hidden')).toBe(false);
});

test('Voice separates capture/send from session actions without changing disconnected gates', async () => {
  const mounted = await dom.render(panel());
  mounted.host.querySelector<HTMLButtonElement>('#ops-tab-voice')!.click();
  const capture = mounted.host.querySelector('[data-voice-capture]');
  expect(capture !== null).toBe(true);
  expect([...capture!.querySelectorAll('button')].map(button => button.textContent)).toEqual(['push to talk', 'send speech']);
  expect([...capture!.querySelectorAll('button')].every(button => button.disabled)).toBe(true);
  const call = mounted.host.querySelector('[data-voice-session]');
  expect([...call!.querySelectorAll('button')].map(button => button.textContent)).toEqual(['auto mic off', 'interrupt', 'test call']);
});

test('Escape dismisses the nested model picker first and restores its trigger, not the Operations dialog', async () => {
  let closes = 0;
  function Dialog() {
    const ref = useModalScope(() => { closes += 1; });
    return <section ref={ref} role="dialog"><ModelDropdown value="codex" models={['codex', 'claude']} onChange={noop} /></section>;
  }
  const mounted = await dom.render(<Dialog />);
  const trigger = mounted.host.querySelector<HTMLButtonElement>('.modelDropdownButton')!;
  trigger.click();
  await waitFor(() => Boolean(mounted.host.querySelector('.modelDropdownSearch')));
  key(mounted.host.querySelector<HTMLInputElement>('.modelDropdownSearch')!, 'Escape');
  await waitFor(() => !mounted.host.querySelector('.modelDropdownSearch'));
  expect(closes).toBe(0);
  expect(dom.document.activeElement === trigger).toBe(true);
  trigger.click();
  await waitFor(() => Boolean(mounted.host.querySelector('.modelDropdownSearch')));
  expect(key(mounted.host.querySelector<HTMLInputElement>('.modelDropdownSearch')!, 'Enter')).toBe(false);
  await waitFor(() => !mounted.host.querySelector('.modelDropdownSearch'));
  expect(dom.document.activeElement === trigger).toBe(true);
  key(trigger, 'Escape');
  expect(closes).toBe(1);
});

test('conversation exposes reading state and a keyboard-operable return to latest without stealing history scroll', async () => {
  const drawer = (caption: string) => <TranscriptDrawer lines={[{ speaker: 'You', text: 'Earlier question', at: '14:30' }]} liveCaption={caption} onCopy={noop} onClose={noop} />;
  const mounted = await dom.render(drawer('partial'));
  const scroller = /* SAFETY: test double models host platform interface */ mounted.host.querySelector('.clScroller') as HTMLElement;
  Object.defineProperties(scroller, { scrollHeight: { configurable: true, value: 1000 }, clientHeight: { configurable: true, value: 200 } });
  mounted.rerender(drawer('following'));
  await waitFor(() => scroller.scrollTop >= 800);
  scroller.scrollTop = 120;
  scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
  await waitFor(() => mounted.host.textContent?.includes('Reading history') === true);
  mounted.rerender(drawer('new words'));
  await waitFor(() => mounted.host.textContent?.includes('new words') === true);
  expect(scroller.scrollTop).toBe(120);
  const latest = mounted.host.querySelector<HTMLButtonElement>('[data-action="latest"]');
  expect(latest !== null).toBe(true);
  latest!.click();
  await waitFor(() => scroller.scrollTop >= 800);
  expect(mounted.host.textContent).toContain('Following latest');
  mounted.rerender(drawer('follow resumed'));
  Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1200 });
  await waitFor(() => scroller.scrollTop >= 1000);
  expect(scroller.getAttribute('tabindex')).toBe('0');
});
