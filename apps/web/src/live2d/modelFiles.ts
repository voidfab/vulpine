/**
 * What a Live2D Cubism model folder offers Vigil's `live2d` portrait,
 * read from the model's own files: the model3.json (its textures, its LipSync group, any Expressions it lists), the
 * VTube Studio vtube.json beside it (its expression hotkeys, its voice-volume mouth output, its idle animation), and
 * the folder index the dev server writes (`vulpine-live2d.json`: every exp3, motion3 and physics3 file it holds).
 *
 * Nothing here names a model: the expression options are the model's own `Emote-*` names (every expression when
 * none carries the prefix), the mouth parameter comes from the files, else Cubism's standard id by name. The model
 * and Cubism Core never enter git or a bundle; they load from the operator's disk at run time (src/live2d/serve.ts).
 */
import { parseExpression, type ExpressionDef } from './puppet.ts';
import { hasClipQueryOrFragment } from '../portrait/rig';
import { hasUnsafeControlOrInvisible, isPlainObject, isUnsafeRelativePath, ownProp } from '../portrait/webpSidecar';

/** The folder the portrait reads when none is named: the dev server's `/live2d` route (VULPINE_VIGIL_LIVE2D_DIR). */
export const DEFAULT_LIVE2D_PATH = '/live2d';
/** The index the dev server writes for a served folder (src/live2d/serve.ts). */
const LIVE2D_INDEX = 'vulpine-live2d.json';
/** The prefix that marks a model's emotes among its expressions (VTube Studio's habit; poses and toggles are not moods). */
const EMOTE_PREFIX = 'Emote-';
/** Cubism's standard mouth parameter ids, the fallback by name when the files name none. */
const STANDARD_MOUTH_PARAMS = ['ParamMouthOpenY', 'PARAM_MOUTH_OPEN_Y'] as const;
/** Cubism's standard mouth-form ids (round -1 to wide 1), the fallback by name. */
const STANDARD_MOUTH_FORM_PARAMS = ['ParamMouthForm', 'PARAM_MOUTH_FORM'] as const;

/** The dev server's index of a served model folder; paths are relative to the folder. */
export type Live2DIndex = {
  model: string;
  vtube?: string | null;
  expressions?: string[];
  motions?: string[];
  physics?: string | null;
  /** The Cubism Core script's URL on the same server (VULPINE_VIGIL_LIVE2D_CORE), when it serves one. */
  core?: string | null;
};

export type Live2DExpressionFile = { name: string; file: string };

/** Everything the portrait needs to load and drive the model; URLs are absolute. */
export type Live2DPlan = {
  name: string;
  modelUrl: string;
  folderUrl: string;
  expressions: Live2DExpressionFile[];
  /** The `expression` question's options: the model's Emote-* names (all expressions when none carries the prefix). */
  emotes: string[];
  /** The mouth parameter ids to try, in order (checked against the model's parameters once it loads). */
  mouthParams: string[];
  /** The mouth-form parameter ids to try, in order (absent from an older plan: no form drawn). */
  mouthFormParams?: string[];
  idleMotion: string | null;
  physics: string | null;
  core: string | null;
};

export type Live2DJsonValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly Live2DJsonValue[]
  | { [key: string]: Live2DJsonValue };

export type Live2DJson = Record<string, Live2DJsonValue>;
type Json = Live2DJson;

const isJsonRecord = (value: unknown): value is Json => isPlainObject(value);
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const MAX_ASSET_URL_CHARS = 256;
const DANGEROUS_SCHEME = /^(?:javascript|data|vbscript|file):/i;
const ENCODED_TRAVERSAL_OR_BACKSLASH = /%(?:2e|5c)/i;
const SCHEME_PREFIX = /^[a-zA-Z][a-zA-Z\d+\-.]*:/;
const HTTP_ORIGIN_PREFIX = /^https?:\/\//i;
const FALLBACK_ORIGIN = 'https://vulpine.invalid';

function hasTraversalOrBackslash(value: string): boolean {
  return value.includes('\\') || value.includes('..') || ENCODED_TRAVERSAL_OR_BACKSLASH.test(value);
}

/** A relative path inside a model folder: no scheme, no leading `/`, no `\\`, no `..`, no `?`/`#`, no control/bidi chars or encoded traversal. */
export function safeRelativeLive2DPath(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 512 || isUnsafeRelativePath(value)) return null;
  const raw = value.replace(/^ +| +$/g, '');
  if (!raw) return null;
  const cleaned = raw.replace(/^(?:\.\/)+/, '');
  if (!cleaned || cleaned.startsWith('/') || cleaned.includes('\\') || cleaned.includes('?') || cleaned.includes('#')) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(cleaned) || /%2e|%2f|%5c/i.test(cleaned)) return null;
  if (cleaned.split('/').some((part) => part === '..' || part === '.' || part === '')) return null;
  return cleaned;
}

export function sanitizeLive2DUrl(raw: string | null | undefined, origin: string): string | null {
  if (typeof raw !== 'string' || raw.length > MAX_ASSET_URL_CHARS || hasUnsafeControlOrInvisible(raw)) return null;
  const trimmed = raw.replace(/^ +| +$/g, '');
  if (!trimmed || trimmed.length > MAX_ASSET_URL_CHARS || trimmed.startsWith('//') || hasClipQueryOrFragment(trimmed)) return null;
  if (DANGEROUS_SCHEME.test(trimmed) || hasTraversalOrBackslash(trimmed)) return null;
  if (SCHEME_PREFIX.test(trimmed) && !HTTP_ORIGIN_PREFIX.test(trimmed)) return null;
  try {
    const decoded = decodeURIComponent(trimmed);
    const decodedTrimmed = decoded.replace(/^ +| +$/g, '');
    if (
      hasUnsafeControlOrInvisible(decoded)
      || hasTraversalOrBackslash(decoded)
      || DANGEROUS_SCHEME.test(decodedTrimmed)
      || (SCHEME_PREFIX.test(decodedTrimmed) && !HTTP_ORIGIN_PREFIX.test(decodedTrimmed))
    ) {
      return null;
    }
  } catch {
    // REASON: raw string may contain literal '%' sequences that are not valid URI escapes; raw checks above still apply
  }
  const hasHttpOrigin = typeof origin === 'string' && HTTP_ORIGIN_PREFIX.test(origin);
  if (!HTTP_ORIGIN_PREFIX.test(trimmed) && !hasHttpOrigin) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed, hasHttpOrigin ? origin : FALLBACK_ORIGIN);
  } catch {
    // REASON: malformed or non-http(s) URLs are rejected so neither script nor fetch resolves unsafe targets
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const sanitized = parsed.href.replace(/\/+$/, '');
  return hasClipQueryOrFragment(sanitized) ? null : sanitized;
}

/**
 * Where Cubism Core may load from: the page's own origin only. A model folder may be on another server, and its index
 * names the core, but the core runs as a script in this page; another origin's script would hold everything the page does.
 */
export function ownOriginCoreUrl(raw: string | null | undefined, origin: string): string | null {
  const safe = sanitizeLive2DUrl(raw, origin);
  if (!safe) return null;
  try {
    return new URL(safe).origin === new URL(origin).origin ? safe : null;
  } catch {
    // REASON: a page with no origin of its own (a file, a test without one) has no server to trust a script from
    return null;
  }
}

function sanitizeFolderUrl(folder: string): string | null {
  if (typeof folder !== 'string') return null;
  const trimmed = folder.replace(/^ +| +$/g, '');
  const currentOrigin = typeof globalThis.location?.origin === 'string' && HTTP_ORIGIN_PREFIX.test(globalThis.location.origin)
    ? globalThis.location.origin
    : FALLBACK_ORIGIN;
  const sanitized = sanitizeLive2DUrl(folder, currentOrigin);
  if (!sanitized) return null;
  return HTTP_ORIGIN_PREFIX.test(trimmed) ? sanitized : trimmed.replace(/\/+$/, '') || '/';
}

/** An expression's name: its file's base name without `.exp3.json` (`expression/Emote-HAPPY.exp3.json` → `Emote-HAPPY`). */
function expressionName(file: string): string {
  const last = file.split('/').pop() ?? file;
  return last.replace(/\.exp3\.json$/i, '').replace(/\.json$/i, '');
}

/** A path inside the folder joined to the folder's URL (the files' own `/` separators kept, each segment encoded). */
function folderUrl(folder: string, file: string): string {
  const base = folder.replace(/\/+$/, '');
  return `${base}/${file.replace(/^\.?\/+/, '').split('/').map(encodeURIComponent).join('/')}`;
}

/**
 * The model's expressions, each file once: the model3.json's own `Expressions`, then the vtube.json's
 * ToggleExpression hotkeys, then the folder index's exp3 files. Pure.
 */
export function modelExpressions(model3: unknown, vtube: unknown, index: Live2DIndex | null): Live2DExpressionFile[] {
  const seen = new Set<string>();
  const out: Live2DExpressionFile[] = [];
  const add = (rawFile: string | null, name?: string | null) => {
    const file = safeRelativeLive2DPath(rawFile);
    if (!file || !/\.exp3\.json$/i.test(file)) return;
    const key = file.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ name: name ?? expressionName(file), file });
  };
  const refs = ownProp(model3, 'FileReferences');
  for (const entry of list(ownProp(refs, 'Expressions'))) {
    if (isPlainObject(entry)) add(text(ownProp(entry, 'File')), text(ownProp(entry, 'Name')));
  }
  for (const hotkey of list(ownProp(vtube, 'Hotkeys'))) {
    if (ownProp(hotkey, 'Action') === 'ToggleExpression') add(text(ownProp(hotkey, 'File')));
  }
  for (const file of list(ownProp(index, 'expressions'))) add(text(file));
  // a vtube hotkey names its file without the folder; the index names it with: one entry per base name
  const byName = new Map<string, Live2DExpressionFile>();
  for (const entry of out) {
    const known = byName.get(entry.name);
    if (!known || (!known.file.includes('/') && entry.file.includes('/'))) byName.set(entry.name, entry);
  }
  return out.filter((entry) => byName.get(entry.name) === entry);
}

/** The `expression` question's options: the names carrying the prefix, in the model's order; every name when none does. */
export function emoteOptions(expressions: readonly Live2DExpressionFile[], prefix: string = EMOTE_PREFIX): string[] {
  const names = expressions.map((entry) => entry.name);
  const emotes = names.filter((name) => name.startsWith(prefix));
  return emotes.length ? emotes : names;
}

/**
 * The mouth parameter ids to try, in order: the model3.json's LipSync group, the vtube.json's outputs for a
 * voice-volume input, then Cubism's standard id by name. Pure; the first one the model has wins (`resolveMouthParam`).
 */
export function mouthParamCandidates(model3: unknown, vtube: unknown): string[] {
  const out: string[] = [];
  const add = (id: string | null) => { if (id && !out.includes(id)) out.push(id); };
  for (const group of list(ownProp(model3, 'Groups'))) {
    if (ownProp(group, 'Target') === 'Parameter' && ownProp(group, 'Name') === 'LipSync') {
      for (const id of list(ownProp(group, 'Ids'))) add(text(id));
    }
  }
  for (const setting of list(ownProp(vtube, 'ParameterSettings'))) {
    if (/^VoiceVolume/i.test(text(ownProp(setting, 'Input')) ?? '')) add(text(ownProp(setting, 'OutputLive2D')));
  }
  for (const id of STANDARD_MOUTH_PARAMS) add(id);
  return out;
}

/**
 * The mouth-form parameter ids to try, in order: the vtube.json's outputs for a voice-frequency
 * input (VTube Studio's lip sync on the voice's pitch: round to wide), then Cubism's standard id by name. Pure; the
 * first one the model has wins (`resolveMouthParam`).
 */
export function mouthFormCandidates(vtube: unknown): string[] {
  const out: string[] = [];
  const add = (id: string | null) => { if (id && !out.includes(id)) out.push(id); };
  for (const setting of list(ownProp(vtube, 'ParameterSettings'))) {
    if (/^VoiceFrequency/i.test(text(ownProp(setting, 'Input')) ?? '')) add(text(ownProp(setting, 'OutputLive2D')));
  }
  for (const id of STANDARD_MOUTH_FORM_PARAMS) add(id);
  return out;
}

/** The mouth parameter the model has: the first candidate among its parameter ids, else null (no mouth drawn). */
export function resolveMouthParam(candidates: readonly string[], parameterIds: readonly string[]): string | null {
  const ids = new Set(parameterIds);
  return candidates.find((id) => ids.has(id)) ?? null;
}

/** The idle motion: the vtube.json's IdleAnimation, else a motion3 named Idle in the index. */
function idleMotion(vtube: unknown, index: Live2DIndex | null): string | null {
  const idleFromIndex = list(ownProp(index, 'motions')).find(
    (file): file is string => typeof file === 'string' && /(^|\/)idle\.motion3\.json$/i.test(file),
  );
  return safeRelativeLive2DPath(ownProp(ownProp(vtube, 'FileReferences'), 'IdleAnimation'))
    ?? safeRelativeLive2DPath(idleFromIndex)
    ?? null;
}

/** The physics: the model3.json's own, else the index's one physics3 file. */
function physicsFile(model3: unknown, index: Live2DIndex | null): string | null {
  return safeRelativeLive2DPath(ownProp(ownProp(model3, 'FileReferences'), 'Physics'))
    ?? safeRelativeLive2DPath(ownProp(index, 'physics'))
    ?? null;
}

/** The plan for a model3.json at `modelUrl` (its folder the URL's directory), from its files. Pure. */
export function live2dPlan(modelUrl: string, model3: unknown, vtube: unknown, index: Live2DIndex | null, origin: string): Live2DPlan {
  const folder = modelUrl.replace(/\/[^/]*$/, '');
  const expressions = modelExpressions(model3, vtube, index);
  const core = text(ownProp(index, 'core'));
  return {
    name: expressionName(modelUrl).replace(/\.model3$/i, ''),
    modelUrl,
    folderUrl: folder,
    expressions,
    emotes: emoteOptions(expressions),
    mouthParams: mouthParamCandidates(model3, vtube),
    mouthFormParams: mouthFormCandidates(vtube),
    idleMotion: idleMotion(vtube, index),
    physics: physicsFile(model3, index),
    core: ownOriginCoreUrl(core, origin),
  };
}

/**
 * The settings object the renderer loads (pixi-live2d-display reads a model3.json object with its `url`): the
 * model's own, with the physics and the idle motion the plan found written in when the model3.json lists neither.
 * Expressions are not written in: the portrait blends them itself (puppet.ts), so the renderer never plays one.
 */
export function rendererSettings(plan: Live2DPlan, model3: Json): Json {
  const rawRefs = ownProp(model3, 'FileReferences');
  const refs: Json = isJsonRecord(rawRefs) ? { ...rawRefs } : {};
  delete refs.Expressions;
  if (!ownProp(refs, 'Physics') && plan.physics) refs.Physics = plan.physics;
  if (plan.idleMotion) {
    const rawMotions = ownProp(refs, 'Motions');
    const motions: Json = isJsonRecord(rawMotions) ? { ...rawMotions } : {};
    const idle = ownProp(motions, 'Idle');
    if (!Array.isArray(idle) || !idle.length) motions.Idle = [{ File: plan.idleMotion }];
    refs.Motions = motions;
  }
  return { ...model3, FileReferences: refs, url: plan.modelUrl };
}

const MAX_LIVE2D_JSON_BYTES = 2 * 1024 * 1024;

/** The fetches a load makes; a test passes its own. */
export type Live2DFetch = (url: string) => Promise<{
  ok: boolean;
  headers: { get(name: string): string | null };
  body?: { cancel(): Promise<unknown> } | null;
  json(): Promise<unknown>;
}>;

async function fetchJson(fetchImpl: Live2DFetch, url: string): Promise<unknown | null> {
  try {
    const response = await fetchImpl(url);
    const cl = Number(response.headers.get('content-length') ?? '');
    // a dev server's page fallback answers 200 with HTML: that is not the file
    if (!response.ok || (response.headers.get('content-type') ?? '').startsWith('text/html') || (Number.isFinite(cl) && cl > MAX_LIVE2D_JSON_BYTES)) {
      await response.body?.cancel().catch(() => {
        // REASON: best-effort body cancel on rejected Live2D JSON fetch.
      });
      return null;
    }
    return await response.json();
  } catch {
    // REASON: an unreachable or unparsable file is absent: the plan reads without it (no model is the hint's case)
    return null;
  }
}

function parseIndex(value: unknown): Live2DIndex | null {
  if (!isPlainObject(value)) return null;
  const model = safeRelativeLive2DPath(ownProp(value, 'model'));
  if (!model) return null;
  const files = (key: string) => list(ownProp(value, key)).map(safeRelativeLive2DPath).filter((file): file is string => !!file);
  return {
    model,
    vtube: safeRelativeLive2DPath(ownProp(value, 'vtube')),
    expressions: files('expressions'),
    motions: files('motions'),
    physics: safeRelativeLive2DPath(ownProp(value, 'physics')),
    core: text(ownProp(value, 'core')),
  };
}

/** The emotes' exp3 files as expressions (an emote whose file does not load is left out). */
export async function loadExpressionDefs(plan: Live2DPlan, fetchImpl: Live2DFetch = fetch): Promise<ExpressionDef[]> {
  const safeFolder = sanitizeFolderUrl(plan.folderUrl);
  if (!safeFolder) return [];
  const byName = new Map(plan.expressions.map((entry) => [entry.name, entry.file]));
  const defs = await Promise.all(plan.emotes.map(async (name) => {
    const file = safeRelativeLive2DPath(byName.get(name));
    const json = file ? await fetchJson(fetchImpl, folderUrl(safeFolder, file)) : null;
    return json ? parseExpression(name, json) : null;
  }));
  return defs.filter((def): def is ExpressionDef => !!def);
}

export type Live2DLoad = { plan: Live2DPlan; model3: Json } | { plan: null; note: string };

/** The status line when nothing is served at the path (the Look tab's line and the portrait's hint). */
export const NO_LIVE2D_MODEL = 'no Live2D model set';

/**
 * The model at `source`: a folder the dev server indexes (`<folder>/vulpine-live2d.json`), or a model3.json URL
 * (its folder's index read when there is one). No index and no model3.json: `NO_LIVE2D_MODEL`.
 */
export async function loadLive2DPlan(source: string, origin: string, fetchImpl: Live2DFetch = fetch): Promise<Live2DLoad> {
  const sanitized = sanitizeLive2DUrl(source, origin);
  if (!sanitized) return { plan: null, note: NO_LIVE2D_MODEL };
  const direct = /\.model3\.json$/i.test(sanitized);
  const folder = direct ? sanitized.replace(/\/[^/]*$/, '') : sanitized;
  const index = parseIndex(await fetchJson(fetchImpl, `${folder}/${LIVE2D_INDEX}`));
  const modelUrl = direct ? sanitized : index ? folderUrl(folder, index.model) : null;
  if (!modelUrl) return { plan: null, note: NO_LIVE2D_MODEL };
  const model3 = await fetchJson(fetchImpl, modelUrl);
  if (!isJsonRecord(model3)) return { plan: null, note: direct ? `${NO_LIVE2D_MODEL} (no model3.json at ${sanitized})` : NO_LIVE2D_MODEL };
  const vtubeFile = index?.vtube ?? null;
  const vtube = vtubeFile ? await fetchJson(fetchImpl, folderUrl(folder, vtubeFile)) : null;
  return { plan: live2dPlan(modelUrl, model3, vtube, index, origin), model3 };
}
