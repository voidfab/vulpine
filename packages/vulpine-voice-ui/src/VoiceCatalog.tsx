import { voiceCatalog, type VoiceCatalogInput } from './catalog';

export type VoiceCatalogProps = VoiceCatalogInput & {
  className?: string;
};

export function VoiceCatalog({ className, ...input }: VoiceCatalogProps) {
  const model = voiceCatalog(input);
  return (
    <div
      className={className}
      data-chrome="voice-catalog"
      data-status={model.status}
      data-disabled={model.disabled ? 'true' : 'false'}
      data-error={model.error ?? ''}
      role="status"
    >
      {model.groups.map((group, groupIndex) => (
        <div key={`${group.id}-${groupIndex}`} data-group={group.id}>
          {group.options.map((option, optionIndex) => (
            <span
              key={`${option.id}-${optionIndex}`}
              data-option-id={option.id}
              data-percent={String(option.percent ?? 0)}
            >
              {option.label}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}
