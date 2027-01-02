import { OffMapNotice } from './components/map/OffMapNotice';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { AuthProvider } from './context/AuthProvider';
import { useAuth, isAdminRole } from './context/AuthContext';
import { seedUserSettings, readUserSetting, useUserSetting } from './hooks/useUserSetting';
import { useSeason, setActiveSeason } from './utils/seasonal';
import { THEME_KEY, THEME_DEFAULT, CUSTOM_THEMES_KEY, THEME_INTENSITY_KEY, THEME_INTENSITY_DEFAULT, applyTheme, parseCustomThemes, setOrgTheme, useOrgTheme, setMapTheme, MAP_THEMES_KEY } from './utils/themes';
import { applyMapMarkers, HOME_COLOR_KEY, HOME_COLOR_DEFAULT, HERE_COLOR_KEY, HERE_COLOR_DEFAULT, HERE_PULSE_KEY, HERE_PULSE_DEFAULT, HOME_SHAPE_KEY, HOME_SHAPE_DEFAULT, applyHomeShape } from './utils/mapMarkers';
import { MapCanvas } from './components/map/MapCanvas';
import { SystemPanel } from './components/ui/SystemPanel';
import { useLastSystemId, usePinnedPanels } from './components/ui/pinnedPanels';
import { ConnectionPanel } from './components/ui/ConnectionPanel';
import { Toolbar } from './components/ui/Toolbar';
import { MapSidebar } from './components/ui/MapSidebar';
import { Sidebar, PopoutView } from './components/ui/Sidebar';
import { ProximityOptInModal } from './components/ui/ProximityOptInModal';
import { AnnouncerOptInModal } from './components/ui/AnnouncerOptInModal';
import { CommandPaletteModal } from './components/ui/CommandPaletteModal';
import { WelcomeTour } from './components/ui/WelcomeTour';
import { LayoutNote } from './settings/LayoutNote';
import { Toaster } from './components/ui/Toaster';
import { toast } from './utils/toastStore';
import { useRefreshLastKnown } from './hooks/useRefreshLastKnown';
import { SCAN_ROUTE_RE } from './utils/dscanView';
import { retryStale } from './utils/staleChunk';

// Route-level code splitting. Each of these is reached by exactly one branch
// of the switch in AppShell, and most people hit none of them:
//   AdminPage      2.5k lines + chart.js, for admins only
//   LandingPage    the public page + its interactive DemoMap, for the logged out
//   SharedMapView  only ever reached through a /share/<token> link
// Statically imported, all three shipped to every mapper on every load.
const LandingPage   = lazy(retryStale(() => import('./components/ui/LandingPage').then((m) => ({ default: m.LandingPage }))));
const AdminPage     = lazy(retryStale(() => import('./components/ui/AdminPage').then((m) => ({ default: m.AdminPage }))));
const SharedMapView = lazy(retryStale(() => import('./components/ui/SharedMapView').then((m) => ({ default: m.SharedMapView }))));
// The public d-scan analyser page (#/dscan, #/dscan/<id>).
const DscanPage     = lazy(retryStale(() => import('./components/dscan/DscanPage').then((m) => ({ default: m.DscanPage }))));
// The public usage figures (#/usage/<token>), the link made in Reports.
const UsagePage     = lazy(retryStale(() => import('./components/usage/UsagePage').then((m) => ({ default: m.UsagePage }))));

// The same screen the auth check already shows while it waits, reused so a
// route chunk arriving looks like loading rather than like a flicker.
function RouteLoading() {
  return (
    <div className="loading-screen">
      <img className="loading-screen__logo" src="/screen.png" alt="Nexum" />
    </div>
  );
}
import { applyDensity, normaliseDensity, DEFAULT_DENSITY } from './utils/density';
import i18n from './i18n';
import { TooltipLayer } from './components/ui/TooltipLayer';
import { useMapStore } from './store/mapStore';
import { useLocationTracking } from './hooks/useLocationTracking';
import { useMapEventStream } from './hooks/useMapEventStream';
import { useAnnouncerEvents } from './hooks/useAnnouncerEvents';
import { useMapPresence } from './hooks/useMapPresence';
import { useHashRoute } from './hooks/useHashRoute';
import { usePageviewTracking } from './hooks/usePageviewTracking';
import { useIdleLock } from './hooks/useIdleLock';
import { useAltJumpLog } from './hooks/useAltJumpLog';
import { LockScreen } from './components/ui/LockScreen';
import { ScopePickerModal } from './components/ui/ScopePickerModal';
import { startScanPaste } from './desktop/scanPaste';
import { startIntel } from './desktop/intel';
import { POPOUT_PANE, startPopoutHost, startPopoutWindow } from './utils/popout';

// Which signed-in user we've already hydrated prefs/settings for. MapApp
// unmounts when you navigate away (e.g. to /admin) and re-mounts on return;
// hydration must happen once per login, NOT on every mount, or the re-mount
// would re-seed from the stale login-time user object and wipe any preference
// changed in-session. Module-scoped so it survives MapApp unmount/remount.
let hydratedForUserId: number | null = null;

function MapApp() {
  const { user } = useAuth();
  // Keeps the cached last-known location honest once the pilot logs off.
  useRefreshLastKnown();
  const mapId               = useMapStore((s) => s.map.id);
  const selectedSystemId    = useMapStore((s) => s.selectedSystemId);
  const selectedConnectionId = useMapStore((s) => s.selectedConnectionId);
  const hasPinned           = usePinnedPanels()[0].length > 0;
  const lastSystemId        = useLastSystemId();
  const loadMaps            = useMapStore((s) => s.loadMaps);
  const applyPreferences    = useMapStore((s) => s.applyPreferences);
  const uiZoom              = useMapStore((s) => s.uiZoom);
  const resetUniformSizes   = useMapStore((s) => s.resetUniformSizes);

  // Apply the user's UI scale as a CSS custom property. The global stylesheets' `font-size`
  // declarations multiply through `calc(Npx * var(--font-scale, 1))`, so
  // only text scales — layout boxes stay the same size and React Flow /
  // modal positioning math keeps working. Previously this used CSS
  // `zoom`, which broke `getBoundingClientRect` for click hit-tests and
  // shifted "centre on system" off-target.
  //
  // After the font scale changes, the natural width/height of every
  // SystemNode is now different. Drop the cached natural sizes so the
  // uniform-size clamp re-computes from fresh measurements; otherwise
  // nodes stay pinned to the old max.
  useEffect(() => {
    document.documentElement.style.setProperty('--font-scale', String(uiZoom));
    resetUniformSizes();
    return () => { document.documentElement.style.removeProperty('--font-scale'); };
  }, [uiZoom, resetUniformSizes]);

  // Desktop app only (a no-op in a browser): probe-scanner results the app
  // picks up from the clipboard arrive as a paste on the map.
  useEffect(() => startScanPaste(), []);
  // Desktop app only: intel-channel reports pulse the systems they name.
  useEffect(() => startIntel(!!POPOUT_PANE), []);
  // A pop-out window: close when its pane is brought back (utils/popout.ts).
  useEffect(() => startPopoutWindow(), []);
  useEffect(() => startPopoutHost(), []);

  // Colour-vision mode → data attribute on <html>; the --cv-* palette
  // overrides in those sheets key off it. 'off' (or unset) leaves the defaults.
  const [colorVision] = useUserSetting<string>('nexum.a11y.colorVision', 'off');
  useEffect(() => {
    if (colorVision && colorVision !== 'off') {
      document.documentElement.dataset.colorVision = colorVision;
    } else {
      delete document.documentElement.dataset.colorVision;
    }
  }, [colorVision]);

  // Colour theme → data-theme on <html>; styles/themes.css re-derives the
  // chrome tokens from it. The default leaves tokens.css as it is.
  const [theme] = useUserSetting<string>(THEME_KEY, THEME_DEFAULT);
  const [customThemes] = useUserSetting<unknown>(CUSTOM_THEMES_KEY, []);
  const [themeIntensity] = useUserSetting<number>(THEME_INTENSITY_KEY, THEME_INTENSITY_DEFAULT);
  // The season (utils/seasonal.ts) → data-season on <html>, set first: the
  // theme reads it (the default colours turn festive in season).
  const season = useSeason();
  // The org's colour theme (utils/themes.ts): the theme for anyone who hasn't
  // picked one, so a change to it is applied too.
  const orgTheme = useOrgTheme();
  // The open map's own colours (Map settings), ahead of the pilot's theme,
  // unless they have turned map colours off.
  const mapTheme = useMapStore((s) => s.map.theme);
  const [mapThemesOn] = useUserSetting<boolean>(MAP_THEMES_KEY, true);
  const mapThemeKey = mapThemesOn && mapTheme ? JSON.stringify(mapTheme) : '';
  useEffect(() => {
    setActiveSeason(season);
    setMapTheme(mapThemeKey ? JSON.parse(mapThemeKey) : null);
    applyTheme(theme, parseCustomThemes(customThemes), themeIntensity);
  }, [season, theme, customThemes, themeIntensity, orgTheme, mapThemeKey]);

  // The home system's outline shape → data-home-shape on <html>.
  const [homeShape] = useUserSetting<string>(HOME_SHAPE_KEY, HOME_SHAPE_DEFAULT);
  useEffect(() => { applyHomeShape(homeShape); }, [homeShape]);

  // Home / you-are-here marker colours and pulse strength → CSS variables.
  const [homeColor] = useUserSetting<string>(HOME_COLOR_KEY, HOME_COLOR_DEFAULT);
  const [hereColor] = useUserSetting<string>(HERE_COLOR_KEY, HERE_COLOR_DEFAULT);
  const [herePulse] = useUserSetting<string>(HERE_PULSE_KEY, HERE_PULSE_DEFAULT);
  useEffect(() => {
    applyMapMarkers(homeColor, hereColor, herePulse);
  }, [homeColor, hereColor, herePulse]);

  // Interface density → data attribute on <html>, same mechanism as the colour
  // palette above. This is the box metrics around the text; --font-scale above
  // is the text itself. They are deliberately independent, so large type in
  // tight chrome is a reachable combination.
  const [density] = useUserSetting<string>('nexum.ui.density', DEFAULT_DENSITY);
  useEffect(() => {
    applyDensity(normaliseDensity(density));
  }, [density]);

  // Only re-run when the user's identity changes, not on every shape mutation
  // of the user object (panel reorder, prefs toggle, etc).
  const userId = user?.id;

  useEffect(() => {
    // Seed prefs/settings from the login-time user ONCE per signed-in user.
    // Re-running on a MapApp re-mount (navigating to /admin and back) would
    // re-apply the stale login-time values and clobber anything the user
    // changed in-session — the reported "options reset on return" bug.
    if (user) {
      if (hydratedForUserId !== user.id) {
        hydratedForUserId = user.id;
        applyPreferences({ compactMode: user.compactMode, snapToGrid: user.snapToGrid, showMinimap: user.showMinimap, uniformSize: user.uniformSize, showStatics: user.showStatics, easyConnect: user.easyConnect, connectionThickness: user.connectionThickness, routeMode: user.routeMode, uiZoom: user.uiZoom, panelOrder: user.panelOrder });
        // Before the settings, so the theme they point at ('org') is known.
        setOrgTheme(user.orgTheme ?? null);
        seedUserSettings(user.uiSettings ?? {}, user.orgDefaults ?? {});
        // Push the now-canonical trackJumps from the hydrated user-settings
        // cache into the map store. (mapStore's init runs before /auth/me
        // resolves, so it pulled from localStorage only.)
        useMapStore.setState({ trackJumps: readUserSetting<boolean>('nexum.trackJumps', true) });
      }
    } else {
      // Logged out — allow the next login (even the same user) to re-hydrate.
      hydratedForUserId = null;
      setOrgTheme(null);
      setMapTheme(null);
    }
    loadMaps();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, loadMaps, applyPreferences]);

  // Re-fetch the maps list whenever the tab regains focus. Catches the
  // case where a map owner revoked a grant while the recipient had the
  // tab in the background — loadMaps' revocation-detection then bumps
  // them out of the now-inaccessible map automatically.
  useEffect(() => {
    if (!userId) return;
    const onFocus = () => { loadMaps(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [userId, loadMaps]);

  const panelSideBySide = useMapStore((s) => s.panelSideBySide);

  // A pop-out window shows one pane. It loads the map like the main window,
  // but tracks no jumps and speaks no announcements: the main window does.
  useLocationTracking(!!mapId && !POPOUT_PANE);
  useAltJumpLog(!!mapId && !POPOUT_PANE);
  useMapEventStream();
  useAnnouncerEvents(!POPOUT_PANE);
  useMapPresence();

  if (POPOUT_PANE) {
    return (
      <ReactFlowProvider>
        <PopoutView id={POPOUT_PANE} />
      </ReactFlowProvider>
    );
  }

  return (
    <ReactFlowProvider>
      <div className="layout">
        <Toolbar />
        <div className="layout__body">
          <Sidebar />
          <div className={`layout__main${panelSideBySide ? ' layout__main--side' : ''}`}>
            {/* The map and its overlay share a positioning context, so the
                map-sidebar anchors to the MAP's right edge rather than the
                whole main area — otherwise it floats over the docked panel in
                the side-by-side layout. */}
            <div className="layout__map">
              <MapCanvas />
              <MapSidebar />
              <OffMapNotice />
            </div>
            {/* Also kept mounted for pinned floating panes, which stay up
                with nothing selected (pinnedPanels.ts). */}
            {(selectedSystemId || (hasPinned && lastSystemId)) && <SystemPanel />}
            {selectedConnectionId && <ConnectionPanel />}
          </div>
        </div>
      </div>
      <ProximityOptInModal />
      <AnnouncerOptInModal />
      <CommandPaletteModal />
      <WelcomeTour />
      <LayoutNote />
    </ReactFlowProvider>
  );
}

function AppShell() {
  const { user, loading, locked, unlock, logout } = useAuth();
  const [path] = useHashRoute();

  // Share links bypass the auth gate (see the early return below); computed up
  // here so the analytics page label can account for them too.
  const shareMatch = path.match(/^\/share\/([0-9a-fA-F-]{36})$/);
  // The d-scan analyser is public too: anyone can paste a scan or open a link.
  const dscanMatch = SCAN_ROUTE_RE.exec(path);
  const usageMatch = path.match(/^\/usage\/([A-Za-z0-9_-]{20,64})$/);

  // Logical page for GA4. Landing and map share the same '/' URL, so we send a
  // view-derived path rather than the raw URL: '/landing' when signed out,
  // '/map' for the map, the real path under '/admin', '/share' for share
  // links. null while auth is still loading, so we never log the wrong view.
  const analyticsPage = loading
    ? null
    : shareMatch
      ? '/share'
      : usageMatch
        ? '/usage'
      : dscanMatch
        ? '/dscan'
        : !user
        ? '/landing'
        : path.startsWith('/admin') && (user.canViewReports || (isAdminRole(user.role) && (user.corpMode || user.allianceMode)))
          ? path
          : '/map';
  usePageviewTracking(analyticsPage);

  // Idle-lock after IDLE_LOCK_MINUTES (default 30, 0 = never; only while
  // logged in and not already locked). Pauses the UI without ending the
  // session, so "Continue" resumes with no SSO; the map unmounts while locked,
  // stopping its ESI polling.
  useIdleLock(!!user && !locked, user?.idleLockMinutes);

  // After the add-character SSO flow the server redirects with ?added=<name>
  // on success or ?link_error=<code> on failure (e.g. the character isn't in
  // the corp). Toast the outcome once, then strip the params so a refresh
  // doesn't re-toast.
  //
  // Anyone can put these params on a link to nexum, so nothing here trusts
  // them on their own: a name is only shown when it is one of the signed-in
  // account's characters (otherwise "Character 're-login at evil.example'
  // added" would show as a green success toast), and the login event needs a
  // signed-in user and fires once per tab session.
  const [urlFlash] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const flash = {
      added: params.get('added'),
      // After "Change what nexum can access": the character re-authorised
      // with its new set of scopes.
      accessUpdated: params.get('access_updated'),
      linkError: params.get('link_error'),
      // The server adds ?login=success on the redirect right after an EVE SSO login.
      loggedIn: params.get('login') === 'success',
    };
    if (flash.added || flash.accessUpdated || flash.linkError || flash.loggedIn) {
      // Strip at once so a refresh doesn't repeat the toast or the event.
      const url = new URL(window.location.href);
      for (const k of ['added', 'access_updated', 'link_error', 'login']) url.searchParams.delete(k);
      window.history.replaceState({}, '', url.toString());
    }
    return flash;
  });
  const flashDone = useRef(false);
  useEffect(() => {
    if (flashDone.current || loading) return;
    const { added, accessUpdated, linkError, loggedIn } = urlFlash;
    if (!added && !accessUpdated && !linkError && !loggedIn) return;
    flashDone.current = true;
    const mine = (name: string | null) =>
      !!name && !!user && (user.characterName === name || user.characters.some((c) => c.characterName === name));

    // Push a GTM "login" event so a tag can record the sign-in. dataLayer is
    // created by the GTM snippet in index.html; guard in case it's absent.
    if (loggedIn && user) {
      const key = `nexum.loginTracked.${user.characterId}`;
      let seen = false;
      try { seen = sessionStorage.getItem(key) === '1'; sessionStorage.setItem(key, '1'); } catch { /* storage blocked */ }
      if (!seen) {
        window.dataLayer = window.dataLayer || [];
        window.dataLayer.push({ event: 'login', method: 'eve_sso' });
      }
    }
    // Emit on a macrotask so the Toaster (a sibling) has subscribed before we
    // notify, and deliberately do NOT clear it on cleanup — otherwise
    // StrictMode's mount/unmount/remount would cancel it and nothing shows.
    setTimeout(() => {
      if (mine(added)) toast.success(i18n.t('account.characterAdded', { name: added }));
      if (mine(accessUpdated)) toast.success(i18n.t('scopes.updated', { name: accessUpdated }));
      if (linkError && user) toast.error(i18n.t(linkError === 'not_in_corp' ? 'account.linkFailedNotInCorp' : 'account.linkFailed'));
    }, 0);
  }, [urlFlash, loading, user]);

  // Share links bypass the entire auth gate — a guest with the URL should
  // be able to load the map without ever seeing the landing page. Matched
  // (shareMatch is computed above) BEFORE the user/loading checks below.
  if (shareMatch) return <Suspense fallback={<RouteLoading />}><SharedMapView token={shareMatch[1]} /></Suspense>;
  if (usageMatch) return <Suspense fallback={<RouteLoading />}><UsagePage token={usageMatch[1]} /></Suspense>;

  if (loading) return <RouteLoading />;

  // After the auth check rather than before it, unlike share links: the page
  // offers "back to map" or "home" depending on whether you are logged in.
  if (dscanMatch) return <Suspense fallback={<RouteLoading />}><DscanPage id={dscanMatch[1]} /></Suspense>;

  if (!user) return <Suspense fallback={<RouteLoading />}><LandingPage /></Suspense>;

  // Idle-locked: session is still valid, the UI is just paused. Rendering this
  // instead of the map unmounts the map (and its ESI polling); "Continue"
  // resumes instantly with no SSO.
  if (locked) return <LockScreen user={user} onResume={unlock} onLogout={logout} />;

  // Hash routes — admins (corp or alliance) reach /admin/* in a restricted
  // (corp/alliance) deployment; solo mode has no other users to manage, so the
  // section is hidden. The reports character is always allowed regardless.
  if (path.startsWith('/admin') && (user.canViewReports || (isAdminRole(user.role) && (user.corpMode || user.allianceMode)))) {
    return <Suspense fallback={<RouteLoading />}><AdminPage /></Suspense>;
  }

  return <MapApp />;
}

export default function App() {
  return (
    <AuthProvider>
      <AppShell />
      <Toaster />
      <ScopePickerModal />
      <TooltipLayer />
    </AuthProvider>
  );
}
