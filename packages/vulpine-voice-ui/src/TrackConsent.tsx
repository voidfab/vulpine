import { trackConsent, type TrackConsentInput } from './consent';

export type TrackConsentProps = TrackConsentInput & {
  className?: string;
};

export function TrackConsent({ className, ...input }: TrackConsentProps) {
  const model = trackConsent(input);
  return (
    <span
      className={className}
      data-chrome="track-consent"
      data-enabled={model.enabled ? 'true' : 'false'}
      data-pending={model.pending ? 'true' : 'false'}
      data-teardown-confirmed={model.teardownConfirmed ? 'true' : 'false'}
    />
  );
}
