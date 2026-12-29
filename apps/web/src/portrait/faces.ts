import operatorPlaceholderPortrait from '../assets/operator/portrait.svg';
import { agentAvatarPath, operatorPortraitFace } from '../catalogPaths';
import type { VigilCharacterInfo } from '../services/gatewayClient';
import { vigilEnv } from '../vigilEnv';

import { characterFor, type FaceSet } from './faceFrames';
import { personaPortraits } from './personaPortraits';
import { hasUnsafeControlOrInvisible, isPlainObject, isUnsafeRelativePath, ownProp } from './webpSidecar';

export { displaySpeakerName, type FaceSet } from './faceFrames';

type AvatarRole = 'base' | 'mouth_1' | 'mouth_2' | 'eyes_1' | 'eyes_2';
type AvatarFile = {
  fileName: string;
  modulePath: string;
  url: string;
  faceId: string | undefined;
  frameIndex: number;
};

const REQUIRED_ROLES: readonly AvatarRole[] = ['base', 'mouth_1', 'mouth_2'];
const SAFE_DATA_IMAGE_URL = /^data:image\/(?:png|jpeg|webp|gif|svg\+xml)(?:;charset=utf-8)?(?:;base64)?,/i;

function loadAvatarModules(): Record<string, string> {
  try {
    return import.meta.glob<string>('../../../../catalog/agents/*/assets/avatar/*/*.png', { eager: true, import: 'default' });
  } catch {
    // REASON: import.meta.glob is unavailable outside Vite builds such as Bun tests
    return {};
  }
}

function loadPersonaPortraitModules(): Record<string, string> {
  try {
    // catalog/personas/*/vigil, and the older catalog/personas/*/codec folder.
    return import.meta.glob<string>(['../../../../catalog/personas/*/vigil/portrait.png', '../../../../catalog/personas/*/codec/portrait.png'], { eager: true, import: 'default' });
  } catch {
    // REASON: import.meta.glob is unavailable outside Vite builds such as Bun tests
    return {};
  }
}

function readOperatorFaceEnv(): string | undefined {
  const env = import.meta.env;
  if (!env || typeof env !== 'object') return undefined;
  return vigilEnv(env, 'OPERATOR_FACE');
}

const avatarModules = loadAvatarModules();
const personaPortraitModules = loadPersonaPortraitModules();

function isSafeRelativeAvatarUrl(url: string): boolean {
  if (url.trim() !== url || url.startsWith('//')) return false;
  const candidate = url.startsWith('/') ? url.slice(1) : url;
  return !isUnsafeRelativePath(candidate);
}

function safeAvatarUrl(url: unknown): string | undefined {
  if (typeof url !== 'string' || !url || hasUnsafeControlOrInvisible(url)) return undefined;
  if (SAFE_DATA_IMAGE_URL.test(url)) return url;
  return isSafeRelativeAvatarUrl(url) ? url : undefined;
}

function fileNameOf(modulePath: string): string {
  const slash = modulePath.lastIndexOf('/');
  return slash >= 0 ? modulePath.slice(slash + 1) : modulePath;
}

function extractFaceId(fileName: string): string | undefined {
  const m = fileName.match(/__id_([0-9a-fA-F]+)__/);
  return m?.[1]?.toLowerCase();
}

function extractFrameIndex(fileName: string): number {
  const m = fileName.match(/__(\d+)\.png$/);
  if (!m) return Number.MAX_SAFE_INTEGER;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) ? n : Number.MAX_SAFE_INTEGER;
}

function parseAvatarFile(modulePath: string, url: string): AvatarFile {
  const fileName = fileNameOf(modulePath);
  return {
    fileName,
    modulePath,
    url,
    faceId: extractFaceId(fileName),
    frameIndex: extractFrameIndex(fileName),
  };
}

function compareAvatarFiles(a: AvatarFile, b: AvatarFile): number {
  return a.frameIndex - b.frameIndex || a.fileName.localeCompare(b.fileName) || a.modulePath.localeCompare(b.modulePath);
}

function matchesRole(file: AvatarFile, role: AvatarRole, faceId?: string): boolean {
  return file.fileName.includes(`__${role}__`) && (!faceId || file.faceId === faceId);
}

function pickRoleFile(files: readonly AvatarFile[], role: AvatarRole, faceId?: string): string | undefined {
  const roleFiles = files.filter((f) => matchesRole(f, role, faceId));
  if (!roleFiles.length) return undefined;
  const tag = role === 'base' ? '__source__' : '__composed__';
  const preferred = roleFiles.find((f) => f.fileName.includes(tag));
  return (preferred ?? roleFiles[0])?.url;
}

function resolveRole(files: readonly AvatarFile[], role: AvatarRole, primaryFaceId?: string): string | undefined {
  return pickRoleFile(files, role, primaryFaceId) ?? pickRoleFile(files, role);
}

function minFrameIndex(files: readonly AvatarFile[], faceId: string): number {
  let best = Number.MAX_SAFE_INTEGER;
  for (const file of files) {
    if (file.faceId === faceId && file.frameIndex < best) best = file.frameIndex;
  }
  return best;
}

function hasCompleteFace(files: readonly AvatarFile[], faceId: string): boolean {
  return REQUIRED_ROLES.every((role) => files.some((f) => matchesRole(f, role, faceId)));
}

function pickPrimaryFaceId(files: readonly AvatarFile[]): string | undefined {
  const ids = [...new Set(files.map((f) => f.faceId).filter((id): id is string => Boolean(id)))];
  const complete = ids.filter((id) => hasCompleteFace(files, id));
  const pool = complete.length ? complete : ids;
  const ranked = pool
    .map((id) => ({ id, first: minFrameIndex(files, id) }))
    .sort((a, b) => a.first - b.first || a.id.localeCompare(b.id));
  return ranked[0]?.id;
}

function buildFaceSet(files: readonly AvatarFile[]): FaceSet | undefined {
  const sorted = [...files].sort(compareAvatarFiles);
  const primaryFaceId = pickPrimaryFaceId(sorted);
  const base = resolveRole(sorted, 'base', primaryFaceId);
  const mouth1 = resolveRole(sorted, 'mouth_1', primaryFaceId);
  const mouth2 = resolveRole(sorted, 'mouth_2', primaryFaceId);
  if (!base || !mouth1 || !mouth2) return undefined;
  return {
    base,
    mouth1,
    mouth2,
    eyes1: resolveRole(sorted, 'eyes_1', primaryFaceId),
    eyes2: resolveRole(sorted, 'eyes_2', primaryFaceId),
  };
}

function pushAvatarFile(
  grouped: Map<string, Map<string, AvatarFile[]>>,
  characterId: string,
  avatarId: string,
  file: AvatarFile,
): void {
  let avatarMap = grouped.get(characterId);
  if (!avatarMap) {
    avatarMap = new Map();
    grouped.set(characterId, avatarMap);
  }
  const list = avatarMap.get(avatarId) ?? [];
  list.push(file);
  avatarMap.set(avatarId, list);
}

function groupAvatarFiles(modules: unknown): Map<string, Map<string, AvatarFile[]>> {
  const grouped = new Map<string, Map<string, AvatarFile[]>>();
  if (!isPlainObject(modules)) return grouped;
  for (const modulePath of Object.keys(modules)) {
    const url = safeAvatarUrl(ownProp(modules, modulePath));
    const parsed = url ? agentAvatarPath(modulePath) : undefined;
    if (!url || !parsed) continue;
    pushAvatarFile(grouped, parsed.characterId, parsed.avatarId, parseAvatarFile(modulePath, url));
  }
  return grouped;
}

function buildCharacterFaceMap(avatarMap: Map<string, AvatarFile[]>): Map<string, FaceSet> {
  const faceMap = new Map<string, FaceSet>();
  for (const [avatarId, files] of avatarMap) {
    const faceSet = buildFaceSet(files);
    if (faceSet) faceMap.set(avatarId, faceSet);
  }
  return faceMap;
}

function sanitizeStringRecord(modules: unknown): Record<string, string> {
  const clean: Record<string, string> = {};
  if (!isPlainObject(modules)) return clean;
  for (const key of Object.keys(modules)) {
    const value = ownProp(modules, key);
    if (typeof value === 'string') {
      Object.defineProperty(clean, key, { value, enumerable: true, writable: true, configurable: true });
    }
  }
  return clean;
}

function appendPersonaPortraits(out: Map<string, Map<string, FaceSet>>, personaModules: Record<string, string>): void {
  for (const [personaId, url] of personaPortraits(personaModules)) {
    const faceMap = out.get(personaId) ?? new Map<string, FaceSet>();
    faceMap.set('portrait', { base: url, mouth1: url, mouth2: url });
    out.set(personaId, faceMap);
  }
}

export function buildAvatarFaceMap(
  modules: unknown = avatarModules,
  personaModules: unknown = personaPortraitModules,
): Map<string, Map<string, FaceSet>> {
  const out = new Map<string, Map<string, FaceSet>>();
  for (const [characterId, avatarMap] of groupAvatarFiles(modules)) {
    const faceMap = buildCharacterFaceMap(avatarMap);
    if (faceMap.size > 0) out.set(characterId, faceMap);
  }
  appendPersonaPortraits(out, sanitizeStringRecord(personaModules));
  return out;
}

export const avatarFaceMap = buildAvatarFaceMap();
// The Vigil manifest's one row.
export const fallbackCharacter = 'operator';
// The Operator's own art, else vulpi-operator's persona portrait, else the placeholder Vigil ships.
const defaultSupportFace = operatorPortraitFace(avatarFaceMap, operatorPlaceholderPortrait);

function pickFromFaceMap(perCharacter: Map<string, FaceSet> | undefined, avatarId: unknown): FaceSet | undefined {
  if (!perCharacter || perCharacter.size === 0) return undefined;
  if (typeof avatarId === 'string' && perCharacter.has(avatarId)) return perCharacter.get(avatarId);
  return perCharacter.values().next().value;
}

export function resolveOperatorFace(
  faceMap: Map<string, Map<string, FaceSet>>,
  fallbackFace: FaceSet,
  rawOperatorFaceId?: string,
): FaceSet {
  const trimmed = typeof rawOperatorFaceId === 'string' ? rawOperatorFaceId.trim() : '';
  const faceId = trimmed || fallbackCharacter;
  return pickFromFaceMap(faceMap.get(faceId), `${faceId}_normal`) ?? fallbackFace;
}

function validCharacters(characters: unknown): VigilCharacterInfo[] {
  if (!Array.isArray(characters)) return [];
  return characters.filter((c): c is VigilCharacterInfo => isPlainObject(c) && typeof ownProp(c, 'id') === 'string');
}

export function resolveSupportFace(
  faceMap: Map<string, Map<string, FaceSet>>,
  fallbackFace: FaceSet,
  characterId: string,
  characters: readonly VigilCharacterInfo[],
): FaceSet {
  const id = typeof characterId === 'string' ? characterId : '';
  const character = characterFor(id, validCharacters(characters));
  const perCharacter = faceMap.get(id) ?? (character ? faceMap.get(character.id) : undefined);
  return pickFromFaceMap(perCharacter, character?.avatar) ?? fallbackFace;
}

/** The operator's portrait art. The label on screen is always YOU; the art defaults to the placeholder. */
export const operatorFace: FaceSet = resolveOperatorFace(avatarFaceMap, defaultSupportFace, readOperatorFaceEnv());

export function supportFaceFor(characterId: string, characters: VigilCharacterInfo[]): FaceSet {
  return resolveSupportFace(avatarFaceMap, defaultSupportFace, characterId, characters);
}
