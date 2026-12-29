import type { VoiceChrome, VoicePresentationPhase, VoiceSessionPhase } from './index';
import { isPlainObj, ownField } from './panels/format';
import { cleanBounded, stripControls } from './sanitizeText';
import { knownWord, readWord } from './words';

export type PhaseLedMode = 'off' | 'on' | 'blinking' | 'watch';

const MAX_ERROR_CHARS = 240;
const MAX_FIELD_CHARS = 64;
const SNAKE_CODE_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;

const ERROR_CODE_COPY: Record<string, string> = {
  provider_wait: 'waiting on the provider',
  provider_timeout: 'the provider timed out',
  provider_unavailable: 'the provider is unavailable',
  tool_progress: 'a tool is still running',
  tool_timeout: 'the tool timed out',
  stt_recovering: 'speech recognition is recovering',
  recovering: 'recovering connection',
  reconnecting: 'reconnecting to gateway',
  quiet_hours: 'quiet hours are active',
  quiet_hours_active: 'quiet hours are active',
  transport_closed: 'the connection closed',
  transport_read_failed: 'the connection stopped answering',
  runner_unavailable: 'the tool runner is unavailable',
};

export type VoiceChromeRowId =
  | 'session'
  | 'presentation'
  | 'led'
  | 'input'
  | 'output'
  | 'effective'
  | 'reduced-motion'
  | 'error'
  | 'ended'
  | 'capabilities';

export type VoiceChromeRow = {
  id: VoiceChromeRowId;
  label: string;
  value: string;
};

const ROW_IDS: readonly VoiceChromeRowId[] = [
  'session',
  'presentation',
  'led',
  'input',
  'output',
  'effective',
  'reduced-motion',
  'error',
  'ended',
  'capabilities',
];

const LABELS: Record<VoiceChromeRowId, string> = {
  session: 'session',
  presentation: 'presentation',
  led: 'led',
  input: 'input',
  output: 'output',
  effective: 'effective',
  'reduced-motion': 'reduced-motion',
  error: 'error',
  ended: 'ended',
  capabilities: 'capabilities',
};

const LED_MODE_BY_PHASE: Record<VoiceSessionPhase, PhaseLedMode> = {
  idle: 'off',
  connecting: 'watch',
  listening: 'on',
  armed: 'on',
  thinking: 'watch',
  speaking: 'blinking',
  interrupted: 'on',
  error: 'off',
};

export function phaseLedMode(session: VoiceSessionPhase): PhaseLedMode {
  const phase = knownWord(LED_MODE_BY_PHASE, session);
  if (phase === null) throw new Error('Unsupported voice phase');
  return LED_MODE_BY_PHASE[phase];
}

function formatLevel(value: unknown): string {
  const safe = typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  return (safe === 0 ? 0 : safe).toFixed(2);
}

function formatCapabilities(chrome: object): string {
  const caps = ownField(chrome, 'capabilities');
  if (!isPlainObj(caps)) return 'none';
  const open = (['speech', 'dictation', 'voice'] as const).filter((key) => ownField(caps, key) === true);
  return open.length === 0 ? 'none' : open.join(',');
}

function formatErrorCodePhrase(raw: string): string {
  const code = stripControls(raw).trim();
  if (!code) return 'none';
  return readWord(ERROR_CODE_COPY, code, cleanBounded(code.replace(/_/g, ' '), MAX_ERROR_CHARS) || 'none');
}

function formatChromeError(error: unknown): string {
  if (!isPlainObj(error)) return 'none';
  const msg = cleanBounded(ownField(error, 'message'), MAX_ERROR_CHARS);
  if (msg) return SNAKE_CODE_RE.test(msg) ? formatErrorCodePhrase(msg) : msg;
  const code = ownField(error, 'code');
  return typeof code === 'string' ? formatErrorCodePhrase(code) : 'none';
}

function formatEndedReason(endedReason: unknown): string {
  const clean = cleanBounded(endedReason, MAX_FIELD_CHARS);
  if (!clean) return 'none';
  return SNAKE_CODE_RE.test(clean) ? clean.replace(/_/g, ' ') : clean;
}

const PRESENTATION_PHASES: Record<VoicePresentationPhase, true> = {
  idle: true,
  listening: true,
  thinking: true,
  speaking: true,
  asleep: true,
};

export function describeVoiceChrome(chrome: VoiceChrome): VoiceChromeRow[] {
  const obj = isPlainObj(chrome) ? chrome : null;
  const session = knownWord(LED_MODE_BY_PHASE, obj ? ownField(obj, 'session') : undefined);
  if (session === null || !obj) throw new Error('Unsupported voice phase');
  const presentation = knownWord(PRESENTATION_PHASES, ownField(obj, 'presentation')) ?? 'idle';
  const values: Record<VoiceChromeRowId, string> = {
    session: cleanBounded(session, MAX_FIELD_CHARS),
    presentation,
    led: LED_MODE_BY_PHASE[session],
    input: formatLevel(ownField(obj, 'inputLevel')),
    output: formatLevel(ownField(obj, 'outputLevel')),
    effective: formatLevel(ownField(obj, 'effectiveLevel')),
    'reduced-motion': ownField(obj, 'reducedMotionActive') === true ? 'active' : 'off',
    error: formatChromeError(ownField(obj, 'error')),
    ended: formatEndedReason(ownField(obj, 'endedReason')),
    capabilities: formatCapabilities(obj),
  };
  return ROW_IDS.map((id) => ({
    id,
    label: LABELS[id],
    value: values[id],
  }));
}
