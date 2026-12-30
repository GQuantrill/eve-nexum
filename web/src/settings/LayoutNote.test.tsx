import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';

const auth: { firstSeenAt: string | null } = { firstSeenAt: null };
vi.mock('../context/AuthContext', async (orig) => ({
  ...(await orig<typeof import('../context/AuthContext')>()),
  useAuth: () => ({ user: { id: 1, characterId: 100, characterName: 'Pilot', role: 'full', characters: [], firstSeenAt: auth.firstSeenAt } }),
}));
vi.mock('../api/client', () => ({ api: vi.fn(async () => ({})), apiUrl: (p: string) => p }));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'en', changeLanguage: vi.fn() } }),
}));

import { LayoutNote } from './LayoutNote';
import { seedUserSettings, readUserSetting, _resetUserSettingsForTests } from '../hooks/useUserSetting';

const DAY = 86_400_000;
const layout = () => readUserSetting<string>('nexum.ui.layout', 'unset');

describe('the layout a pilot starts on, and the note', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    _resetUserSettingsForTests();
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it('a brand-new pilot starts on the new layout, with no note', () => {
    auth.firstSeenAt = new Date(Date.now() - DAY).toISOString();
    seedUserSettings({});
    render(<LayoutNote />);
    expect(layout()).toBe('new');
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.queryByText('settingsUi.noteTitle')).toBeNull();
  });

  it('an existing pilot moves to the clean layout and is told, once, where Classic is', () => {
    auth.firstSeenAt = new Date(Date.now() - 300 * DAY).toISOString();
    seedUserSettings({});
    render(<LayoutNote />);
    expect(layout()).toBe('new');
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.getByText('settingsUi.noteTitle')).toBeTruthy();
    fireEvent.click(screen.getByText('settingsUi.noteOk'));
    expect(layout()).toBe('new');
    expect(readUserSetting('nexum.ui.layoutNoteSeen', false)).toBe(true);
    expect(screen.queryByText('settingsUi.noteTitle')).toBeNull();
  });

  it('the note switches an existing pilot back to Classic on request', () => {
    auth.firstSeenAt = new Date(Date.now() - 300 * DAY).toISOString();
    seedUserSettings({});
    render(<LayoutNote />);
    act(() => { vi.advanceTimersByTime(5000); });
    fireEvent.click(screen.getByText('settingsUi.noteClassic'));
    expect(layout()).toBe('classic');
    expect(readUserSetting('nexum.ui.layoutNoteSeen', false)).toBe(true);
    expect(screen.queryByText('settingsUi.noteTitle')).toBeNull();
  });

  it("a pilot who already chose keeps their choice, and isn't asked", () => {
    auth.firstSeenAt = new Date(Date.now() - DAY).toISOString();
    seedUserSettings({ 'nexum.ui.layout': 'classic', 'nexum.ui.layoutNoteSeen': true });
    render(<LayoutNote />);
    expect(layout()).toBe('classic');
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.queryByText('settingsUi.noteTitle')).toBeNull();
  });
});
