import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { PANEL_CONTROL_FEATURE } from '@voidfab/vulpine-voice-client';

import { reducePanelRequest, transcriptOpenAfter, type PanelRequest } from '../src/session/panelRequest';
import { connectVigilClient, flushMicrotasks, installVigilGatewayGlobals } from './vigilHelloHelper';


let restoreGlobals: (() => void) | null = null;

beforeEach(() => {
  restoreGlobals = installVigilGatewayGlobals();
});

afterEach(() => {
  restoreGlobals?.();
  restoreGlobals = null;
});

describe('Vigil moves its conversation panel when the brain asks', () => {
  test('the hello declares panel_control and each word reaches the page as a request', async () => {
    const harness = await connectVigilClient({ gatewayFeatures: [PANEL_CONTROL_FEATURE], acceptCapabilities: true });
    try {
      expect(harness.features).toContain(PANEL_CONTROL_FEATURE);
      for (const op of ['show', 'hide', 'close']) {
        harness.socket.receive({ type: 'panel_control', panel: 'conversation', op });
      }
      harness.socket.receive({ type: 'panel_control', panel: 'conversation', op: 'toggle' });
      await flushMicrotasks();
      let request: PanelRequest | null = null;
      const seen: Array<[number, string]> = [];
      for (const event of harness.events) {
        request = reducePanelRequest(request, event);
        if (event.type === 'panel_control') seen.push([request!.seq, request!.op]);
      }
      expect(seen).toEqual([[1, 'show'], [2, 'hide'], [3, 'close']]);
    } finally {
      harness.dispose();
    }
  });

  test('show opens the transcript drawer; hide and close put it away; the same word twice is a new request', () => {
    expect(transcriptOpenAfter('show')).toBe(true);
    expect(transcriptOpenAfter('hide')).toBe(false);
    expect(transcriptOpenAfter('close')).toBe(false);
    const word = { type: 'panel_control', panel: 'conversation', op: 'hide' };
    const first = reducePanelRequest(null, word);
    const second = reducePanelRequest(first, word);
    expect(second?.seq).toBe(2);
    expect(reducePanelRequest(second, { type: 'ready' })).toBe(second);
  });
});
