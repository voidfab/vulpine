import { connectControl, type TransportConnectState } from './connect';
import { readinessPill, type ReadinessLevel, type ReadinessPillModel } from './readiness';
import { denseOwn, ownProp } from './textSanitize';

export type InflightCancelModel = {
  visible: boolean;
  disabled: boolean;
};

export type InflightCancelContext = {
  connectState?: TransportConnectState;
  readiness?: readonly ReadinessPillModel[];
};

function hasBlockedReadiness(readiness: unknown): boolean {
  if (!Array.isArray(readiness)) return false;
  return denseOwn(readiness).some((pill) => {
    if (!pill || typeof pill !== 'object' || ownProp(pill, 'id') !== 'llm') return false;
    const rawLevel = ownProp(pill, 'level');
    const level: ReadinessLevel =
      rawLevel === 'up' || rawLevel === 'warn' || rawLevel === 'down' ? rawLevel : 'down';
    return readinessPill('llm', level).level === 'down';
  });
}

export function inflightCancel(
  inflight: boolean,
  context?: InflightCancelContext,
): InflightCancelModel {
  const rawConnect = ownProp(context, 'connectState');
  const transportReady =
    rawConnect === undefined ||
    (typeof rawConnect === 'string' &&
      connectControl(
        rawConnect === 'disconnected' ||
          rawConnect === 'initialized' ||
          rawConnect === 'connecting' ||
          rawConnect === 'connected' ||
          rawConnect === 'ready' ||
          rawConnect === 'error'
          ? rawConnect
          : 'error',
      ).state === 'ready');
  const active = inflight === true && transportReady && !hasBlockedReadiness(ownProp(context, 'readiness'));
  return {
    visible: active,
    disabled: !active,
  };
}
