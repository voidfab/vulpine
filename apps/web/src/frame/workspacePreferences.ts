import type { ParticipantVisibility, WorkspaceMode } from './types';

type JsonValue = string | number | boolean | null | undefined | readonly JsonValue[] | { [key: string]: JsonValue };
type JsonRecord = Record<string, JsonValue>;

/** Presentation preferences only: camera/voice/model activation is deliberately never remembered. */
export const WORKSPACE_KEY = 'vigil.workspace.v1';
export type WorkspacePreferences = { panels: ParticipantVisibility; mode: WorkspaceMode };
export const DEFAULT_WORKSPACE: WorkspacePreferences = { panels: { assistant: true, user: true }, mode: 'screen' };
type PreferenceReader = Pick<Storage, 'getItem'> | null;
type PreferenceWriter = Pick<Storage, 'setItem'> | null;

export function readWorkspacePreferences(storage: PreferenceReader): WorkspacePreferences {
  try {
    const raw = storage?.getItem(WORKSPACE_KEY);
    const value: unknown = raw ? JSON.parse(raw) : null;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return DEFAULT_WORKSPACE;
    // SAFETY: caller verified value is a non-null non-array object before narrowing
  const saved = value as JsonRecord;
    const panels = saved.panels;
    let visible = DEFAULT_WORKSPACE.panels;
    if (panels && typeof panels === 'object' && !Array.isArray(panels)
      && Object.hasOwn(panels, 'assistant') && 'assistant' in panels && typeof panels.assistant === 'boolean'
      && Object.hasOwn(panels, 'user') && 'user' in panels && typeof panels.user === 'boolean') {
      visible = { assistant: panels.assistant, user: panels.user };
    }
    return {
      panels: visible,
      mode: Object.hasOwn(saved, 'mode') && saved.mode === 'plate' ? 'plate' : 'screen',
    };
  } catch {
    // REASON: denied storage or malformed preferences must fall back to the safe presentation defaults, never block startup.
    return DEFAULT_WORKSPACE;
  }
}

/** Storage denial affects persistence, not runtime controls. Never put media activation or streams here. */
export function saveWorkspacePreferences(storage: PreferenceWriter, preferences: WorkspacePreferences): boolean {
  try {
    if (!storage) return false;
    storage.setItem(WORKSPACE_KEY, JSON.stringify({ panels: preferences.panels, mode: preferences.mode }));
    return true;
  } catch {
    // REASON: persistence is optional; report failure while keeping the already applied runtime presentation usable.
    return false;
  }
}

/** Legacy frames retain their scenes; the workspace requests only visible, explicitly activated assistant media. */
export function workspaceSceneDemand({ portraits, workspace, panels, avatarEnabled }: {
  portraits: boolean; workspace: boolean; panels: ParticipantVisibility; avatarEnabled: boolean;
}): { assistant: boolean; user: boolean } {
  if (!portraits) return { assistant: false, user: false };
  return workspace ? { assistant: panels.assistant && avatarEnabled, user: panels.user } : { assistant: true, user: true };
}
