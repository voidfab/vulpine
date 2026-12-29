import { boundEvents, MAX_BOUNDED_EVENTS, type BoundedEvent } from './events';
import { cleanUiText, ownProp, sanitizeUiText } from './textSanitize';

export type BoundedEventListProps = {
  events: readonly BoundedEvent[];
  cap?: number;
  className?: string;
};

export function BoundedEventList({
  events,
  cap = MAX_BOUNDED_EVENTS,
  className,
}: BoundedEventListProps) {
  const visible = boundEvents(events, cap);
  const safeCap =
    typeof cap !== 'number' || Number.isNaN(cap) || cap <= 0
      ? 0
      : !Number.isFinite(cap)
        ? visible.length
        : Math.floor(cap);
  return (
    <ol className={className} data-chrome="events" data-cap={String(safeCap)}>
      {visible.map((event, index) => {
        const id = cleanUiText(ownProp(event, 'id'), 128);
        return (
          <li key={`${id}-${index}`} data-event-id={id}>
            {sanitizeUiText(ownProp(event, 'text'), true)}
          </li>
        );
      })}
    </ol>
  );
}
