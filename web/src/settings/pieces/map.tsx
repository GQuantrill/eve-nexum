// Map settings: this map's own settings, for everyone on it. Each piece shows
// only to who may see it (settings/access.ts), as the classic sidebar did.
import { useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useMapStore } from '../../store/mapStore';
import { MapSharesSection } from '../../components/ui/MapSharesSection';
import { MapAuditModal } from '../../components/ui/MapAuditModal';
import { Locked } from '../locked';
import { useShowLocked } from '../lockedContext';
import { MapThemeField } from '../../components/ui/MapThemeField';
import { GateExpiryField } from '../../components/ui/GateExpiryField';
import { SigAgeField } from '../../components/ui/SigAgeField';
import { MapLayoutSettings } from '../../components/ui/MapLayoutFields';
import { useMapAccess } from '../access';
import { LazyWhSweepToggle, MapPolicyToggle, MapBookmarkFormat, MapChainNumbering, ShareSection } from './mapShared';

/** Shown when allowed; otherwise left out, or read-only in the new Map
 *  settings window (settings/locked.tsx). */
function Gated({ allowed, children }: { allowed: boolean; children: ReactNode }) {
  const showLocked = useShowLocked();
  if (allowed) return <>{children}</>;
  return showLocked ? <Locked>{children}</Locked> : null;
}

/** This map's colours, for everyone on it: editors only. */
export function MapColoursPolicy() {
  return <Gated allowed={useMapAccess().canEditMapSettings}><MapThemeField /></Gated>;
}

export function GateExpiryPolicy() {
  return <Gated allowed={useMapAccess().canEditMapSettings}><GateExpiryField /></Gated>;
}

export function SigAgePolicy() {
  return <Gated allowed={useMapAccess().canEditMapSettings}><SigAgeField /></Gated>;
}

/** The map's own layout (for everyone on it). */
export function MapLayoutPolicy() {
  return <Gated allowed={!useMapAccess().hideTopologyTools}><MapLayoutSettings /></Gated>;
}

/** Org maps opt in per map (set by admins), and only sync with the same
 *  corp's / alliance's other opted-in maps. */
export function CrossMapSyncPolicy() {
  const { t } = useTranslation();
  const { isOrgMap, isAllianceMap } = useMapAccess();
  if (!isOrgMap) return null;
  return (
    <MapPolicyToggle
      field="crossMapSync"
      label={t('mapSidebar.crossMapSyncOrg')}
      hint={t(isAllianceMap ? 'mapSidebar.crossMapSyncAllianceHelp' : 'mapSidebar.crossMapSyncCorpHelp')}
    />
  );
}

/** Corp/alliance maps use a map-level policy that overrides everyone's
 *  personal K-space setting while they're on this map. */
export function SkipKspacePolicy() {
  const { t } = useTranslation();
  if (!useMapAccess().isOrgMap) return null;
  return <MapPolicyToggle field="skipKspace" label={t('mapSidebar.corpSkipKspace')} hint={t('mapSidebar.corpSkipKspaceHint')} />;
}

export function CollapsedHolesPolicy() {
  return <Gated allowed={!useMapAccess().hideTopologyTools}><LazyWhSweepToggle /></Gated>;
}

/** Shared bookmark formats and chain numbers (L+1). */
export function MapBookmarksPolicy() {
  return (
    <Gated allowed={useMapAccess().canEditMapSettings}>
      <MapBookmarkFormat />
      <MapChainNumbering />
    </Gated>
  );
}

/** Live broadcast (a public link to watch the map). Who may share only. */
export function SharePolicy() {
  return useMapAccess().canShare ? <ShareSection /> : null;
}

/** Share the map with pilots, corps and alliances. Who may share only. */
export function ShareGrantsPolicy() {
  return useMapAccess().canShare ? <MapSharesSection /> : null;
}

/** The map's audit log: the same people as sharing (requireMapAdmin). */
export function AuditPolicy() {
  const { t } = useTranslation();
  const { canShare } = useMapAccess();
  const mapId = useMapStore((s) => s.map.id);
  const mapName = useMapStore((s) => s.map.name);
  const [open, setOpen] = useState(false);
  if (!canShare || !mapId) return null;
  return (
    <>
      <div className="map-sidebar__hint">{t('audit.sidebarHint')}</div>
      <button type="button" className="map-sidebar__action" onClick={() => setOpen(true)}>
        {t('audit.open')}
      </button>
      {open && createPortal(
        <MapAuditModal mapId={mapId} mapName={mapName} onClose={() => setOpen(false)} />,
        document.body,
      )}
    </>
  );
}
