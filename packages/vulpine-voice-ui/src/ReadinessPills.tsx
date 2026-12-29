import type { ReadinessPillModel } from './readiness';
import { cleanUiText, denseOwn, ownProp } from './textSanitize';

export type ReadinessPillsProps = {
  pills: readonly ReadinessPillModel[];
  className?: string;
};

export function ReadinessPills({ pills, className }: ReadinessPillsProps) {
  const list = denseOwn(pills);
  return (
    <ul className={className} data-chrome="readiness">
      {list.map((pill, index) => {
        const id = cleanUiText(ownProp(pill, 'id'), 64);
        const rawLevel = ownProp(pill, 'level');
        const level = rawLevel === 'up' || rawLevel === 'warn' || rawLevel === 'down' ? rawLevel : 'down';
        return (
          <li key={`${id}-${index}`} data-worker={id} data-level={level}>
            {id} {level}
          </li>
        );
      })}
    </ul>
  );
}
