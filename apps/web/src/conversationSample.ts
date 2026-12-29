// A short synthetic conversation for the log, as the Client Core's own events — what
// `?conversation=sample` opens on the live page (the drawer shows it at once, with no gateway words), and what a
// visual state draws. Every word, id and number is made up; nothing here came from a session.
import { initialTurnLog, reduceTurnLog, type TurnLog, type TurnLogInput } from '@voidfab/vulpine-voice-client/presentation';
import { hasLoneSurrogate, hasUnsafeControlOrInvisible, type VoiceClientEvent } from '@voidfab/vulpine-voice-client';

/** `?conversation=sample` (also `=1`, `=on`): the page opens the conversation log on the sample. */
export function conversationSampleWanted(search: string): boolean {
  if (typeof search !== 'string') return false;
  const raw = new URLSearchParams(search).get('conversation');
  if (raw === null || hasUnsafeControlOrInvisible(raw) || hasLoneSurrogate(raw)) return false;
  const value = raw.replace(/^ +| +$/g, '').toLowerCase();
  return value === 'sample' || value === '1' || value === 'on';
}

const SESSION = 'sample-session-1';
const turnId = (n: number) => `00000000-0000-4000-8000-00000000s${String(n).padStart(3, '0')}`;

interface PresenceExtra {
  readonly brain_tool?: string;
  readonly brain_tool_outcome?: 'ok' | 'error';
  readonly source?: string;
}

let presenceSeq = 0;
const presence = (turn: number | null, reason: string, extra: PresenceExtra = {}): VoiceClientEvent => {
  // SAFETY: synthetic sample presence event matches the VoiceClientEvent presence variant used by reduceTurnLog.
  return {
    type: 'presence',
    presence: {
      bound: true, phase: turn === null ? 'idle' : 'thinking', radio_mode: 'off', idle_s: 0, anchor: null, last_activity_at_ms: 0,
      turn_id: turn === null ? null : turnId(turn), source: 'operator', reason, seq: ++presenceSeq, ...extra,
    },
  } as VoiceClientEvent;
};
const said = (text: string): VoiceClientEvent => ({ type: 'user_transcript', sessionId: SESSION, text, final: true, confidence: 0.94 });
const tool = (turn: number, name: string, outcome: 'ok' | 'error' | null): VoiceClientEvent[] => [
  presence(turn, 'brain_tool_started', { brain_tool: name }),
  ...(outcome ? [presence(turn, 'brain_tool_ended', { brain_tool_outcome: outcome })] : []),
];
const reply = (turn: number, text: string): VoiceClientEvent[] => [
  { type: 'turn_started', turnId: turnId(turn), character: 'operator' },
  { type: 'assistant_delta', turnId: turnId(turn), delta: text },
  { type: 'turn_completed', turnId: turnId(turn) },
  presence(null, 'assistant_retired'),
];

/** The sample's events in order (one second apart). */
export const SAMPLE_CONVERSATION: readonly TurnLogInput[] = [
  { type: 'session', interactionMode: null, sessionId: SESSION },
  said('How are the three hosts doing?'),
  presence(1, 'brain_dispatched'),
  ...tool(1, 'pi_fleet_status', 'ok'),
  ...tool(1, 'pi_show_render', null),
  {
    type: 'render', render: {
      renderId: 'sample-1', kind: 'bar.v1', status: 'complete', ttlMs: null, turnId: turnId(1),
      data: { title: 'Load, last hour', unit: 'load', series: [{ label: 'host one', values: [2.4] }, { label: 'host two', values: [3.1] }, { label: 'host three', values: [0.6] }] },
    },
  },
  presence(1, 'brain_tool_ended', { brain_tool_outcome: 'ok' }),
  ...reply(1, 'All three answer; host two carries the most load. It is on the panel.'),
  said('Watch the release notes in the background, and chart this week\'s build minutes.'),
  presence(2, 'brain_dispatched'),
  ...tool(2, 'brain_background_work_start', 'ok'),
  ...tool(2, 'pi_show_render', null),
  {
    type: 'render', render: {
      renderId: 'sample-2', kind: 'line.v1', status: 'complete', ttlMs: null, turnId: turnId(2),
      data: { title: 'Build minutes, this week', unit: 'min', series: [{ label: 'builds', values: [14, 11, 16, 9, 12, 8, 10] }, { label: 'tests', values: [6, 7, 6, 5, 8, 5, 6] }] },
    },
  },
  presence(2, 'brain_tool_ended', { brain_tool_outcome: 'ok' }),
  ...reply(2, 'I am watching the release notes and will tell you when they change. Build minutes are on the panel: Wednesday ran longest.'),
  said('Ask the build pane to run the tests.'),
  presence(3, 'brain_dispatched'),
  ...tool(3, 'pi_herdr_dispatch', 'ok'),
  {
    type: 'herdr_agent_lifecycle', continuityId: 'sample-continuity', target: 'build-pane', paneId: 'w3:p2', status: 'working',
    observerGeneration: 1, observedAtMs: 0, fresh: true, terminal: false,
  },
  ...reply(3, 'Sent. The build pane is running the tests.'),
  said('Check my reminders.'),
  presence(4, 'brain_dispatched'),
  ...tool(4, 'pi_reminders', 'error'),
  ...reply(4, 'I could not reach your reminders just now.'),
  said('Turn on lamp two.'),
  presence(5, 'readout_dispatched', { source: 'gateway_report' }),
  ...reply(5, 'Lamp two is on.'),
];

/** The sample reduced, its clock ending at `endMs` (one second per event). */
export function sampleTurnLog(endMs: number): TurnLog {
  const safeEnd = Number.isFinite(endMs) ? endMs : SAMPLE_CONVERSATION.length * 1000;
  const start = safeEnd - SAMPLE_CONVERSATION.length * 1000;
  return SAMPLE_CONVERSATION.reduce((log, input, index) => reduceTurnLog(log, input, start + index * 1000), initialTurnLog);
}
