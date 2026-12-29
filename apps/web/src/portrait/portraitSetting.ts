/**
 * Which rig the real Vigil's support portrait draws.
 *
 * - `portrait` (the default): today's faces.
 * - `clip`: the vulpi fox, a clip rig whose folder (theme.json + assets/) is
 *   served from outside the repo, by default at the page's own
 *   `/clips`.
 *
 * - `live2d`: a Live2D Cubism model, served
 *   from the operator's disk by the dev server at `/live2d` (VULPINE_VIGIL_LIVE2D_DIR,
 *   src/live2d/serve.ts); with nothing served it shows "no Live2D model set".
 *
 * Read from the build-time `VITE_VULPINE_VIGIL_PORTRAIT` (portrait | clip | live2d) and
 * `VITE_VULPINE_VIGIL_CLIPS` (the folder URL), and for one page load from
 * `?portrait=` and `?clips=` (the URL wins). Both are Vite build-time names.
 */
import { clipsFolderParam, sanitizeAssetUrlParam } from './clipRigLoad';
import { DEFAULT_LIVE2D_PATH } from '../live2d/modelFiles';
import { hasUnsafeControlOrInvisible } from './webpSidecar';

const PORTRAIT_KINDS = ['portrait', 'clip', 'live2d', 'canvas', 'matrix'] as const;
export type PortraitKind = (typeof PORTRAIT_KINDS)[number];

/** The folder a clip rig reads when none is named: the `/clips` route on the page's own origin. */
export const DEFAULT_CLIPS_PATH = '/clips';

export type PortraitSetting =
  | { kind: 'portrait' }
  | { kind: 'clip'; folder: string }
  | { kind: 'live2d'; model: string }
  | { kind: 'canvas' }
  | { kind: 'matrix' };

export type PortraitSettingSource = {
  env: Record<string, string | boolean | number | null | undefined>;
  search: string;
  origin: string;
  /** The choice Operations → Look remembered in this browser (src/settings.ts); the URL wins over it, it wins over the build. */
  stored?: { kind?: unknown; folder?: unknown; model?: unknown } | null;
};

function text(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') return undefined;
  const s = String(value);
  return s.replace(/^ +| +$/g, '') === '' ? undefined : s;
}

/** A portrait kind's word, or undefined (the store reads the remembered word through it too). */
export function portraitKindOf(raw: string | undefined | null): PortraitKind | undefined {
  if (!raw || hasUnsafeControlOrInvisible(raw)) return undefined;
  const k = raw.replace(/^ +| +$/g, '').toLowerCase();
  return PORTRAIT_KINDS.find((kind) => kind === k);
}

/**
 * The setting for this page load: `?portrait=` / `?clips=`, then the stored choice, then the build. An unknown
 * kind reads as the default; a folder that is not http(s) refuses the clip rig.
 */
export function portraitSetting({ env, search, origin, stored = null }: PortraitSettingSource): PortraitSetting {
  const params = new URLSearchParams(search);
  const kind = portraitKindOf(params.get('portrait')) ?? portraitKindOf(text(stored?.kind)) ?? portraitKindOf(text(env.VITE_VULPINE_VIGIL_PORTRAIT)) ?? 'portrait';
  if (kind === 'live2d') {
    const fromUrl = params.get('live2d') ? live2dModelParam(search, origin) : undefined;
    if (fromUrl === null) return { kind: 'live2d', model: '' };
    const model = fromUrl ?? sanitizeAssetUrlParam(text(stored?.model) ?? text(env.VITE_VULPINE_VIGIL_LIVE2D) ?? DEFAULT_LIVE2D_PATH, origin);
    return { kind: 'live2d', model: model ?? '' };
  }
  if (kind === 'canvas' || kind === 'matrix') return { kind };
  if (kind !== 'clip') return { kind: 'portrait' };
  const fromUrl = params.get('clips') ? clipsFolderParam(search, origin) : undefined;
  if (fromUrl === null) return { kind: 'portrait' };
  const folder = text(stored?.folder) ?? text(env.VITE_VULPINE_VIGIL_CLIPS) ?? DEFAULT_CLIPS_PATH;
  const named = fromUrl ?? sanitizeAssetUrlParam(folder, origin);
  return named ? { kind: 'clip', folder: named } : { kind: 'portrait' };
}

/**
 * The Live2D model `?live2d=` names: a folder the dev server indexes or a model3.json, as an
 * http(s) URL or a path on this page's server; anything else (or nothing) is null.
 */
export function live2dModelParam(search: string, origin: string): string | null {
  return sanitizeAssetUrlParam(new URLSearchParams(search).get('live2d'), origin);
}

/**
 * The support portrait's effects pass in the real
 * Vigil, not only the showcase. `ascii` runs the ASCII pass (AsciiPass.tsx)
 * over whatever the portrait draws (the faces, or the clip rig, whose frames
 * are decoded for it); `none` (the default) runs nothing. Read from the
 * build-time `VITE_VULPINE_VIGIL_EFFECT` and, for one page load, `?effect=`
 * (the URL wins; an unknown value reads as the default). A Vite build-time
 * name like the two above.
 * Reduced motion still turns the pass off (PortraitScreen).
 */
const EFFECT_KINDS = ['none', 'ascii'] as const;
export type EffectSetting = (typeof EFFECT_KINDS)[number];

/** An effect's word, or undefined (the store reads the remembered word through it too). */
export function effectOf(raw: string | undefined | null): EffectSetting | undefined {
  if (!raw || hasUnsafeControlOrInvisible(raw)) return undefined;
  const k = raw.replace(/^ +| +$/g, '').toLowerCase();
  return EFFECT_KINDS.find((kind) => kind === k);
}

/** The effect for this page load: `?effect=` wins over the stored choice, which wins over the build's setting; an unknown value reads as `none`. */
export function effectSetting({ env, search, stored = null }: Pick<PortraitSettingSource, 'env' | 'search' | 'stored'>): EffectSetting {
  return effectOf(new URLSearchParams(search).get('effect')) ?? effectOf(text(stored?.kind)) ?? effectOf(text(env.VITE_VULPINE_VIGIL_EFFECT)) ?? 'none';
}
