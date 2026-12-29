import { helloClientVersion, type ClientVersion } from '@voidfab/vulpine-voice-client';
import { version } from '../package.json';

const VIGIL_MIN_GATEWAY = '0.1.0';

export const VIGIL_CLIENT_VERSION: ClientVersion | undefined =
  helloClientVersion({
    product: 'vigil',
    version,
    min_gateway: VIGIL_MIN_GATEWAY,
    update_via: 'other',
  }) ?? undefined;
