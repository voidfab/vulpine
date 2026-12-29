import { ownProp } from './textSanitize';

export type TrackConsentInput = {
  consent?: boolean;
  consentPending?: boolean;
  stopped?: boolean;
  stopAcked?: boolean;
};

export type TrackConsentModel = {
  enabled: boolean;
  pending: boolean;
  teardownConfirmed: boolean;
};

export function trackConsent(input: TrackConsentInput = {}): TrackConsentModel {
  const pending = ownProp(input, 'consentPending') === true;
  const stopped = ownProp(input, 'stopped') === true;
  const stopAcked = ownProp(input, 'stopAcked') === true;
  const enabled = ownProp(input, 'consent') === true && !pending && !stopped && !stopAcked;
  const teardownConfirmed = stopped && stopAcked;
  return {
    enabled,
    pending,
    teardownConfirmed,
  };
}
