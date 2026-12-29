import { describe, expect, test } from 'bun:test';
import { DEFAULT_WORKSPACE, WORKSPACE_KEY, readWorkspacePreferences, saveWorkspacePreferences, workspaceSceneDemand } from '../src/frame/workspacePreferences';

const storageWith = (value: unknown) => ({ getItem: () => JSON.stringify(value) });

describe('workspace preferences', () => {
  test('both participants are shown by default and media activation is not stored', () => {
    expect(readWorkspacePreferences(null)).toEqual(DEFAULT_WORKSPACE);
    expect(DEFAULT_WORKSPACE).toEqual({ panels: { assistant: true, user: true }, mode: 'screen' });
  });
  test('all four visibility combinations and both appearances survive a reload', () => {
    for (const assistant of [false, true]) for (const user of [false, true]) for (const mode of ['screen', 'plate'] as const) {
      const prefs = { panels: { assistant, user }, mode };
      let raw = '';
      const storage = { getItem: () => raw, setItem: (key: string, value: string) => { expect(key).toBe(WORKSPACE_KEY); raw = value; } };
      expect(saveWorkspacePreferences(storage, prefs)).toBe(true);
      expect(readWorkspacePreferences(storage)).toEqual(prefs);
      expect(Object.keys(JSON.parse(raw)).sort()).toEqual(['mode', 'panels']);
    }
  });
  test('malformed, denied and unavailable storage cannot break the workspace', () => {
    for (const value of [null, [], 'bad', { panels: { assistant: 'false', user: true } }, { panels: { assistant: false } }]) {
      expect(readWorkspacePreferences(storageWith(value)).panels).toEqual(DEFAULT_WORKSPACE.panels);
    }
    expect(readWorkspacePreferences({ getItem: () => '{broken' })).toEqual(DEFAULT_WORKSPACE);
    expect(readWorkspacePreferences({ getItem: () => { throw new Error('denied'); } })).toEqual(DEFAULT_WORKSPACE);
    expect(saveWorkspacePreferences(null, DEFAULT_WORKSPACE)).toBe(false);
    expect(saveWorkspacePreferences({ setItem: () => { throw new Error('denied'); } }, DEFAULT_WORKSPACE)).toBe(false);
  });
  test('valid panel choices survive an invalid appearance without accepting unknown modes', () => {
    expect(readWorkspacePreferences(storageWith({ panels: { assistant: false, user: true }, mode: 'unknown' })))
      .toEqual({ panels: { assistant: false, user: true }, mode: 'screen' });
  });
});

describe('workspace media demand', () => {
  test('no avatar source is requested before an explicit load, even when its profile is visible', () => {
    expect(workspaceSceneDemand({ portraits: true, workspace: true, panels: DEFAULT_WORKSPACE.panels, avatarEnabled: false }))
      .toEqual({ assistant: false, user: true });
  });
  test('hiding either participant drops only that participant’s demand', () => {
    for (const assistant of [false, true]) for (const user of [false, true]) {
      expect(workspaceSceneDemand({ portraits: true, workspace: true, panels: { assistant, user }, avatarEnabled: true }))
        .toEqual({ assistant, user });
    }
  });
  test('portraitless frames never request either media scene', () => {
    expect(workspaceSceneDemand({ portraits: false, workspace: false, panels: DEFAULT_WORKSPACE.panels, avatarEnabled: true }))
      .toEqual({ assistant: false, user: false });
  });
  test('explicit legacy frames retain both portrait scenes independently of workspace preferences', () => {
    expect(workspaceSceneDemand({ portraits: true, workspace: false, panels: { assistant: false, user: false }, avatarEnabled: false }))
      .toEqual({ assistant: true, user: true });
  });
});
