import {
  normalizeAgentRuntimeStatus,
  normalizeClientTransportStatus,
  type AgentRuntimeStatus,
  type ClientTransportStatus,
} from './status';

export type ClientAgentStatusProps = {
  client: ClientTransportStatus;
  agent: AgentRuntimeStatus;
  className?: string;
};

export function ClientAgentStatus({ client, agent, className }: ClientAgentStatusProps) {
  const safeClient = normalizeClientTransportStatus(client);
  const safeAgent = normalizeAgentRuntimeStatus(agent);
  return (
    <div className={className} data-chrome="client-agent-status">
      <span data-kind="client" data-status={safeClient}>
        client {safeClient}
      </span>
      <span data-kind="agent" data-status={safeAgent}>
        agent {safeAgent}
      </span>
    </div>
  );
}
