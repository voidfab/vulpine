import type { VoiceSessionPhase } from '@voidfab/vulpine-voice-ui-state';

export type ClientTransportStatus =
  | 'disconnected'
  | 'initialized'
  | 'connecting'
  | 'connected'
  | 'ready'
  | 'error';

export type AgentRuntimeStatus = 'disconnected' | 'connecting' | 'connected' | 'ready';

export function normalizeClientTransportStatus(status: unknown): ClientTransportStatus {
  switch (status) {
    case 'disconnected':
    case 'initialized':
    case 'connecting':
    case 'connected':
    case 'ready':
    case 'error':
      return status;
    default:
      return 'disconnected';
  }
}

export function normalizeAgentRuntimeStatus(status: unknown): AgentRuntimeStatus {
  switch (status) {
    case 'disconnected':
    case 'connecting':
    case 'connected':
    case 'ready':
      return status;
    default:
      return 'disconnected';
  }
}

export function clientTransportStatus(
  connected: boolean,
  session: VoiceSessionPhase,
): ClientTransportStatus {
  if (session === 'error') return 'error';
  if (session === 'connecting') return 'connecting';
  if (connected === true) return 'ready';
  return 'disconnected';
}

export function agentRuntimeStatus(
  connected: boolean,
  session: VoiceSessionPhase,
): AgentRuntimeStatus {
  if (session === 'connecting') return 'connecting';
  if (connected !== true) return 'disconnected';
  return 'ready';
}
