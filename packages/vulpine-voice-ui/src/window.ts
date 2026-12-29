import { ownProp, sanitizeUiText } from './textSanitize';

export type QuitMode = 'default' | 'last-window-closed' | 'explicit';

export type WindowLifecycleTokens = {
  quitMode: QuitMode;
  window_bounds: string;
  titlebar: boolean;
  focus: boolean;
  show: boolean;
  kind: string;
  is_movable: boolean;
  is_resizable: boolean;
  is_minimizable: boolean;
  display_id: string;
  window_background: string;
  app_id: string;
  window_min_size: string;
  window_decorations: boolean;
  tabbing_identifier: string;
};

export type WindowLifecycleRowId = keyof WindowLifecycleTokens;

export type WindowLifecycleRow = {
  id: WindowLifecycleRowId;
  label: string;
  value: string;
};

export const QUIT_MODES: readonly QuitMode[] = ['default', 'last-window-closed', 'explicit'];

export const WINDOW_LIFECYCLE_DEFAULTS: Readonly<WindowLifecycleTokens> = Object.freeze({
  quitMode: 'default',
  window_bounds: '',
  titlebar: true,
  focus: true,
  show: true,
  kind: '',
  is_movable: true,
  is_resizable: true,
  is_minimizable: true,
  display_id: '',
  window_background: '',
  app_id: '',
  window_min_size: '',
  window_decorations: true,
  tabbing_identifier: '',
});

const ROW_IDS: readonly WindowLifecycleRowId[] = [
  'quitMode',
  'window_bounds',
  'titlebar',
  'focus',
  'show',
  'kind',
  'is_movable',
  'is_resizable',
  'is_minimizable',
  'display_id',
  'window_background',
  'app_id',
  'window_min_size',
  'window_decorations',
  'tabbing_identifier',
];

function formatTokenValue(
  id: WindowLifecycleRowId,
  raw: unknown,
  fallback: string | boolean | QuitMode,
): string {
  if (id === 'quitMode') {
    if (typeof raw === 'string' && QUIT_MODES.some((mode) => mode === raw)) return raw;
    return 'default';
  }
  if (typeof fallback === 'boolean') {
    const resolved = typeof raw === 'boolean' ? raw : fallback;
    return resolved ? 'true' : 'false';
  }
  return sanitizeUiText(typeof raw === 'string' ? raw : fallback);
}

export function describeWindowLifecycle(
  tokens: Partial<WindowLifecycleTokens> = {},
): WindowLifecycleRow[] {
  return ROW_IDS.map((id) => ({
    id,
    label: id,
    value: formatTokenValue(
      id,
      ownProp(tokens, id),
      WINDOW_LIFECYCLE_DEFAULTS[id],
    ),
  }));
}
