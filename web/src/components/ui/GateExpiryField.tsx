import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMapStore } from '../../store/mapStore';
import { api } from '../../api/client';
import { toast } from '../../utils/toastStore';
import { Select } from './Select';

// Map controls > Expire far gate links: gate connections (K-space routes
// flown) never die like wormholes do, so a map can have the ones far from home
// cleared once nobody has used them for a while. The server's sweep does the
// clearing (services/gateExpiry.ts); off by default.

const JUMPS = [2, 3, 5, 8, 10, 15];
const HOURS = [1, 2, 4, 8, 12, 24, 48];
const DEFAULT_HOURS = 4;

type GateExpiry = { jumps: number; hours: number } | null;

export function GateExpiryField() {
  const { t } = useTranslation();
  const map = useMapStore((s) => s.map);
  const current: GateExpiry = map.gateExpiry ?? null;
  const [saving, setSaving] = useState(false);

  function setInStore(gateExpiry: GateExpiry) {
    useMapStore.setState((s) => ({
      map: { ...s.map, gateExpiry },
      maps: s.maps.map((m) => (m.id === map.id ? { ...m, gateExpiry } : m)),
    }));
  }

  async function save(next: GateExpiry) {
    const before = current;
    setSaving(true);
    setInStore(next);
    try {
      await api(`/api/maps/${map.id}`, { method: 'PATCH', body: JSON.stringify({ gateExpiry: next }) });
    } catch (e) {
      setInStore(before);
      toast.error(e instanceof Error ? e.message : t('mapSidebar.updateSettingFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="map-sidebar__field">
      <label className="map-sidebar__label" htmlFor="gate-expiry-jumps">{t('mapSidebar.gateExpiry.label')}</label>
      <Select
        id="gate-expiry-jumps"
        value={current ? String(current.jumps) : ''}
        disabled={saving}
        onChange={(v) => void save(v === '' ? null : { jumps: Number(v), hours: current?.hours ?? DEFAULT_HOURS })}
        options={[
          { value: '', label: t('mapSidebar.gateExpiry.off') },
          ...JUMPS.map((n) => ({ value: String(n), label: t('mapSidebar.gateExpiry.jumps', { count: n }) })),
        ]}
      />
      {current && (
        <div className="map-sidebar__row">
          <label className="map-sidebar__label" htmlFor="gate-expiry-hours">{t('mapSidebar.gateExpiry.unused')}</label>
          <Select
            id="gate-expiry-hours"
            value={String(current.hours)}
            disabled={saving}
            onChange={(v) => void save({ jumps: current.jumps, hours: Number(v) })}
            options={[...new Set([...HOURS, current.hours])].sort((a, b) => a - b)
              .map((h) => ({ value: String(h), label: t('units.hours', { count: h }) }))}
          />
        </div>
      )}
      <div className="map-sidebar__hint">{t('mapSidebar.gateExpiry.hint')}</div>
    </div>
  );
}
