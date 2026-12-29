import type { DiagnosticRowEntry } from '@voidfab/vulpine-voice-ui';
import type { PluginItemTone, PluginReading, PluginReadings, VoicePluginId } from '@voidfab/vulpine-voice-client/presentation';
import { cleanDisplayText } from '../displaySanitize';
import { deviceOptionMeta } from '../deviceSelection';
import { cameraOptionLabel, type CameraDevice } from '../effects/cameraChoice';
import { characterFor } from '../portrait/faceFrames';
import type { VigilSession } from '../session/useVigilSession';

const MAX_DIAGNOSTIC_DEPTH = 12;

export const OPERATIONS_TABS = ['look', 'voice', 'session', 'diagnostics'] as const;
export type OperationsTab = (typeof OPERATIONS_TABS)[number];

const TAB_KEY_STEPS: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
const PLUGIN_ITEM_TONES: readonly PluginItemTone[] = ['attention', 'done', 'cancelled', 'failed'];

export function cleanText(value: string | null | undefined): string {
  return typeof value === 'string' ? cleanDisplayText(value) : '';
}

export function resolveInitialTab(initialTab: OperationsTab | undefined): OperationsTab {
  return initialTab && OPERATIONS_TABS.some((candidate) => candidate === initialTab) ? initialTab : 'look';
}

export function nextTabForKey(id: OperationsTab, key: string): OperationsTab | null {
  if (key === 'Home') return OPERATIONS_TABS[0];
  if (key === 'End') return OPERATIONS_TABS[OPERATIONS_TABS.length - 1];
  if (!Object.hasOwn(TAB_KEY_STEPS, key)) return null;
  const step = TAB_KEY_STEPS[key] ?? 0;
  const index = OPERATIONS_TABS.indexOf(id);
  if (index < 0) return OPERATIONS_TABS[0];
  return OPERATIONS_TABS[(index + step + OPERATIONS_TABS.length) % OPERATIONS_TABS.length] ?? null;
}

export function formatClock(at: number): string {
  if (typeof at !== 'number' || !Number.isFinite(at)) return '';
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? '' : cleanDisplayText(date.toLocaleTimeString());
}

export function clampLevelPercent(level: number): number {
  if (typeof level !== 'number' || !Number.isFinite(level)) return 0;
  return Math.round(Math.max(0, Math.min(1, level)) * 100);
}

export function clampInputChannel(channel: number, maxChannel: number): number {
  const limit = typeof maxChannel === 'number' && Number.isFinite(maxChannel) && maxChannel >= 1 ? Math.floor(maxChannel) : 1;
  if (typeof channel !== 'number' || !Number.isInteger(channel) || channel < 1) return 1;
  return Math.min(limit, channel);
}

export function parseInputChannel(raw: string, maxChannel: number): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const channel = Number(trimmed);
  return Number.isInteger(channel) && channel >= 1 && channel <= maxChannel ? channel : null;
}

export function formatBargeInLevel(level: number): string {
  return typeof level === 'number' && Number.isFinite(level) ? String(level) : '0';
}

export function safePluginTone(tone: string | null | undefined): PluginItemTone | undefined {
  return PLUGIN_ITEM_TONES.find((candidate) => candidate === tone);
}

export function ownPluginReading(plugins: PluginReadings | null | undefined, id: VoicePluginId): PluginReading | undefined {
  return plugins && Object.hasOwn(plugins, id) ? plugins[id] : undefined;
}

/** The persona as Vigil names it (the Operator), never the catalog id the gateway bound. */
export function personaWord(vigil: Pick<VigilSession, 'supportCharacter' | 'characters'>): string {
  const displayName = characterFor(vigil.supportCharacter, vigil.characters)?.displayName;
  return cleanText(displayName) || cleanText(vigil.supportCharacter);
}

function sanitizeDiagnosticValue(value: unknown, seen: WeakSet<object>, depth: number): unknown {
  if (typeof value === 'string') return cleanDisplayText(value);
  if (!value || typeof value !== 'object') return value;
  return sanitizeDiagnosticObject(value, seen, depth);
}

function sanitizePlainEntries(data: object, seen: WeakSet<object>, depth: number): object {
  const out: object = Object.create(null);
  for (const key of Object.keys(data)) {
    const cleanKey = cleanDisplayText(key);
    if (!cleanKey || cleanKey === '__proto__' || cleanKey === 'constructor' || cleanKey === 'prototype') continue;
    let rawValue: unknown;
    try {
      rawValue = Reflect.get(data, key);
    } catch {
      // REASON: hostile diagnostic property getter degrades cleanly instead of crashing the panel
      rawValue = '[unreadable]';
    }
    Object.defineProperty(out, cleanKey, {
      value: sanitizeDiagnosticValue(rawValue, seen, depth + 1),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

function sanitizeDiagnosticObject(data: object, seen: WeakSet<object>, depth: number): object {
  if (seen.has(data)) return { value: '[circular]' };
  if (depth >= MAX_DIAGNOSTIC_DEPTH) return { value: '[truncated]' };
  seen.add(data);
  try {
    if (Array.isArray(data)) return data.map((item) => sanitizeDiagnosticValue(item, seen, depth + 1));
    let proto: unknown;
    try {
      proto = Object.getPrototypeOf(data);
    } catch {
      // REASON: hostile Proxy getPrototypeOf trap fails closed
      return {};
    }
    if (proto !== Object.prototype && proto !== null) return data;
    return sanitizePlainEntries(data, seen, depth);
  } finally {
    seen.delete(data);
  }
}

export function sanitizeDiagnostics(entries: readonly DiagnosticRowEntry[]): DiagnosticRowEntry[] {
  return entries.map((entry) => ({
    ...entry,
    source: cleanText(entry.source),
    event: cleanText(entry.event),
    data: entry.data && typeof entry.data === 'object' ? sanitizeDiagnosticObject(entry.data, new WeakSet(), 0) : undefined,
  }));
}

export function formatDefaultMicOption(known: boolean, choiceLabel: string, fallbackLabel: string): string {
  return !known && choiceLabel ? `${choiceLabel} (by name)` : fallbackLabel;
}

export function listMicDeviceOptions(
  devices: VigilSession['micDevices'],
  fallbackPrefix: string,
): Array<{ id: string; label: string; disabled: boolean }> {
  const options: Array<{ id: string; label: string; disabled: boolean }> = [];
  for (const device of devices) {
    if (!device.deviceId || device.deviceId === 'default') continue;
    const fallback = `${fallbackPrefix} ${options.length + 1}`;
    const meta = deviceOptionMeta(device, 'audioinput', cleanText(device.label) || fallback);
    options.push({ id: device.deviceId, label: meta.label, disabled: !meta.selectable });
  }
  return options;
}

export function listCameraDeviceOptions(
  cameras: readonly CameraDevice[],
): Array<{ id: string; label: string; disabled: boolean }> {
  return cameras.map((device, index) => {
    const meta = deviceOptionMeta(device, 'videoinput', cameraOptionLabel(device, index));
    return { id: device.deviceId, label: meta.label, disabled: !meta.selectable };
  });
}
