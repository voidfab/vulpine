import { needsAttention, SESSION_ATTENTION_PRIORITY, type SessionAttention } from './attention';

export type SessionAttentionMarkProps = {
  state: SessionAttention;
  className?: string;
};

export function SessionAttentionMark({ state, className }: SessionAttentionMarkProps) {
  const safeState: SessionAttention =
    typeof state === 'string' && Object.hasOwn(SESSION_ATTENTION_PRIORITY, state) ? state : 'idle';
  return (
    <span
      className={className}
      data-chrome="session-attention"
      data-attention={safeState}
      data-needs-attention={needsAttention(safeState) ? 'true' : 'false'}
    />
  );
}
