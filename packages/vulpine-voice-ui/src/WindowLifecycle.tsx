import { describeWindowLifecycle, type WindowLifecycleTokens } from './window';

export type WindowLifecycleProps = Partial<WindowLifecycleTokens> & {
  className?: string;
};

export function WindowLifecycle({ className, ...tokens }: WindowLifecycleProps) {
  const rows = describeWindowLifecycle(tokens);
  const quit = rows.find((row) => row.id === 'quitMode')?.value ?? 'default';
  return (
    <div className={className} data-chrome="window-lifecycle" data-quit-mode={quit}>
      {rows.map((row) => (
        <span key={row.id} data-row={row.id}>
          {row.value}
        </span>
      ))}
    </div>
  );
}
