/**
 * A clip folder's q80 WebP copies. The tool that makes them, which is not in this
 * repository, writes `<clip>.q80.webp` beside each APNG its
 * theme.json names, and one sidecar, `vulpine-webp.json`, at the folder's
 * root: per clip, the APNG it was made from (name, bytes, sha256, frames,
 * length), the WebP (name, bytes, frames, length) and the encoders that made
 * it. The loader (clipRigLoad.ts) reads the sidecar once: the `<img>` and its
 * blob show the WebP (thinking 19.7 MB as an APNG, about 3 MB as WebP), while
 * the ASCII pass keeps decoding the APNG. A missing or bad sidecar is the APNGs alone, never an
 * error line; an entry naming a clip the rig does not draw, or a file outside
 * the APNG's own folder, is ignored for that clip. Pure: no fetch, no disk.
 */

import { hasLoneSurrogate, hasUnsafeControlOrInvisible } from '@voidfab/vulpine-voice-client/textBoundary';

export { hasUnsafeControlOrInvisible };

export const WEBP_SIDECAR = 'vulpine-webp.json';
export const WEBP_SIDECAR_SCHEMA = 'vulpine-webp.v1';
export const WEBP_QUALITY = 80;

export type WebpSidecarClip = {
  apng: { name: string; bytes: number; sha256: string; frames: number; durationMs: number };
  webp: { name: string; bytes: number; frames: number; durationMs: number };
  encoders: { ffmpeg: string | null; img2webp: string | null };
  quality: number;
};

export type WebpSidecar = { schema: typeof WEBP_SIDECAR_SCHEMA; clips: WebpSidecarClip[] };

export function webpCopyName(file: string): string {
  const slash = file.lastIndexOf('/');
  const base = file.slice(slash + 1);
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return `${file.slice(0, slash + 1)}${stem}.q${WEBP_QUALITY}.webp`;
}

const UNSAFE_PATH_PUNCT = /\.\.|[\\?#]/;
const ENCODED_UNSAFE_PATH = /%(?:25)?(?:2e|2f|5c|3f|23)/i;
const SCHEME_PREFIX = /^[a-z][a-z0-9+.-]*:/i;
const SHA256_RE = /^[0-9a-f]{64}$/;
const VERSION_RE = /^[\w.+-]{1,32}$/;
const MAX_DECODE_PASSES = 4;

function hasUnsafeRawChars(value: string): boolean {
  return hasUnsafeControlOrInvisible(value) || hasLoneSurrogate(value) || UNSAFE_PATH_PUNCT.test(value) || ENCODED_UNSAFE_PATH.test(value);
}

function hasUnsafePathChars(value: string): boolean {
  const trimmed = value.replace(/^ +| +$/g, '');
  if (!trimmed) return true;
  const relative = trimmed.startsWith('./') ? trimmed.slice(2) : trimmed;
  if (!relative || relative.startsWith('/') || SCHEME_PREFIX.test(relative)) return true;
  return hasUnsafeRawChars(value);
}

function tryDecodeUri(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    // REASON: raw path may contain literal '%' sequences that are not valid URI escapes
    return null;
  }
}

export function isUnsafeRelativePath(file: string): boolean {
  if (typeof file !== 'string') return true;
  let current = file;
  for (let pass = 0; pass < MAX_DECODE_PASSES; pass += 1) {
    if (hasUnsafePathChars(current)) return true;
    const next = tryDecodeUri(current);
    if (next === null || next === current) break;
    current = next;
  }
  return false;
}

function hasInvalidSegment(name: string): boolean {
  return name.split('/').some((part) => part === '..' || part === '.' || part === '');
}

export function folderFile(name: unknown): name is string {
  if (typeof name !== 'string' || !name || name.length > 256) return false;
  return !isUnsafeRelativePath(name) && !hasInvalidSegment(name);
}

const folderOf = (file: string): string => file.slice(0, file.lastIndexOf('/') + 1);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const posCount = (v: unknown): v is number => count(v) && v > 0;
const isSha256 = (v: unknown): v is string => typeof v === 'string' && SHA256_RE.test(v);
const version = (v: unknown): string | null => (typeof v === 'string' && VERSION_RE.test(v) ? v : null);

export function isPlainObject(v: unknown): v is object {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  try {
    const proto = Object.getPrototypeOf(v);
    return proto === Object.prototype || proto === null;
  } catch {
    // REASON: Hostile Proxy getPrototypeOf traps fail closed without throwing.
    return false;
  }
}

export function ownProp(obj: unknown, key: string): unknown {
  if (!isPlainObject(obj)) return undefined;
  try {
    return Object.hasOwn(obj, key) ? Reflect.get(obj, key) : undefined;
  } catch {
    // REASON: Poisoned getters or Proxy traps on untrusted objects fail closed without throwing.
    return undefined;
  }
}

function parseApngMeta(raw: unknown): WebpSidecarClip['apng'] | null {
  if (!isPlainObject(raw)) return null;
  const name = ownProp(raw, 'name');
  const bytes = ownProp(raw, 'bytes');
  const frames = ownProp(raw, 'frames');
  const sha256 = ownProp(raw, 'sha256');
  if (!folderFile(name) || !posCount(bytes) || !posCount(frames) || !isSha256(sha256)) return null;
  const durationMs = ownProp(raw, 'durationMs');
  return { name, bytes, sha256, frames, durationMs: count(durationMs) ? durationMs : 0 };
}

function parseWebpMeta(raw: unknown): WebpSidecarClip['webp'] | null {
  if (!isPlainObject(raw)) return null;
  const name = ownProp(raw, 'name');
  const bytes = ownProp(raw, 'bytes');
  const frames = ownProp(raw, 'frames');
  if (!folderFile(name) || !name.endsWith('.webp') || !posCount(bytes) || !posCount(frames)) return null;
  const durationMs = ownProp(raw, 'durationMs');
  return { name, bytes, frames, durationMs: count(durationMs) ? durationMs : 0 };
}

function parseEncoders(raw: unknown): WebpSidecarClip['encoders'] {
  return { ffmpeg: version(ownProp(raw, 'ffmpeg')), img2webp: version(ownProp(raw, 'img2webp')) };
}

function parseQuality(raw: unknown): number {
  return count(raw) && raw <= 100 ? raw : WEBP_QUALITY;
}

function clipOf(value: unknown): WebpSidecarClip | null {
  if (!isPlainObject(value)) return null;
  const apng = parseApngMeta(ownProp(value, 'apng'));
  const webp = parseWebpMeta(ownProp(value, 'webp'));
  if (!apng || !webp) return null;
  if (folderOf(webp.name) !== folderOf(apng.name) || webp.name === apng.name) return null;
  return {
    apng,
    webp,
    encoders: parseEncoders(ownProp(value, 'encoders')),
    quality: parseQuality(ownProp(value, 'quality')),
  };
}

export function parseWebpSidecar(value: unknown): WebpSidecar | null {
  if (!isPlainObject(value)) return null;
  if (ownProp(value, 'schema') !== WEBP_SIDECAR_SCHEMA) return null;
  const rawClips = ownProp(value, 'clips');
  if (!Array.isArray(rawClips)) return null;
  const clips: WebpSidecarClip[] = [];
  const seen = new Set<string>();
  for (const raw of rawClips) {
    const clip = clipOf(raw);
    if (!clip || seen.has(clip.apng.name)) continue;
    seen.add(clip.apng.name);
    clips.push(clip);
  }
  return { schema: WEBP_SIDECAR_SCHEMA, clips };
}

export function sidecarPictures(sidecar: WebpSidecar | null, files: Iterable<string>): Record<string, string> {
  const drawn = new Set(files);
  const out: Record<string, string> = {};
  for (const clip of sidecar?.clips ?? []) {
    if (drawn.has(clip.apng.name)) {
      Object.defineProperty(out, clip.apng.name, { value: clip.webp.name, enumerable: true, writable: true, configurable: true });
    }
  }
  return out;
}
