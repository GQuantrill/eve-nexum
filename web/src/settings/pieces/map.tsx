// Map settings: this map's own settings, for everyone on it. Each piece shows
// only to who may see it (settings/access.ts), as the classic sidebar did.
import { useTranslation } from 'react-i18next';
import { MapThemeField } from '../../components/ui/MapThemeField';
import { GateExpiryField } from '../../components/ui/GateExpiryField';
import { SigAgeField } from '../../components/ui/SigAgeField';
import { MapLayoutSettings } from '../../components/ui/MapLayoutFields';
import { useMapAccess } from '../access';
import { LazyWhSweepToggle, MapPolicyToggle, MapBookmarkFormat, MapChainNumbering } from './mapShared';

/** This map's colours, for everyone on it: editors only. */
export function MapColoursPolicy() {
  return useMapAccess().canEditMapSettings ? <MapThemeField /> : null;
}

export function GateExpiryPolicy() {
  return useMapAccess().canEditMapSettings ? <GateExpiryField /> : null;
}

export function SigAgePolicy() {
  return useMapAccess().canEditMapSettings ? <SigAgeField /> : null;
}

/** The map's own layout (for everyone on it). */
export function MapLayoutPolicy() {
  return useMapAccess().hideTopologyTools ? null : <MapLayoutSettings />;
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
  return useMapAccess().hideTopologyTools ? null : <LazyWhSweepToggle />;
}

/** Shared bookmark formats and chain numbers (L+1). */
export function MapBookmarksPolicy() {
  if (!useMapAccess().canEditMapSettings) return null;
  return (
    <>
      <MapBookmarkFormat />
      <MapChainNumbering />
    </>
  );
}
