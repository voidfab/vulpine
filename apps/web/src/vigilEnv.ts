/**
 * Vigil's build-time settings. Each is read as
 * `VITE_VULPINE_VIGIL_<KEY>` first; the old spelling (`VITE_CODEC_<KEY>`) is
 * read for one release so an operator's existing env keeps working, and the
 * vigil spelling wins when both are set. These are Vite build-time names,
 * inlined into the bundle.
 */
export const VIGIL_ENV_KEYS = ['AUTO_MIC', 'BARGE_IN_MIN_LEVEL', 'MIC_CHANNEL', 'MIC_DEVICE', 'MIC_RAW', 'OPERATOR_FACE'] as const;

export type VigilEnvKey = (typeof VIGIL_ENV_KEYS)[number];

export type VigilEnvName =
  | `VITE_VULPINE_VIGIL_${VigilEnvKey}`
  | `VITE_CODEC_${VigilEnvKey}`
  | `VITE_VULPINE_GATEWAY_${GatewayEnvKey}`;

export type VigilEnvSource = Partial<Record<VigilEnvName, unknown>> & { readonly MODE?: string };

function present(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  try {
    const text = String(value);
    return text === '' ? undefined : text;
  } catch {
    // REASON: Non-coercible env values (e.g. null-prototype objects) degrade cleanly to undefined.
    return undefined;
  }
}

export function vigilEnv(env: VigilEnvSource, key: VigilEnvKey): string | undefined {
  // The older spelling is still read.
  return present(env[`VITE_VULPINE_VIGIL_${key}`]) ?? present(env[`VITE_CODEC_${key}`]);
}

/**
 * The gateway's build-time settings: `VITE_VULPINE_GATEWAY_<KEY>`.
 */
export const GATEWAY_ENV_KEYS = ['URL', 'AGENT', 'WORKSPACE', 'LOADOUT', 'PERSONA', 'MODEL', 'DEBUG_TRACES'] as const;

export type GatewayEnvKey = (typeof GATEWAY_ENV_KEYS)[number];

export function gatewayEnv(env: VigilEnvSource, key: GatewayEnvKey): string | undefined {
  return present(env[`VITE_VULPINE_GATEWAY_${key}`]);
}
