/**
 * Vigil's options drawer, remembered per browser and mirrored by
 * the URL. Every feature (the fox, roam, the ASCII pass, observe) has a labeled control in
 * Operations; this store is what those controls read and write.
 *
 * - One localStorage key per setting, each with a version (`vigil.<name>.v1`, beside the older `codec.*` keys).
 * - The URL parameters that already parse (`?portrait`, `?clips`, `?roamAfter`, `?effect`, `?observe`) win for the
 *   page load that carries them, as `?frame=` does; a change in Operations is written back to both, so the address
 *   bar always reproduces the look on screen.
 * - With nothing in the URL or the browser, the build's `VITE_VULPINE_VIGIL_*` values stay the default.
 * - Look → Effect → "Decode at the cell's scale" (`vigil.decode.v1`, `?composeAtScale=0|1`):
 *   how the fox's frames are decoded for the ASCII pass, on by default (src/portrait/clipFrames.ts).
 * - Session → Panel → "Panels" (in the conversation / floating / both) and "Panel look" (graphite,
 *   field kit, porcelain), `vigil.panels.v1`, `?panels=` and `?panelLook=`.
 * - Look → Support portrait → "Avatar follows replies" (`vigil.motionPlan.v1`, `?motionPlan=0`
 *   when off) and Session → Room (`vigil.room.v1`, `?room=`), the Glyph's motion-plan switch and room row.
 * - Session → Panel → "Open on a show" (`vigil.openOnShow.v1`, `?openOnShow=0` when off): a new
 *   panel opens the closed conversation log when panels draw only there (src/render/openOnShow.ts), on by default.
 * - Look → Support portrait → "Hood" (`vigil.avatarHood.v1`, `?hood=0` when off): the hood the Live2D
 *   model wears when it has one (src/live2d/hood.ts), on by default.
 *
 * Pure but for `persistVigilSetting`, which takes its storage and history as arguments.
 */
import { hasLoneSurrogate } from '@voidfab/vulpine-voice-client';
import { isPanelLook, PANEL_LOOKS, type PanelLook } from '@voidfab/vulpine-voice-ui-state';
import { asciiUniforms, DEFAULT_ASCII_UNIFORMS } from './effects/asciiShader';
import { CLIP_COMPOSE_AT_SCALE } from './portrait/clipFrames';
import { roamAfterParam } from './portrait/clipRigLoad';
import { RIG_ROAM_AFTER_MS } from './portrait/manifest';
import { DEFAULT_LIVE2D_PATH } from './live2d/modelFiles';
import { DEFAULT_CLIPS_PATH, effectOf, portraitKindOf, portraitSetting, type EffectSetting, type PortraitKind, type PortraitSetting } from './portrait/portraitSetting';
import { isPlainObject, ownProp } from './portrait/webpSidecar';
import { hasUnsafeControlOrInvisible } from './portrait/webpSidecar';
import { observeParam } from './session/observeSession';
import { motionPlanParam, parseBooleanQueryParam, roomLabel } from './session/sessionChoices';
import { openOnShowParam } from './render/openOnShow';
import { hoodParam } from './live2d/hood';

type JsonValue = string | number | boolean | null | undefined | readonly JsonValue[] | { [key: string]: JsonValue };
type JsonRecord = Record<string, JsonValue>;

/** The browser storage the store reads and writes (localStorage; null in a private window that refuses it). */
export type SettingsStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** One key per setting, each versioned: a later shape takes a new key and leaves the old one unread. */
export const SETTING_KEYS = {
  portrait: 'vigil.portrait.v1',
  roamAfterMs: 'vigil.roamAfter.v1',
  effect: 'vigil.effect.v1',
  observe: 'vigil.observe.v1',
  decode: 'vigil.decode.v1',
  panels: 'vigil.panels.v1',
  motionPlan: 'vigil.motionPlan.v1',
  room: 'vigil.room.v1',
  openOnShow: 'vigil.openOnShow.v1',
  avatarHood: 'vigil.avatarHood.v1',
} as const;

/**
 * Look → Support portrait: the faces, the fox from a clip folder, or a Live2D model from a served folder or
 * model3.json (each as typed, kept while another portrait draws).
 */
export type PortraitChoice = { kind: PortraitKind; folder: string; model: string };
/** Look → Effect: none, or the ASCII pass with its three knobs. */
export type EffectChoice = { kind: EffectSetting; cell: number; tint: number; scanlines: number };
/** Session → Observe: follow another session read only; an empty id lets the gateway pick the sole live session. */
export type ObserveChoice = { on: boolean; sessionId: string };
/** Look → Effect → Decode at the cell's scale: the fox's frames decoded at the size the cells read, or full size. */
export type DecodeChoice = { composeAtScale: boolean };

/** Where a panel shows — under its turn in the conversation log and floating (both), only in
 * the log (inline), or only floating — and the panel look (graphite: the dark frame as it was; field kit; porcelain). */
const PANEL_PLACEMENTS = ['both', 'inline', 'floating'] as const;
export type PanelPlacement = (typeof PANEL_PLACEMENTS)[number];
/** The looks are the panel kit's own list, re-exported since the join. */
export { PANEL_LOOKS, type PanelLook };
/** Session → Panel: the placement and the look. */
export type PanelsChoice = { placement: PanelPlacement; look: PanelLook };
export const DEFAULT_PANELS: PanelsChoice = { placement: 'both', look: 'graphite' };
const isPlacement = (value: unknown): value is PanelPlacement => PANEL_PLACEMENTS.some((placement) => placement === value);

export type VigilSettings = {
  portrait: PortraitChoice;
  /** Look → Support portrait → Roam after: the fox's idle wait before it walks (0 never). */
  roamAfterMs: number;
  effect: EffectChoice;
  observe: ObserveChoice;
  decode: DecodeChoice;
  /** Session → Panel → Panels and Panel look. */
  panels: PanelsChoice;
  /** Look → Support portrait → Avatar follows replies (the motion-plan switch), on by default. */
  motionPlan: boolean;
  /** Session → Room, the label this page declares at hello ('' the gateway's default). */
  room: string;
  /** Session → Panel → Open on a show, on by default. */
  openOnShow: boolean;
  /** Look → Support portrait → Hood, the Live2D model's hood, on by default. */
  avatarHood: boolean;
};
export type VigilSettingName = keyof VigilSettings;

/** The Roam after choices (ms): off, 10 s, 45 s (the rig's own default), 5 min. */
export const ROAM_AFTER_CHOICES: readonly number[] = [0, 10_000, RIG_ROAM_AFTER_MS, 300_000];

/** The longest session id the wire takes (observeParam's bound). */
const SESSION_ID_MAX = 64;
const MAX_STORED_JSON_CHARS = 8192;
const MAX_PORTRAIT_PATH_CHARS = 256;
const MAX_PORTRAIT_DECODE_PASSES = 4;
const ROAM_AFTER_MAX_MS = 3_600_000;
const URI_SCHEME_PREFIX = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const HTTP_URL_PREFIX = /^https?:\/\//i;
const ENCODED_TRAVERSAL = /%2e|%5c/i;

export type SettingsSource = {
  env: Record<string, string | boolean | number | null | undefined>;
  search: string;
  origin: string;
  storage: SettingsStorage | null;
};

function readJson(storage: SettingsStorage | null, key: string): JsonRecord | null {
  try {
    const raw = storage?.getItem(key);
    if (!raw || raw.length > MAX_STORED_JSON_CHARS) return null;
    const value: unknown = JSON.parse(raw);
    // SAFETY: runtime guard verifies value is a non-null non-array object
    return isPlainObject(value) ? value as JsonRecord : null;
  } catch {
    // REASON: malformed stored JSON or denied storage access falls back to null
    return null;
  }
}

function word(value: unknown): string | undefined {
  if (typeof value !== 'string' || hasUnsafeControlOrInvisible(value) || hasLoneSurrogate(value)) return undefined;
  const trimmed = value.replace(/^ +| +$/g, '');
  return trimmed !== '' ? trimmed : undefined;
}

function isHttpProtocol(protocol: string): boolean {
  return protocol === 'http:' || protocol === 'https:';
}

function parseHttpOrigin(origin: string | undefined): URL | null {
  if (!origin) return null;
  try {
    const base = new URL(origin);
    return isHttpProtocol(base.protocol) ? base : null;
  } catch {
    // REASON: invalid page origin fails closed
    return null;
  }
}

function hasUnsafePathSyntax(trimmed: string): boolean {
  return !trimmed || trimmed.startsWith('//') || trimmed.includes('\\') || trimmed.includes('..') || ENCODED_TRAVERSAL.test(trimmed);
}

function decodePortraitOnce(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    // REASON: raw path may contain literal '%' sequences that are not valid URI escapes
    return null;
  }
}

function hasUnsafeDecodedPortraitPath(raw: string): boolean {
  let current = raw;
  for (let pass = 0; pass < MAX_PORTRAIT_DECODE_PASSES; pass += 1) {
    if (hasUnsafeControlOrInvisible(current) || hasLoneSurrogate(current)) return true;
    const trimmed = current.replace(/^ +| +$/g, '');
    if (hasUnsafePathSyntax(trimmed)) return true;
    const next = decodePortraitOnce(current);
    if (next === null || next === current) break;
    current = next;
  }
  return false;
}

function validateHttpPortraitUrl(trimmed: string, origin: string | undefined, allowCrossOriginHttp: boolean): string | undefined {
  if (!HTTP_URL_PREFIX.test(trimmed)) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (!isHttpProtocol(parsed.protocol) || parsed.username !== '' || parsed.password !== '') return undefined;
    if (allowCrossOriginHttp) return trimmed;
    const base = parseHttpOrigin(origin);
    return base && parsed.origin === base.origin ? trimmed : undefined;
  } catch {
    // REASON: malformed portrait URL or invalid origin fails closed
    return undefined;
  }
}

function validateRelativePortraitPath(trimmed: string, origin: string | undefined): string | undefined {
  if (!origin) return trimmed;
  const base = parseHttpOrigin(origin);
  if (!base) return undefined;
  try {
    return new URL(trimmed, base).origin === base.origin ? trimmed : undefined;
  } catch {
    // REASON: relative portrait path that cannot resolve against page origin fails closed
    return undefined;
  }
}

function safePortraitPath(value: unknown, origin?: string, allowCrossOriginHttp = false): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_PORTRAIT_PATH_CHARS || hasUnsafeDecodedPortraitPath(value)) return undefined;
  const trimmed = value.replace(/^ +| +$/g, '');
  return URI_SCHEME_PREFIX.test(trimmed)
    ? validateHttpPortraitUrl(trimmed, origin, allowCrossOriginHttp)
    : validateRelativePortraitPath(trimmed, origin);
}

function sanitizeRoamAfterMs(ms: unknown): number {
  return typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 && ms <= ROAM_AFTER_MAX_MS ? Math.round(ms) : RIG_ROAM_AFTER_MS;
}

function finiteNumberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function sanitizeEffect(choice: Partial<EffectChoice> | JsonRecord | null | undefined): Pick<EffectChoice, 'cell' | 'tint' | 'scanlines'> {
  const knobs = asciiUniforms({
    cell: finiteNumberOr(ownProp(choice, 'cell'), DEFAULT_ASCII_UNIFORMS.cell),
    tint: finiteNumberOr(ownProp(choice, 'tint'), DEFAULT_ASCII_UNIFORMS.tint),
    scanlines: finiteNumberOr(ownProp(choice, 'scanlines'), DEFAULT_ASCII_UNIFORMS.scanlines),
  });
  return { cell: knobs.cell, tint: knobs.tint, scanlines: knobs.scanlines };
}

function sanitizeRoom(value: unknown): string | null {
  if (typeof value !== 'string' || hasUnsafeControlOrInvisible(value)) return null;
  return roomLabel(value);
}

function firstPortraitKind(candidates: readonly unknown[]): PortraitKind {
  for (const candidate of candidates) {
    const kind = portraitKindOf(word(candidate));
    if (kind !== undefined) return kind;
  }
  return 'portrait';
}

function firstPortraitPath(candidates: readonly unknown[], origin: string, fallback: string): string {
  for (const candidate of candidates) {
    const safe = safePortraitPath(candidate, origin);
    if (safe !== undefined) return safe;
  }
  return fallback;
}

function storedPortrait(source: SettingsSource): PortraitChoice {
  const stored = readJson(source.storage, SETTING_KEYS.portrait);
  const params = new URLSearchParams(source.search);
  return {
    kind: firstPortraitKind([params.get('portrait'), ownProp(stored, 'kind'), source.env.VITE_VULPINE_VIGIL_PORTRAIT]),
    folder: firstPortraitPath([params.get('clips'), ownProp(stored, 'folder'), source.env.VITE_VULPINE_VIGIL_CLIPS], source.origin, DEFAULT_CLIPS_PATH),
    model: firstPortraitPath([params.get('live2d'), ownProp(stored, 'model'), source.env.VITE_VULPINE_VIGIL_LIVE2D], source.origin, DEFAULT_LIVE2D_PATH),
  };
}

function storedRoamAfter(source: SettingsSource): number {
  const rawUrl = new URLSearchParams(source.search).get('roamAfter');
  if (rawUrl !== null && !hasUnsafeControlOrInvisible(rawUrl)) {
    const fromUrl = roamAfterParam(source.search);
    if (fromUrl !== null) return fromUrl;
  }
  return sanitizeRoamAfterMs(ownProp(readJson(source.storage, SETTING_KEYS.roamAfterMs), 'ms'));
}

function storedEffect(source: SettingsSource): EffectChoice {
  const stored = readJson(source.storage, SETTING_KEYS.effect);
  const kind = effectOf(word(new URLSearchParams(source.search).get('effect')))
    ?? effectOf(word(ownProp(stored, 'kind')))
    ?? effectOf(word(source.env.VITE_VULPINE_VIGIL_EFFECT))
    ?? 'none';
  return { kind, ...sanitizeEffect(stored) };
}

function validSessionId(id: string): boolean {
  return id.length <= SESSION_ID_MAX && !hasUnsafeControlOrInvisible(id) && !hasLoneSurrogate(id);
}

function cleanSessionId(value: unknown): string | null {
  if (typeof value !== 'string' || hasUnsafeControlOrInvisible(value) || hasLoneSurrogate(value)) return null;
  const trimmed = value.replace(/^ +| +$/g, '');
  return validSessionId(trimmed) ? trimmed : null;
}

/** The remembered observe choice alone (no URL): what a page without `?observe` binds as. */
export function storedObserve(storage: SettingsStorage | null): ObserveChoice {
  const stored = readJson(storage, SETTING_KEYS.observe);
  return { on: ownProp(stored, 'on') === true, sessionId: cleanSessionId(ownProp(stored, 'sessionId')) ?? '' };
}

function observeChoice(source: SettingsSource): ObserveChoice {
  const fromUrl = observeParam(source.search);
  if (fromUrl === true) return { on: true, sessionId: '' };
  if (typeof fromUrl === 'string' && validSessionId(fromUrl)) return { on: true, sessionId: fromUrl };
  return storedObserve(source.storage);
}

/** `?composeAtScale=0|1` (also false/true, off/on); null when absent or another word. */
export function composeAtScaleParam(search: string): boolean | null {
  return parseBooleanQueryParam(search, 'composeAtScale');
}

function storedDecode(source: SettingsSource): DecodeChoice {
  const fromUrl = composeAtScaleParam(source.search);
  if (fromUrl !== null) return { composeAtScale: fromUrl };
  const stored = ownProp(readJson(source.storage, SETTING_KEYS.decode), 'composeAtScale');
  return { composeAtScale: typeof stored === 'boolean' ? stored : CLIP_COMPOSE_AT_SCALE };
}

function pickValidated<T>(candidates: readonly unknown[], guard: (value: unknown) => value is T, fallback: T): T {
  for (const candidate of candidates) {
    if (guard(candidate)) return candidate;
  }
  return fallback;
}

/** `?panels=both|inline|floating` and `?panelLook=graphite|field-kit|porcelain` win; then this browser; then both, graphite. */
export function storedPanels(source: Pick<SettingsSource, 'search' | 'storage'>): PanelsChoice {
  const params = new URLSearchParams(source.search);
  const stored = readJson(source.storage, SETTING_KEYS.panels);
  return {
    placement: pickValidated([params.get('panels'), ownProp(stored, 'placement')], isPlacement, DEFAULT_PANELS.placement),
    look: pickValidated([params.get('panelLook'), ownProp(stored, 'look')], isPanelLook, DEFAULT_PANELS.look),
  };
}

function readBooleanSetting(
  source: Pick<SettingsSource, 'search' | 'storage'>,
  param: string,
  parseParam: (search: string) => boolean | null,
  key: string,
): boolean {
  const rawUrl = new URLSearchParams(source.search).get(param);
  if (rawUrl !== null && !hasUnsafeControlOrInvisible(rawUrl)) {
    const fromUrl = parseParam(source.search);
    if (fromUrl !== null) return fromUrl;
  }
  return ownProp(readJson(source.storage, key), 'on') !== false;
}

/** `?motionPlan=0|1` wins; then this browser; then on (features ship on). */
export function storedMotionPlan(source: Pick<SettingsSource, 'search' | 'storage'>): boolean {
  return readBooleanSetting(source, 'motionPlan', motionPlanParam, SETTING_KEYS.motionPlan);
}

/** `?openOnShow=0|1` wins; then this browser; then on (features ship on). */
export function storedOpenOnShow(source: Pick<SettingsSource, 'search' | 'storage'>): boolean {
  return readBooleanSetting(source, 'openOnShow', openOnShowParam, SETTING_KEYS.openOnShow);
}

/** `?hood=0|1` wins; then this browser; then on. */
export function storedAvatarHood(source: Pick<SettingsSource, 'search' | 'storage'>): boolean {
  return readBooleanSetting(source, 'hood', hoodParam, SETTING_KEYS.avatarHood);
}

/** `?room=<label>` wins; then this browser; then '' (the gateway's default room). */
export function storedRoom(source: Pick<SettingsSource, 'search' | 'storage'>): string {
  const rawUrl = new URLSearchParams(source.search).get('room');
  const fromUrl = rawUrl !== null ? sanitizeRoom(rawUrl) : null;
  if (fromUrl !== null) return fromUrl;
  return sanitizeRoom(ownProp(readJson(source.storage, SETTING_KEYS.room), 'room')) ?? '';
}

/** Every option for this page load: the URL, then this browser, then the build, then the defaults. */
export function readVigilSettings(source: SettingsSource): VigilSettings {
  return {
    portrait: storedPortrait(source), roamAfterMs: storedRoamAfter(source), effect: storedEffect(source), observe: observeChoice(source),
    decode: storedDecode(source), panels: storedPanels(source), motionPlan: storedMotionPlan(source), room: storedRoom(source),
    openOnShow: storedOpenOnShow(source), avatarHood: storedAvatarHood(source),
  };
}

function hasValidPortraitTarget(choice: PortraitChoice, origin: string): boolean {
  if (choice.kind === 'clip') return safePortraitPath(choice.folder, origin, true) !== undefined;
  if (choice.kind === 'live2d') return safePortraitPath(choice.model, origin, true) !== undefined;
  return true;
}

/**
 * The rig setting a portrait choice draws: the faces, the fox from its folder, or `refused` when the folder is
 * neither an http(s) URL nor a path on this origin (clipsFolderParam's rule; the faces draw meanwhile).
 */
export function portraitSettingOf(choice: PortraitChoice, origin: string): PortraitSetting | 'refused' {
  if (!hasValidPortraitTarget(choice, origin)) return 'refused';
  const setting = portraitSetting({ env: {}, search: '', origin, stored: choice });
  if (choice.kind === 'live2d') return setting.kind === 'live2d' && setting.model ? setting : 'refused';
  return choice.kind === 'clip' && setting.kind !== 'clip' ? 'refused' : setting;
}

/** The observe switch a choice binds with (useVigilSession's `observeSwitch`): null off, true the gateway picks, else the id. */
export function observeSwitchOf(choice: ObserveChoice): string | true | null {
  if (!choice.on || typeof choice.sessionId !== 'string' || hasUnsafeControlOrInvisible(choice.sessionId) || hasLoneSurrogate(choice.sessionId)) return null;
  const id = choice.sessionId.replace(/^ +| +$/g, '');
  return id === '' ? true : validSessionId(id) ? id : null;
}

function portraitParams(portrait: PortraitChoice, origin?: string): Record<string, string | null> {
  const kind = portraitKindOf(word(portrait.kind)) ?? 'portrait';
  return {
    portrait: kind,
    clips: kind === 'clip' ? safePortraitPath(portrait.folder, origin) ?? null : null,
    live2d: kind === 'live2d' ? safePortraitPath(portrait.model, origin) ?? null : null,
  };
}

function observeParams(observe: ObserveChoice): Record<string, string | null> {
  const target = observeSwitchOf(observe);
  return { observe: target === null ? null : target === true ? '' : target };
}

type SettingEncoder<R> = (settings: VigilSettings, origin?: string) => R;

const SETTING_PARAM_ENCODERS: Record<VigilSettingName, SettingEncoder<Record<string, string | null>>> = {
  portrait: (s, origin) => portraitParams(s.portrait, origin),
  roamAfterMs: (s) => ({ roamAfter: String(Math.round(sanitizeRoamAfterMs(s.roamAfterMs) / 1000)) }),
  effect: (s) => ({ effect: effectOf(word(s.effect.kind)) ?? 'none' }),
  observe: (s) => observeParams(s.observe),
  decode: (s) => ({ composeAtScale: s.decode.composeAtScale ? '1' : '0' }),
  panels: (s) => ({ panels: s.panels.placement, panelLook: s.panels.look }),
  motionPlan: (s) => ({ motionPlan: s.motionPlan ? null : '0' }),
  room: (s) => ({ room: sanitizeRoom(s.room) || null }),
  openOnShow: (s) => ({ openOnShow: s.openOnShow ? null : '0' }),
  avatarHood: (s) => ({ hood: s.avatarHood ? null : '0' }),
};

/** The URL parameters one setting mirrors (null removes the parameter). */
function settingParams(name: VigilSettingName, settings: VigilSettings, origin?: string): Record<string, string | null> {
  return SETTING_PARAM_ENCODERS[name](settings, origin);
}

function buildSearchWithSetting(search: string, name: VigilSettingName, settings: VigilSettings, origin?: string): string {
  const params = new URLSearchParams(search);
  for (const [key, value] of Object.entries(settingParams(name, settings, origin))) {
    if (value === null) params.delete(key);
    else params.set(key, value);
  }
  const text = params.toString().replace(/(^|&)observe=(?=&|$)/, '$1observe');
  return text ? `?${text}` : '';
}

/** The page's query with one setting's parameters written in (the rest kept as they were). */
export function searchWithSetting(search: string, name: VigilSettingName, settings: VigilSettings): string {
  return buildSearchWithSetting(search, name, settings);
}

const STORED_VALUE_ENCODERS: Record<VigilSettingName, SettingEncoder<unknown>> = {
  portrait: (s, origin) => ({
    kind: portraitKindOf(word(s.portrait.kind)) ?? 'portrait',
    folder: safePortraitPath(s.portrait.folder, origin) ?? DEFAULT_CLIPS_PATH,
    model: safePortraitPath(s.portrait.model, origin) ?? DEFAULT_LIVE2D_PATH,
  }),
  roamAfterMs: (s) => ({ ms: sanitizeRoamAfterMs(s.roamAfterMs) }),
  effect: (s) => ({ kind: effectOf(word(s.effect.kind)) ?? 'none', ...sanitizeEffect(s.effect) }),
  observe: (s) => ({ on: s.observe.on === true, sessionId: cleanSessionId(s.observe.sessionId) ?? '' }),
  decode: (s) => s.decode,
  panels: (s) => s.panels,
  motionPlan: (s) => ({ on: s.motionPlan }),
  room: (s) => ({ room: sanitizeRoom(s.room) ?? '' }),
  openOnShow: (s) => ({ on: s.openOnShow }),
  avatarHood: (s) => ({ on: s.avatarHood }),
};

/** The value one setting keeps in its storage key. */
function storedValue(name: VigilSettingName, settings: VigilSettings, origin?: string): unknown {
  return STORED_VALUE_ENCODERS[name](settings, origin);
}

export type SettingsTargets = {
  storage: SettingsStorage | null;
  location: Pick<Location, 'pathname' | 'search' | 'hash'>;
  history: Pick<History, 'replaceState'> | null;
};

/**
 * Remember one setting in this browser and write it into the address bar (replaceState: no reload, no new history
 * entry), so a reload or a shared link shows the same look. Returns the page's new query.
 */
export function persistVigilSetting(name: VigilSettingName, settings: VigilSettings, targets: SettingsTargets): string {
  const origin = 'origin' in targets.location && typeof targets.location.origin === 'string' ? targets.location.origin : undefined;
  try {
    targets.storage?.setItem(SETTING_KEYS[name], JSON.stringify(storedValue(name, settings, origin)));
  } catch { /* REASON: private window denies localStorage write; choice lasts this page */ }
  const search = buildSearchWithSetting(targets.location.search, name, settings, origin);
  try {
    targets.history?.replaceState(null, '', `${targets.location.pathname}${search}${targets.location.hash}`);
  } catch { /* REASON: sandboxed iframe denies replaceState; stored choice still holds */ }
  return search;
}

/**
 * Look → Support portrait's "send through the gateway" for the clip buttons, off by
 * default and remembered in this browser under its own versioned key (no URL parameter carries it).
 */
export const CLIP_ROUTE_KEY = 'vigil.clipRoute.v1';

/** Whether this browser sends the clip buttons through the gateway (anything but a stored `{gateway: true}` is off). */
export function storedClipRoute(storage: SettingsStorage | null): boolean {
  return ownProp(readJson(storage, CLIP_ROUTE_KEY), 'gateway') === true;
}

/** Remember the clip buttons' route in this browser (a private window that refuses it keeps the choice for the page). */
export function persistClipRoute(storage: SettingsStorage | null, gateway: boolean): void {
  try {
    storage?.setItem(CLIP_ROUTE_KEY, JSON.stringify({ gateway }));
  } catch { /* REASON: private window denies localStorage write; choice lasts this page */ }
}

/** The browser's localStorage, or null where reading it throws. */
export function browserStorage(): SettingsStorage | null {
  try {
    return typeof window === 'object' ? window.localStorage : null;
  } catch {
    // REASON: restricted browser security context denies localStorage access
    return null;
  }
}
