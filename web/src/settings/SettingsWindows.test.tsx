import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

// Who the pilot is: the one thing these tests change between cases. The rest
// of AuthContext (the role helpers) is the real code.
const auth: { role: string } = { role: 'full' };
vi.mock('../context/AuthContext', async (orig) => ({
  ...(await orig<typeof import('../context/AuthContext')>()),
  useAuth: () => ({ user: { id: 1, characterId: 100, characterName: 'Pilot', role: auth.role, characters: [] } }),
}));
vi.mock('../api/client', () => ({ api: vi.fn(async () => ({ shares: [], grants: [], counts: { last: 0, all: 0 } })), apiUrl: (p: string) => p }));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'en', changeLanguage: vi.fn() } }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));
// Big subtrees that decide nothing here.
vi.mock('../components/ui/MapSharesSection', () => ({ MapSharesSection: () => <div>share-grants</div> }));
vi.mock('../components/ui/MapAuditModal', () => ({ MapAuditModal: () => null }));
vi.mock('../components/ui/MergeMapModal', () => ({ MergeMapModal: () => null }));
vi.mock('./pieces/tools', () => ({
  ImportExportTool: () => <div>import-export</div>,
  TidyTools: () => null, ActivityTool: () => null, FleetTool: () => null,
}));

import { MapSettingsWindow } from './SettingsWindows';
import { useMapStore } from '../store/mapStore';

function openMap(kind: 'own' | 'sharedWithMe' | 'corp') {
  const map = {
    id: 'm1', name: 'Home chain', systems: [], connections: [],
    isCorpMap: kind === 'corp', isAllianceMap: false,
  };
  useMapStore.setState({
    activeMapId: 'm1',
    map: { ...useMapStore.getState().map, ...map } as never,
    maps: [{ ...map, sharedWithMe: kind === 'sharedWithMe', locked: false }] as never,
  });
}

const goTo = (cat: string) => fireEvent.click(screen.getByRole('button', { name: `settingsUi.mapCat.${cat}` }));
const lockedText = () => [...document.querySelectorAll('fieldset.settings-locked')].map((f) => f.textContent).join(' ');

describe('Map settings window: who can change what', () => {
  beforeEach(() => { cleanup(); localStorage.clear(); });

  it('the owner of a personal map changes everything, and sees no policy or reason', () => {
    auth.role = 'full';
    openMap('own');
    render(<MapSettingsWindow />);
    expect(document.querySelector('.settings-window__banner')).toBeNull();
    expect(document.querySelector('fieldset.settings-locked')).toBeNull();
    expect(screen.queryByRole('button', { name: 'settingsUi.mapCat.policy' })).toBeNull();
    goTo('sharing');
    expect(screen.getByText('share-grants')).toBeTruthy();
    expect(screen.queryByText('settingsUi.shareOwner')).toBeNull();
  });

  it('a pilot a personal map is shared with sees its colours read-only, with why', () => {
    auth.role = 'full';
    openMap('sharedWithMe');
    render(<MapSettingsWindow />);
    expect(screen.getByText('settingsUi.lockedOwner')).toBeTruthy();
    expect(lockedText()).toContain('mapSidebar.mapTheme.label');
    // The layout answers to anyone who can edit the map, not just the owner.
    expect(lockedText()).not.toContain('mapSidebar.mapLayout');
    goTo('sharing');
    expect(screen.getByText('settingsUi.shareOwner')).toBeTruthy();
    expect(screen.queryByText('share-grants')).toBeNull();
  });

  it('a read-only member of a corp map sees it all read-only, controls off, and who can change it', () => {
    auth.role = 'readonly';
    openMap('corp');
    render(<MapSettingsWindow />);
    expect(screen.getByText('settingsUi.lockedCorp')).toBeTruthy();
    expect(lockedText()).toContain('mapSidebar.mapTheme.label');
    expect(lockedText()).toContain('mapSidebar.mapLayout');
    for (const f of document.querySelectorAll('fieldset.settings-locked')) expect((f as HTMLFieldSetElement).disabled).toBe(true);
    goTo('mapBookmarks');
    expect(lockedText()).toContain('chainNumber.toggle');
    // No clear / restore of chain numbers from a locked view.
    expect(screen.queryByText('chainNumber.clearAll')).toBeNull();
    // Corp policy shows for a corp map (read-only by its own rule).
    expect(screen.getByRole('button', { name: 'settingsUi.mapCat.policy' })).toBeTruthy();
    goTo('sharing');
    expect(screen.getByText('settingsUi.shareCorp')).toBeTruthy();
  });

  it('a corp admin changes it all', () => {
    auth.role = 'admin';
    openMap('corp');
    render(<MapSettingsWindow />);
    expect(document.querySelector('.settings-window__banner')).toBeNull();
    expect(document.querySelector('fieldset.settings-locked')).toBeNull();
  });
});
