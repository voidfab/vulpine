import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { hoodParam, hoodTarget } from '../src/live2d/hood';
import { persistVigilSetting, readVigilSettings, SETTING_KEYS, storedAvatarHood, type SettingsStorage } from '../src/settings';


const ORIGIN = 'http://127.0.0.1:5173';
const ranges: Record<string, readonly [number, number]> = { ParamAngleX: [-30, 30], TOGGLE_HoodON: [0, 1], Param_Hood_Off: [0, 1] };
const range = (id: string) => ranges[id] ?? null;

function memoryStorage(): SettingsStorage & { items: Map<string, string> } {
  const items = new Map<string, string>();
  return { items, getItem: (key) => items.get(key) ?? null, setItem: (key, value) => { items.set(key, value); } };
}

describe('the hood', () => {
  test('a hood toggle is aimed at its top for on and its bottom for off', () => {
    const ids = ['ParamAngleX', 'TOGGLE_HoodON'];
    expect(hoodTarget(ids, range, true)).toEqual({ id: 'TOGGLE_HoodON', value: 1 });
    expect(hoodTarget(ids, range, false)).toEqual({ id: 'TOGGLE_HoodON', value: 0 });
  });

  test('an id that names off reads the other way round; a model with no hood is left alone', () => {
    expect(hoodTarget(['Param_Hood_Off'], range, true)).toEqual({ id: 'Param_Hood_Off', value: 0 });
    expect(hoodTarget(['ParamAngleX'], range, true)).toBeNull();
    expect(hoodTarget(['TOGGLE_HoodON'], () => null, true)).toBeNull();
  });

  test('the option is on unless switched off, remembered in this browser and mirrored by ?hood=0', () => {
    expect(readVigilSettings({ env: {}, search: '', origin: ORIGIN, storage: null }).avatarHood).toBe(true);
    expect(hoodParam('?hood=0')).toBe(false);
    expect(hoodParam('?hood=on')).toBe(true);
    expect(hoodParam('')).toBeNull();
    const storage = memoryStorage();
    const settings = { ...readVigilSettings({ env: {}, search: '', origin: ORIGIN, storage }), avatarHood: false };
    const search = persistVigilSetting('avatarHood', settings, { storage, location: { pathname: '/', search: '', hash: '' }, history: null });
    expect(search).toBe('?hood=0');
    expect(JSON.parse(storage.items.get(SETTING_KEYS.avatarHood)!)).toEqual({ on: false });
    expect(storedAvatarHood({ search: '', storage })).toBe(false);
    expect(storedAvatarHood({ search: '?hood=1', storage })).toBe(true);
  });

  test('the portrait sets the hood before the puppet each frame, and Look shows the switch for a Live2D model', () => {
    const portrait = readFileSync(path.join(import.meta.dir, '..', 'src', 'live2d', 'Live2DPortrait.tsx'), 'utf8');
    expect(portrait).toMatch(/if \(worn\) stage\.model\.set\(worn\.id, worn\.value\);\s*puppet\.apply\(stage\.model, frame\.current\);/);
    const look = readFileSync(path.join(import.meta.dir, '..', 'src', 'operations', 'sections', 'LookOptions.tsx'), 'utf8');
    expect(look).toContain("update('avatarHood', event.target.checked)");
  });
});
