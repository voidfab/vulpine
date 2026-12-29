/**
 * Persona portrait art lives in `catalog/personas/<id>/vigil/portrait.png`. The old `catalog/personas/<id>/codec/` folder is still read for one release so
 * an out-of-tree persona package keeps its portrait; when a persona has both,
 * the vigil folder wins. Pure, so a test can feed it module paths.
 */
import { folderFile, hasUnsafeControlOrInvisible, isPlainObject, isUnsafeRelativePath, ownProp } from './webpSidecar';

// The older folder name is still read.
const PORTRAIT_PATH = /(?:^|\/)personas\/([^/]+)\/(vigil|codec)\/portrait\.png$/;
const MAX_PERSONA_ID_CHARS = 64;
const MAX_MODULE_PATH_CHARS = 1024;
const MAX_PORTRAIT_URL_CHARS = 1024;
const MAX_DATA_IMAGE_URL_CHARS = 2 * 1024 * 1024;
const RESERVED_PERSONA_IDS = new Set(['__proto__', 'constructor', 'prototype']);
const DATA_IMAGE_HEADER_RE = /^data:image\/(png|jpeg|webp|gif|svg\+xml)(?:;charset=utf-8)?(;base64)?$/i;
const BASE64_PAYLOAD_RE = /^[A-Za-z0-9+/]+=*$/;
const UNSAFE_SVG_RE = /<script|javascript:|on[a-z]+\s*=/i;

type PortraitEntry = { readonly personaId: string; readonly isVigil: boolean };

function safePersonaId(id: string): boolean {
  if (!id || id.length > MAX_PERSONA_ID_CHARS || RESERVED_PERSONA_IDS.has(id)) return false;
  if (id.startsWith('.') || /\s/.test(id) || id.includes('/')) return false;
  return folderFile(id);
}

function tryDecodeSvg(payload: string): string {
  try {
    return decodeURIComponent(payload);
  } catch {
    // REASON: raw SVG data URL payloads may contain literal '%' sequences that are not valid URI escapes.
    return payload;
  }
}

function safeSvgPayload(payload: string): boolean {
  return !UNSAFE_SVG_RE.test(payload) && !UNSAFE_SVG_RE.test(tryDecodeSvg(payload));
}

function safeDataImageUrl(url: string): boolean {
  if (url.length > MAX_DATA_IMAGE_URL_CHARS) return false;
  const comma = url.indexOf(',');
  if (comma < 0) return false;
  const header = DATA_IMAGE_HEADER_RE.exec(url.slice(0, comma));
  const payload = url.slice(comma + 1);
  if (!header || !payload) return false;
  if (header[2]) return BASE64_PAYLOAD_RE.test(payload);
  return header[1]?.toLowerCase() === 'svg+xml' ? safeSvgPayload(payload) : true;
}

function safeRelativePortraitUrl(url: string): boolean {
  if (url.length > MAX_PORTRAIT_URL_CHARS || url.startsWith('//')) return false;
  const candidate = url.startsWith('/') ? url.slice(1) : url;
  if (!candidate || isUnsafeRelativePath(candidate)) return false;
  return !candidate.split('/').some((part) => part === '' || part === '.' || part === '..');
}

function safePortraitUrl(url: unknown): url is string {
  if (typeof url !== 'string' || !url || url.trim() !== url || hasUnsafeControlOrInvisible(url)) return false;
  if (url.slice(0, 5).toLowerCase() === 'data:') return safeDataImageUrl(url);
  return safeRelativePortraitUrl(url);
}

function hasUnsafeModulePath(modulePath: string): boolean {
  return (
    modulePath.length > MAX_MODULE_PATH_CHARS
    || modulePath.trim() !== modulePath
    || hasUnsafeControlOrInvisible(modulePath)
    || /[\\?#]/.test(modulePath)
  );
}

function parsePortraitEntry(modulePath: string): PortraitEntry | null {
  if (hasUnsafeModulePath(modulePath)) return null;
  const match = modulePath.match(PORTRAIT_PATH);
  if (!match) return null;
  const personaId = match[1]!;
  return safePersonaId(personaId) ? { personaId, isVigil: match[2] === 'vigil' } : null;
}

function recordPortrait(
  out: Map<string, string>,
  fromVigil: Set<string>,
  entry: PortraitEntry,
  url: string,
): void {
  if (entry.isVigil) {
    out.set(entry.personaId, url);
    fromVigil.add(entry.personaId);
  } else if (!fromVigil.has(entry.personaId)) {
    out.set(entry.personaId, url);
  }
}

export function personaPortraits(modules: Record<string, string>): Map<string, string> {
  const out = new Map<string, string>();
  if (!isPlainObject(modules)) return out;
  const fromVigil = new Set<string>();
  for (const modulePath of Object.keys(modules)) {
    const entry = parsePortraitEntry(modulePath);
    if (!entry) continue;
    const url = ownProp(modules, modulePath);
    if (safePortraitUrl(url)) recordPortrait(out, fromVigil, entry, url);
  }
  return out;
}
