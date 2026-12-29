import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { basePaletteForMood, pluginReadingsFromCounts } from '@voidfab/vulpine-voice-client/presentation';
import { VIGIL_FRAMES } from '../src/frame/registry';
import type { VigilFrameProps, VigilFrameId } from '../src/frame/types';
import { OperationsPanel } from '../src/operations/OperationsPanel';
import type { VigilSession } from '../src/session/useVigilSession';
import { TranscriptDrawer } from '../src/TranscriptDrawer';
import { vigilVoiceChrome } from '../src/voiceChrome';
import { installDom, waitFor, type Dom } from './dom/harness';

const noop = () => {};
const gatewayError = 'No gateway answered at ws://127.0.0.1:9; trying again in 8 s.';
const runtime = { gatewayUrl: 'ws://127.0.0.1:9', agent: 'operator', workspace: '', loadout: 'vigil', persona: '', model: '', debugTraces: false, bargeInMinimumLevel: 0.18 };
const plugins = pluginReadingsFromCounts();
const chrome = vigilVoiceChrome({ session: 'idle', error: { message: gatewayError } });
const vigil = /* SAFETY: test fixture narrows runtime value to asserted type */ {
  connected: false, phase: 'idle', supportCharacter: 'operator', characters: [], inputLevel: 0, micFault: '',
  sttStatus: gatewayError, error: gatewayError, liveCaption: '', transcript: [], showStatus: true,
  toolActivity: { activity: null, word: null, tone: null },
  micChoice: { deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false },
  micDevices: [], refreshMicDevices: noop, chooseMic: noop, diagnostics: [], availableModels: [], llmModel: '',
  linkRow: 'No link', sessionId: '', toggleAutoMic: noop, startPushToTalk: noop, stopTalking: noop,
  interrupt: noop, testCall: noop, newCall: noop, reconnect: noop, clearDiagnostics: noop, sendTypedText: () => false,
} as VigilSession;
const panel = (session = vigil) => <OperationsPanel session={session} runtime={runtime} chrome={chrome} plugins={plugins}
  mirror={null} frameChoice="auto" activeFrame="restored" onChooseFrame={noop} pinnedMood="" shownMood="steady" onPinMood={noop}
  initialTab="voice" onCopyTranscript={noop} onCopyDiagnostics={noop} onClose={noop} />;

let dom: Dom;
beforeEach(async () => { dom = await installDom(); });
afterEach(async () => { await dom.uninstall(); });

test('offline Voice routes to Session reconnection controls without dialing or enabling capture', async () => {
  const calls: string[] = [];
  const mounted = await dom.render(panel({ ...vigil, reconnect: () => calls.push('reconnect'), newCall: () => calls.push('new session'), startPushToTalk: () => calls.push('capture') }));
  const voice = mounted.host.querySelector('#ops-pane-voice')!;
  const capture = [...voice.querySelectorAll<HTMLButtonElement>('[data-voice-capture] button')];
  const blocked = voice.querySelector('#ops-talk-blocked')!;
  expect(blocked.textContent).toBe('No link: connect first.');
  for (const button of capture) {
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-describedby')).toBe(blocked.id);
  }
  const route = blocked.parentElement!.querySelector<HTMLButtonElement>('button[aria-controls="ops-pane-session"]');
  expect(route !== null).toBe(true);
  expect(route!.textContent).toContain('Session');
  const scroller = /* SAFETY: test double models host platform interface */ mounted.host.querySelector('.opsPanes') as HTMLElement;
  scroller.scrollTop = 400;
  route!.focus(); route!.click();
  await waitFor(() => mounted.host.querySelector('#ops-tab-session')?.getAttribute('aria-selected') === 'true');
  expect(dom.document.activeElement === mounted.host.querySelector('#ops-tab-session')).toBe(true);
  expect(scroller.scrollTop).toBe(0);
  expect(mounted.host.querySelector('#ops-pane-session')?.hasAttribute('hidden')).toBe(false);
  expect(calls).toEqual([]);
  const reconnect = [...mounted.host.querySelectorAll<HTMLButtonElement>('#ops-pane-session button')].find(button => button.textContent === 'reconnect')!;
  reconnect.click();
  expect(calls).toEqual(['reconnect']);
  expect(capture.every(button => button.disabled)).toBe(true);
});

test('linked microphone faults keep their retry path, not an offline Session detour', async () => {
  const fault = 'Microphone blocked: allow it for this page, then try the microphone again.';
  const mounted = await dom.render(panel({ ...vigil, connected: true, micFault: fault }));
  const voice = mounted.host.querySelector('#ops-pane-voice')!;
  expect(voice.querySelector('button[aria-controls="ops-pane-session"]')).toBeNull();
  expect(voice.querySelector('#ops-talk-blocked')?.textContent).toBe(fault);
  expect([...voice.querySelectorAll<HTMLButtonElement>('[data-voice-capture] button')].every(button => button.disabled)).toBe(true);
  expect(voice.textContent).toContain('try the microphone again');
  mounted.rerender(panel({ ...vigil, connected: true, micFault: '' }));
  await waitFor(() => !voice.querySelector('#ops-talk-blocked'));
  expect([...voice.querySelectorAll<HTMLButtonElement>('[data-voice-capture] button')].every(button => !button.disabled)).toBe(true);
});

const readouts: Record<VigilFrameId, string> = {
  eros: '.minimalVoiceInfo, .minimalError',
  minimal: '.minimalVoiceInfo, .minimalError',
  restored: '.rsSub',
};
const face = { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png', eyes1: 'blink.png' };
const frameProps: VigilFrameProps = {
  session: vigil, chrome, plugins, frequency: '140.85', systemNotice: gatewayError, dialogLines: [],
  support: { set: face, name: 'Operator', level: 0, active: false, state: 'idle' },
  operator: { set: face, name: 'You', level: 0, active: false, state: 'idle' },
  mood: { name: 'steady', palette: basePaletteForMood('steady') }, tick: 0, reducedMotion: true,
  openMemory: noop, openOperations: noop, openTranscript: noop, copyTranscript: noop,
};

for (const frame of VIGIL_FRAMES) {
  test(`Conversation hides ${frame.id}'s background readout, retains portraits, and restores full status on close`, () => {
    const style = dom.document.createElement('style');
    style.textContent = readFileSync(new URL('../src/conversationLog.css', import.meta.url), 'utf8');
    dom.document.head.appendChild(style);
    dom.document.body.innerHTML = renderToStaticMarkup(<main className="shell">
      {frame.render(frameProps)}
      <TranscriptDrawer lines={[]} liveCaption="" onCopy={noop} onClose={noop} />
    </main>);
    const shell = dom.document.querySelector('main')!;
    const status = [...shell.querySelectorAll<HTMLElement>(readouts[frame.id])];
    expect(status.length).toBeGreaterThan(0);
    expect(status.some(element => element.textContent?.toLowerCase().includes('no gateway answered'))).toBe(true);
    for (const element of status) expect(dom.window.getComputedStyle(element).visibility).toBe('hidden');
    const portraits = shell.querySelectorAll<HTMLElement>('.portraitScreen');
    if (frame.portraits === false || frame.id === 'eros') expect(portraits.length).toBe(0);
    else expect(portraits.length).toBeGreaterThan(0);
    for (const portrait of portraits) expect(dom.window.getComputedStyle(portrait).visibility).not.toBe('hidden');
    shell.querySelector('.conversationDrawer')!.remove();
    for (const element of status) {
      expect(dom.window.getComputedStyle(element).visibility).not.toBe('hidden');
      expect(element.textContent?.length).toBeGreaterThan(0);
    }
    for (const element of status) element.textContent = 'Read cancelled.';
    shell.insertAdjacentHTML('beforeend', '<section class="transcriptDrawer conversationDrawer"></section>');
    for (const element of status) expect(dom.window.getComputedStyle(element).visibility).toBe('hidden');
  });
}
