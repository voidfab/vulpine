import { denseOwn, ownProp, sanitizeUiText } from './textSanitize';

export type VoiceCatalogStatus = 'ready' | 'loading' | 'error';

export type VoiceCatalogOption = {
  id: string;
  label: string;
  group: string;
  percent?: number;
};

export type VoiceCatalogGroup = {
  id: string;
  options: readonly VoiceCatalogOption[];
};

export type VoiceCatalogInput = {
  status: VoiceCatalogStatus;
  options?: readonly VoiceCatalogOption[];
  error?: string | null;
};

export type VoiceCatalogModel = {
  status: VoiceCatalogStatus;
  disabled: boolean;
  error: string | null;
  groups: readonly VoiceCatalogGroup[];
};

function clampPercent(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function normalizeStatus(status: unknown): VoiceCatalogStatus {
  if (status === 'ready' || status === 'loading' || status === 'error') return status;
  return 'error';
}

export function voiceCatalog(input: VoiceCatalogInput): VoiceCatalogModel {
  const status = normalizeStatus(ownProp(input, 'status'));
  const groups: VoiceCatalogGroup[] = [];
  const index = new Map<string, VoiceCatalogOption[]>();
  const rawOptionsProp = ownProp(input, 'options');
  const rawOptions = Array.isArray(rawOptionsProp) ? denseOwn(rawOptionsProp) : [];
  for (const option of rawOptions) {
    if (option === null || typeof option !== 'object') continue;
    const group = sanitizeUiText(ownProp(option, 'group'));
    const next: VoiceCatalogOption = {
      id: sanitizeUiText(ownProp(option, 'id')),
      label: sanitizeUiText(ownProp(option, 'label')),
      group,
      percent: clampPercent(ownProp(option, 'percent')),
    };
    const existing = index.get(group);
    if (existing) {
      existing.push(next);
      continue;
    }
    const bucket = [next];
    index.set(group, bucket);
    groups.push({ id: group, options: bucket });
  }
  const cleanError = sanitizeUiText(ownProp(input, 'error')).trim();
  const error = status === 'error' ? (cleanError.length > 0 ? cleanError : 'error') : null;
  return {
    status,
    disabled: status !== 'ready',
    error,
    groups,
  };
}
