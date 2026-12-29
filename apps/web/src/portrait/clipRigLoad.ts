/**
 * A clip rig from a folder served outside the repo. The rig's art is never committed; the
 * showcase takes the folder from `?clips=<url>` and reads its theme.json at
 * run time. When the folder has no readable theme.json, the committed vulpi
 * state table is used with the folder's assets. The table is
 * vulpi v4 (rigs/vulpi-v4.json, no asset bytes; manifest id `vulpi v4`, the
 * theme's own name): ten clips, no waking clip, attention is the completion
 * pose, roam is the travel pose, juggling has its own clip.
 *
 * the folder's
 * `vulpine-webp.json` (written by `just apps::vigil-clip-webp`) is read once
 * beside theme.json; each clip it lists shows its q80 WebP copy in the
 * `<img>` (the rig's `pictures`), and the effects pass still decodes the
 * APNG. No sidecar, a 404 or a bad file: the APNGs alone, and no error line.
 */
import { hasLoneSurrogate, stripUnsafeEscapesAndInvisibles } from '@voidfab/vulpine-voice-client';
import vulpiV4 from './rigs/vulpi-v4.json';
import { manifestFromClawdTheme, validatePortraitManifest, type PersonaPortraitManifest } from './manifest';
import { clipUrl, hasClipQueryOrFragment, type VigilRig } from './rig';
import { isPlainObject, ownProp, parseWebpSidecar, sidecarPictures, WEBP_QUALITY, WEBP_SIDECAR } from './webpSidecar';
import { hasUnsafeControlOrInvisible } from './webpSidecar';

// SAFETY: committed vulpi-v4.json fixture conforms to PersonaPortraitManifest
export const VULPI_MANIFEST = vulpiV4 as PersonaPortraitManifest;

const MAX_ASSET_URL_CHARS = 256;
const MAX_DECODE_PASSES = 4;
const MAX_NOTE_WORD_CHARS = 128;
const MAX_CLIP_MANIFEST_BYTES = 1024 * 1024;
const ENCODED_TRAVERSAL_OR_BACKSLASH = /%(?:2e|5c)/i;
const FALLBACK_ORIGIN = 'https://vulpine.invalid';
const SCHEME_PREFIX = /^[a-zA-Z][a-zA-Z\d+\-.]*:/;
const HTTP_ORIGIN_PREFIX = /^https?:\/\/[^/]/i;
const INVALID_BASE_URL_PROBLEM = 'invalid clip rig baseUrl';
const ROAM_AFTER_PATTERN = /^\d+(?:\.\d+)?$/;
const ROAM_AFTER_MAX_LEN = 32;

/** The longest `?roamAfter=` the showcase takes (an hour). */
const ROAM_AFTER_MAX_S = 3600;

function trimSpaces(text: string): string {
  return text.replace(/^ +| +$/g, '');
}

function decodeUriOnce(text: string): string | null {
  try {
    return decodeURIComponent(text);
  } catch {
    // REASON: raw string may contain literal '%' sequences that are not valid URI escapes; raw checks still apply
    return null;
  }
}

function hasUnsafeAssetChars(text: string): boolean {
  if (hasUnsafeControlOrInvisible(text) || hasLoneSurrogate(text)) return true;
  return text.includes('\\') || text.includes('..') || ENCODED_TRAVERSAL_OR_BACKSLASH.test(text);
}

function hasDisallowedSchemeOrProtocolRelative(text: string): boolean {
  const trimmed = trimSpaces(text);
  if (!trimmed || trimmed.startsWith('//')) return true;
  return SCHEME_PREFIX.test(trimmed) && !HTTP_ORIGIN_PREFIX.test(trimmed);
}

function hasUnsafeAssetPass(raw: string): boolean {
  let current = raw;
  for (let pass = 0; pass < MAX_DECODE_PASSES; pass += 1) {
    if (hasUnsafeAssetChars(current) || hasDisallowedSchemeOrProtocolRelative(current)) return true;
    const next = decodeUriOnce(current);
    if (next === null || next === current) break;
    current = next;
  }
  return false;
}

function parseHttpAssetUrl(trimmed: string, origin: string): string | null {
  try {
    const parsed = new URL(trimmed, origin);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) return null;
    return parsed.href.replace(/\/+$/, '');
  } catch {
    // REASON: malformed asset URL parameter is rejected as null
    return null;
  }
}

export function sanitizeAssetUrlParam(raw: string | null, origin: string): string | null {
  if (typeof raw !== 'string' || typeof origin !== 'string') return null;
  if (raw.length > MAX_ASSET_URL_CHARS || hasUnsafeControlOrInvisible(origin)) return null;
  const trimmed = trimSpaces(raw);
  if (!trimmed || hasUnsafeAssetPass(raw)) return null;
  return parseHttpAssetUrl(trimmed, origin);
}

function currentLocationOrigin(): string {
  try {
    const origin = globalThis.location?.origin;
    return typeof origin === 'string' && HTTP_ORIGIN_PREFIX.test(origin) ? origin : FALLBACK_ORIGIN;
  } catch {
    // REASON: hostile location getter falls back to synthetic invalid origin
    return FALLBACK_ORIGIN;
  }
}

function sanitizeClipBaseUrl(baseUrl: string): string | null {
  if (typeof baseUrl !== 'string' || hasClipQueryOrFragment(baseUrl)) return null;
  const sanitized = sanitizeAssetUrlParam(baseUrl, currentLocationOrigin());
  if (sanitized === null || hasClipQueryOrFragment(sanitized)) return null;
  const trimmed = trimSpaces(baseUrl);
  const resolved = HTTP_ORIGIN_PREFIX.test(trimmed) ? sanitized : trimmed.replace(/\/+$/, '') || '/';
  return clipUrl(resolved, 'theme.json') ? resolved : null;
}

/** The rig folder named by `?clips=`: an http(s) URL or a same-origin path; anything else is refused (null). */
export function clipsFolderParam(search: string, origin: string): string | null {
  if (typeof search !== 'string') return null;
  const raw = new URLSearchParams(search).get('clips');
  if (raw === null || hasClipQueryOrFragment(raw)) return null;
  const sanitized = sanitizeAssetUrlParam(raw, origin);
  return sanitized !== null && !hasClipQueryOrFragment(sanitized) ? sanitized : null;
}

function isValidRoamAfterRaw(raw: string): boolean {
  if (hasUnsafeControlOrInvisible(raw) || hasLoneSurrogate(raw)) return false;
  const trimmed = trimSpaces(raw);
  return Boolean(trimmed) && trimmed.length <= ROAM_AFTER_MAX_LEN && ROAM_AFTER_PATTERN.test(trimmed);
}

/**
 * `?roamAfter=<seconds>` — the showcase's rig roams after
 * this much idle instead of RIG_ROAM_AFTER_MS (45 s), so a viewer can watch the
 * travel pose on demand; 0 never roams. Null when absent or not a number in
 * 0..3600.
 */
export function roamAfterParam(search: string): number | null {
  if (typeof search !== 'string') return null;
  const raw = new URLSearchParams(search).get('roamAfter');
  if (raw === null || !isValidRoamAfterRaw(raw)) return null;
  const seconds = Number(trimSpaces(raw));
  return Number.isFinite(seconds) && seconds >= 0 && seconds <= ROAM_AFTER_MAX_S ? Math.round(seconds * 1000) : null;
}

function clampRoamAfterMs(ms: unknown): number {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return 0;
  const clamped = Math.min(ROAM_AFTER_MAX_S * 1000, Math.max(0, ms));
  return clamped === 0 ? 0 : clamped;
}

function readOwnManifest(rig: ClipRigLoad['rig']): PersonaPortraitManifest | null {
  const manifest = ownProp(rig, 'manifest');
  if (!isPlainObject(manifest)) return null;
  const typed = rig.manifest;
  return typed === manifest ? typed : null;
}

function readOwnClips(manifest: PersonaPortraitManifest): NonNullable<PersonaPortraitManifest['clips']> | null {
  const clips = ownProp(manifest, 'clips');
  if (!isPlainObject(clips)) return null;
  const typed = manifest.clips;
  return typed && typed === clips ? typed : null;
}

/** The clip rig with its roam's idle wait set to `ms` (a manifest without a clips block is kept as is). */
export function withRoamAfter(rig: ClipRigLoad['rig'], ms: number): ClipRigLoad['rig'] {
  if (!isPlainObject(rig)) return rig;
  try {
    const manifest = readOwnManifest(rig);
    const clips = manifest ? readOwnClips(manifest) : null;
    if (!manifest || !clips) return rig;
    return { ...rig, manifest: { ...manifest, clips: { ...clips, roamAfterMs: clampRoamAfterMs(ms) } } };
  } catch {
    // REASON: hostile getter on rig or manifest fails closed without throwing
    return rig;
  }
}

export type ClipRigLoad = { rig: Extract<VigilRig, { kind: 'clip' }>; source: 'theme' | 'committed'; problems: string[] };

function collectClipFiles(record: unknown, out: Set<string>): void {
  if (!isPlainObject(record)) return;
  for (const key of Object.keys(record)) {
    const file = ownProp(ownProp(record, key), 'file');
    if (typeof file === 'string' && file.length > 0 && !hasUnsafeControlOrInvisible(file)) out.add(file);
  }
}

/** Every clip file a manifest draws (its states' and its reactions'), once each. */
export function manifestClipFiles(manifest: PersonaPortraitManifest): string[] {
  const clips = ownProp(manifest, 'clips');
  if (!isPlainObject(clips)) return [];
  const files = new Set<string>();
  collectClipFiles(ownProp(clips, 'states'), files);
  collectClipFiles(ownProp(clips, 'reactions'), files);
  return [...files];
}

function safeHeader(response: Response, name: string): string {
  try {
    return response?.headers?.get?.(name) ?? '';
  } catch {
    // REASON: hostile or malformed Response.headers fails closed to empty header
    return '';
  }
}

function isHtmlContentType(contentType: string): boolean {
  const normalized = contentType.trim().toLowerCase();
  return normalized.startsWith('text/html') || normalized.startsWith('application/xhtml+xml');
}

function exceedsContentLength(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const length = Number(trimmed);
  return Number.isFinite(length) && length > MAX_CLIP_MANIFEST_BYTES;
}

function shouldRejectManifestResponse(response: Response): boolean {
  if (!response || !response.ok) return true;
  if (isHtmlContentType(safeHeader(response, 'content-type'))) return true;
  return exceedsContentLength(safeHeader(response, 'content-length'));
}

async function cancelBodyQuietly(body: ReadableStream<Uint8Array> | null | undefined): Promise<void> {
  try {
    await body?.cancel();
  } catch {
    // REASON: best-effort body cancel on rejected, HEAD, or oversized clip manifest response
  }
}

async function cancelReaderQuietly(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  try {
    await reader.cancel();
  } catch {
    // REASON: best-effort stream cancel when clip manifest exceeds byte cap
  }
}

function mergeChunks(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function parseJsonText(text: string): unknown | null {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    // REASON: malformed JSON manifest or sidecar returns null so callers fall back cleanly
    return null;
  }
}

async function readBoundedStream(body: ReadableStream<Uint8Array>): Promise<Uint8Array | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) continue;
      total += value.byteLength;
      if (total > MAX_CLIP_MANIFEST_BYTES) {
        await cancelReaderQuietly(reader);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return mergeChunks(chunks, total);
}

async function readBoundedManifestJson(response: Response): Promise<unknown | null> {
  if (shouldRejectManifestResponse(response)) {
    await cancelBodyQuietly(response?.body);
    return null;
  }
  if (!response.body) {
    const text = await response.text();
    return new TextEncoder().encode(text).byteLength <= MAX_CLIP_MANIFEST_BYTES ? parseJsonText(text) : null;
  }
  const merged = await readBoundedStream(response.body);
  return merged ? parseJsonText(new TextDecoder().decode(merged)) : null;
}

async function fetchThemeManifest(baseUrl: string, fetchImpl: typeof fetch): Promise<PersonaPortraitManifest | null> {
  if (typeof fetchImpl !== 'function') return null;
  const themeUrl = clipUrl(baseUrl, 'theme.json');
  if (!themeUrl) return null;
  try {
    const response = await fetchImpl(themeUrl);
    const parsed = await readBoundedManifestJson(response);
    // SAFETY: manifestFromClawdTheme validates every ClawdTheme field at runtime before building the manifest.
    return isPlainObject(parsed) ? manifestFromClawdTheme(parsed as Parameters<typeof manifestFromClawdTheme>[0]) : null;
  } catch {
    // REASON: missing or unreadable theme.json falls back to committed manifest
    return null;
  }
}

/** The folder's WebP pictures for the manifest's clips; none when the sidecar is absent or bad. */
async function loadPictures(baseUrl: string, manifest: PersonaPortraitManifest, fetchImpl: typeof fetch): Promise<Record<string, string>> {
  if (typeof fetchImpl !== 'function') return {};
  const sidecarUrl = clipUrl(baseUrl, WEBP_SIDECAR);
  if (!sidecarUrl) return {};
  try {
    const response = await fetchImpl(sidecarUrl);
    const parsed = await readBoundedManifestJson(response);
    return parsed === null ? {} : sidecarPictures(parseWebpSidecar(parsed), manifestClipFiles(manifest));
  } catch {
    // REASON: missing or malformed WebP sidecar falls back to APNG clips
    return {};
  }
}

/** The folder's theme.json as a clip rig, else the committed vulpi v4 table; `problems` are the validator's words. */
export async function loadClipRig(baseUrl: string, fetchImpl: typeof fetch = fetch): Promise<ClipRigLoad> {
  const safeBaseUrl = sanitizeClipBaseUrl(baseUrl);
  if (safeBaseUrl === null) {
    return {
      rig: { kind: 'clip', manifest: VULPI_MANIFEST, baseUrl: '' },
      source: 'committed',
      problems: [INVALID_BASE_URL_PROBLEM],
    };
  }
  const manifest = await fetchThemeManifest(safeBaseUrl, fetchImpl);
  const source = manifest ? 'theme' : 'committed';
  const chosen = manifest ?? VULPI_MANIFEST;
  const pictures = await loadPictures(safeBaseUrl, chosen, fetchImpl);
  const rig: ClipRigLoad['rig'] = { kind: 'clip', manifest: chosen, baseUrl: safeBaseUrl, ...(Object.keys(pictures).length ? { pictures } : {}) };
  return { rig, source, problems: validatePortraitManifest(chosen) };
}

function sanitizeNoteWord(value: unknown, fallback = 'unknown'): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = stripUnsafeEscapesAndInvisibles(value, 'space').replace(/\s+/g, ' ').trim();
  return cleaned ? [...cleaned].slice(0, MAX_NOTE_WORD_CHARS).join('').trim() || fallback : fallback;
}

/** The status line's words for the rig's pictures: how many clips show their WebP copy (nothing when none do). */
function picturesNote(rig: ClipRigLoad['rig']): string {
  const pics = ownProp(rig, 'pictures');
  const shown = isPlainObject(pics) ? Object.keys(pics).length : 0;
  return shown ? ` · ${shown} of ${manifestClipFiles(rig.manifest).length} clips shown as q${WEBP_QUALITY} WebP (the effect decodes the APNGs)` : '';
}

async function probeNeutralClip(baseUrl: string, manifest: PersonaPortraitManifest, fetchImpl: typeof fetch): Promise<boolean> {
  if (typeof fetchImpl !== 'function') return false;
  const neutral = ownProp(manifest, 'neutral');
  const neutralUrl = typeof neutral === 'string' && neutral ? clipUrl(baseUrl, neutral) : '';
  if (!neutralUrl) return false;
  try {
    // a dev server's page fallback answers 200 with HTML: that is not a clip
    const response = await fetchImpl(neutralUrl, { method: 'HEAD' });
    const answered = Boolean(response?.ok) && !isHtmlContentType(safeHeader(response, 'content-type'));
    await cancelBodyQuietly(response?.body);
    return answered;
  } catch {
    // REASON: unreachable clip rig server means faces should draw instead
    return false;
  }
}

/**
 * The clip rig the real Vigil draws, or null (the
 * faces draw) with the reason. A folder with no theme.json still draws when
 * its neutral clip answers (the committed v4 table over the folder's assets);
 * a folder where neither answers, or a manifest the validator refuses, is
 * null, so a missing `--clips-dir` never leaves a blank portrait.
 */
export async function loadVigilClipRig(baseUrl: string, fetchImpl: typeof fetch = fetch): Promise<{ rig: ClipRigLoad['rig'] | null; note: string }> {
  const safeBaseUrl = sanitizeClipBaseUrl(baseUrl);
  if (safeBaseUrl === null) return { rig: null, note: `clip rig refused: ${INVALID_BASE_URL_PROBLEM}` };
  const loaded = await loadClipRig(safeBaseUrl, fetchImpl);
  if (loaded.problems.length) {
    const reason = loaded.problems.map((p) => sanitizeNoteWord(p, 'invalid manifest')).join('; ');
    return { rig: null, note: `clip rig refused: ${reason}` };
  }
  const manifestId = sanitizeNoteWord(ownProp(loaded.rig.manifest, 'id'));
  if (loaded.source === 'theme') {
    return { rig: loaded.rig, note: `clip rig ${manifestId} from its theme.json${picturesNote(loaded.rig)}` };
  }
  const answered = await probeNeutralClip(safeBaseUrl, loaded.rig.manifest, fetchImpl);
  return answered
    ? { rig: loaded.rig, note: `clip rig ${manifestId} from the committed table${picturesNote(loaded.rig)}` }
    : { rig: null, note: 'clip rig folder not served: the faces draw' };
}
