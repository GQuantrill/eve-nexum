import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api/client', () => ({ api: vi.fn().mockResolvedValue({}), apiUrl: (p: string) => p }));

import { _resetUserSettingsForTests, seedUserSettings, readUserSetting } from '../hooks/useUserSetting';
import { shouldSkipConfirm, setSkipConfirm, SKIP_CONFIRM_KEY } from './confirmPref';

beforeEach(() => {
  localStorage.clear();
  _resetUserSettingsForTests();
});

describe('the shared "don\'t ask again"', () => {
  it('is a synced setting now', () => {
    seedUserSettings({});
    expect(shouldSkipConfirm()).toBe(false);
    setSkipConfirm(true);
    expect(shouldSkipConfirm()).toBe(true);
    expect(readUserSetting(SKIP_CONFIRM_KEY, null)).toBe(true);
    setSkipConfirm(false);
    expect(shouldSkipConfirm()).toBe(false);
  });

  it('keeps a tick made when it lived in this browser alone', () => {
    // The old code stored the string 'true' straight into localStorage.
    localStorage.setItem(SKIP_CONFIRM_KEY, 'true');
    seedUserSettings({});
    expect(shouldSkipConfirm()).toBe(true);
    _resetUserSettingsForTests();
    seedUserSettings({ [SKIP_CONFIRM_KEY]: 'true' });
    expect(shouldSkipConfirm()).toBe(true);
  });
});
