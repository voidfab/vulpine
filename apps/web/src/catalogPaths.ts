/**
 * Vigil reads the Catalog the gateway reads: an agent's workspace is `catalog/agents/<agent>` (the
 * voice client no longer sends it by default: an unset workspace goes out empty and the gateway's
 * `[frontend] default_workspace` applies), and the
 * module paths Vite's globs hand back are relative to the importing file, four folders up to the
 * repo root (`../../../../catalog/agents/...`). Parked packages sit one level deeper
 * (`catalog/agents/_parked/<agent>`) and never match. Pure, so a test can feed it module paths.
 */
import { hasLoneSurrogate } from '@voidfab/vulpine-voice-client';
import type { FaceSet } from './portrait/faceFrames';
import { hasUnsafeControlOrInvisible, isPlainObject, ownProp } from './portrait/webpSidecar';

const AGENT_SYSTEM_PATH = /(?:^|\/)catalog\/agents\/([^/]+)\/SYSTEM\.md$/;
const AGENT_AVATAR_PATH = /(?:^|\/)catalog\/agents\/([^/]+)\/assets\/avatar\/([^/]+)\/([^/]+)\.png$/;

const MAX_SEGMENT_CHARS = 128;
const MAX_MODULE_PATH_CHARS = 1024;
const MAX_DECODE_PASSES = 4;
const UNSAFE_PATH_PUNCT = /[\\?#]/;
const ENCODED_UNSAFE_SEGMENT = /%(?:2e|2f|5c|3f|23)/i;
const SAFE_DATA_IMAGE_URL = /^data:image\/(?:png|jpeg|webp|gif|svg\+xml)(?:;charset=utf-8)?(?:;base64)?,/i;
const SCHEME_PREFIX = /^[a-zA-Z][a-zA-Z\d+\-.]*:/;
const HTTP_ORIGIN_PREFIX = /^https?:\/\/[^/]/i;
const FORBIDDEN_SEGMENT_NAMES: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** The Operator's persona: the gateway's `[frontend] default_persona`. */
const OPERATOR_AGENT = 'operator';
export const OPERATOR_PERSONA = 'vulpi-operator';
const OPERATOR_IDS: readonly string[] = [OPERATOR_AGENT, OPERATOR_PERSONA];

function hasUnsafePathChars(value: string): boolean {
  return hasUnsafeControlOrInvisible(value) || hasLoneSurrogate(value) || UNSAFE_PATH_PUNCT.test(value);
}

function decodeSegmentOnce(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    // REASON: raw segment may contain literal '%' sequences that are not valid URI escapes
    return null;
  }
}

function hasUnsafeSegmentPass(value: string): boolean {
  if (hasUnsafePathChars(value) || ENCODED_UNSAFE_SEGMENT.test(value)) return true;
  return value.includes('..') || value.includes('/');
}

function hasUnsafeDecodedSegment(segment: string): boolean {
  let current = segment;
  for (let pass = 0; pass < MAX_DECODE_PASSES; pass += 1) {
    if (hasUnsafeSegmentPass(current)) return true;
    const next = decodeSegmentOnce(current);
    if (next === null || next === current) break;
    current = next;
  }
  return false;
}

function isSafeSegmentHead(segment: string, disallowLeadingUnderscore: boolean): boolean {
  if (segment.startsWith('.') || segment.trim() !== segment) return false;
  if (disallowLeadingUnderscore && segment.startsWith('_')) return false;
  return !FORBIDDEN_SEGMENT_NAMES.has(segment);
}

function isSafeSegment(segment: string, disallowLeadingUnderscore = false): boolean {
  if (!segment || segment.length > MAX_SEGMENT_CHARS) return false;
  if (!isSafeSegmentHead(segment, disallowLeadingUnderscore)) return false;
  return !hasUnsafeDecodedSegment(segment);
}

function isSafeModulePath(modulePath: unknown): modulePath is string {
  if (typeof modulePath !== 'string' || !modulePath || modulePath.length > MAX_MODULE_PATH_CHARS) return false;
  return !hasUnsafePathChars(modulePath);
}

function collectWorkspaceIds(modulePaths: Iterable<string>): Set<string> {
  const ids = new Set<string>();
  for (const modulePath of modulePaths) {
    if (!isSafeModulePath(modulePath)) continue;
    const id = modulePath.match(AGENT_SYSTEM_PATH)?.[1];
    if (id && isSafeSegment(id, true)) ids.add(id);
  }
  return ids;
}

/** The agent ids whose workspace (catalog/agents/<agent>/SYSTEM.md) ships in the tree. */
export function agentWorkspaceIdsFrom(modulePaths: Iterable<string>): Set<string> {
  if (modulePaths === null || modulePaths === undefined || typeof modulePaths[Symbol.iterator] !== 'function') {
    return new Set();
  }
  try {
    return collectWorkspaceIds(modulePaths);
  } catch {
    // REASON: hostile or throwing iterables fail closed to an empty workspace set
    return new Set();
  }
}

function parseAvatarMatch(match: RegExpMatchArray): { characterId: string; avatarId: string } | undefined {
  const [, characterId = '', avatarId = '', fileStem = ''] = match;
  if (!isSafeSegment(characterId, true)) return undefined;
  return isSafeSegment(avatarId) && isSafeSegment(fileStem) ? { characterId, avatarId } : undefined;
}

/** The agent and avatar a frame under catalog/agents/<agent>/assets/avatar/<avatar>/ belongs to. */
export function agentAvatarPath(modulePath: string): { characterId: string; avatarId: string } | undefined {
  if (!isSafeModulePath(modulePath)) return undefined;
  const match = modulePath.match(AGENT_AVATAR_PATH);
  return match ? parseAvatarMatch(match) : undefined;
}

function isSafeHttpFaceUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password;
  } catch {
    // REASON: malformed http(s) portrait URL fails closed
    return false;
  }
}

function isCleanUrlText(url: unknown): url is string {
  if (typeof url !== 'string' || !url || url.trim() !== url) return false;
  return !hasUnsafeControlOrInvisible(url) && !hasLoneSurrogate(url);
}

function hasUnsafeRelativeFaceUrl(url: string): boolean {
  return url.includes('\\') || url.includes('..') || url.startsWith('//');
}

function isSafeFaceUrl(url: unknown): url is string {
  if (!isCleanUrlText(url)) return false;
  if (SAFE_DATA_IMAGE_URL.test(url)) return true;
  if (hasUnsafeRelativeFaceUrl(url)) return false;
  return SCHEME_PREFIX.test(url) ? HTTP_ORIGIN_PREFIX.test(url) && isSafeHttpFaceUrl(url) : true;
}

function isOptionalFaceUrl(url: unknown): boolean {
  return url === undefined || isSafeFaceUrl(url);
}

function isValidFaceSet(candidate: unknown): candidate is FaceSet {
  if (!isPlainObject(candidate)) return false;
  if (!isSafeFaceUrl(ownProp(candidate, 'base')) || !isSafeFaceUrl(ownProp(candidate, 'mouth1'))) return false;
  if (!isSafeFaceUrl(ownProp(candidate, 'mouth2'))) return false;
  return isOptionalFaceUrl(ownProp(candidate, 'eyes1')) && isOptionalFaceUrl(ownProp(candidate, 'eyes2'));
}

function firstValidFace(faceMap: Map<string, Map<string, FaceSet>>, id: string): FaceSet | undefined {
  if (!(faceMap instanceof Map)) return undefined;
  try {
    const perCharacter = faceMap.get(id);
    if (!(perCharacter instanceof Map)) return undefined;
    for (const candidate of perCharacter.values()) {
      if (isValidFaceSet(candidate)) return candidate;
    }
  } catch {
    // REASON: hostile Map subclass or iterator fails closed to fallback portrait
    return undefined;
  }
  return undefined;
}

/**
 * The Operator's portrait: the operator agent's own art, else the vulpi-operator persona package's
 * portrait, else the neutral placeholder Vigil ships (src/assets/operator/portrait.svg). Nothing is
 * generated.
 */
export function operatorPortraitFace(faceMap: Map<string, Map<string, FaceSet>>, placeholderUrl: string): FaceSet {
  for (const id of OPERATOR_IDS) {
    const face = firstValidFace(faceMap, id);
    if (face) return face;
  }
  const safePlaceholder = isSafeFaceUrl(placeholderUrl) ? placeholderUrl : '';
  return { base: safePlaceholder, mouth1: safePlaceholder, mouth2: safePlaceholder };
}
