import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { initialTurnLog, reduceTurnLog } from '@voidfab/vulpine-voice-client/presentation';
import { replayThroughCore } from '../../../vulpine-protocol/libs/gateway/gateway-client-ts/tests/turnLogReplay';
import { ConversationLog } from '../src/ConversationLog';
import { makePresenceEvent } from './dom/sessionHarness';

let presenceSeq = 0;
const presence = (reason: string, extra: Partial<ReturnType<typeof makePresenceEvent>> = {}) =>
  makePresenceEvent({
    last_activity_at_ms: 1,
    turn_id: 'controlled-tools',
    source: 'operator',
    reason,
    seq: ++presenceSeq,
    ...extra,
  });
async function draw(overlapping: boolean, outcome: 'ok' | 'error') {
  const frames = [
    presence('brain_tool_started', { brain_tool: 'pi_fleet_status' }),
    ...(overlapping ? [presence('brain_tool_started', { brain_tool: 'pi_internet_search' })] : []),
    presence('brain_tool_ended', { brain_tool_outcome: outcome }),
  ];
  const { inputs } = await replayThroughCore(frames.map((frame, i) => ({ t_ms: i + 1, turn: 1, in: frame })));
  const log = inputs.reduce((state, step) => reduceTurnLog(state, step.input, step.atMs), initialTurnLog);
  return renderToStaticMarkup(<ConversationLog log={log} placement="inline" speakerName={() => 'Reply'} />);
}

describe('aggregate action status is honest on screen and to accessibility', () => {
  for (const outcome of ['ok', 'error'] as const) {
    test(`aggregate ${outcome} chips say outcome unknown, without a spinner or individual success/failure mark`, async () => {
      const html = await draw(true, outcome);
      expect(html.match(/data-state="settled"/g)).toHaveLength(2);
      expect(html).toContain('aria-label="fleet status: ended, outcome unknown"');
      expect(html).toContain('aria-label="web search: ended, outcome unknown"');
      expect(html.match(/class="clChipState">outcome unknown</g)).toHaveLength(2);
      expect(html).not.toMatch(/data-state="(running|ok|error)"/);
      expect(html).not.toMatch(/[◌✓✕]/);
    });
  }
  test('single-call success and failure keep their explicit accessible outcomes and marks', async () => {
    const success = await draw(false, 'ok');
    const error = await draw(false, 'error');
    expect(success).toContain('aria-label="fleet status: done"');
    expect(success).toContain('✓');
    expect(error).toContain('aria-label="fleet status: failed"');
    expect(error).toContain('✕');
    expect(success + error).not.toContain('outcome unknown');
  });
});
