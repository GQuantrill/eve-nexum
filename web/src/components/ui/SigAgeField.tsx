import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMapStore } from '../../store/mapStore';
import { api } from '../../api/client';
import { toast } from '../../utils/toastStore';
import { Select } from './Select';

// Map controls > Remove old signatures: signatures nobody has edited or pasted
// again for this many days are removed by the server's sweep
// (services/sigAgeSweep.ts). Off by default. Combat sites can last up to 30
// days, hence the long choices.

const DAYS = [1, 2, 3, 5, 7, 14, 30, 45, 60];

export function SigAgeField() {
  const { t } = useTranslation();
  const map = useMapStore((s) => s.map);
  const current = map.sigMaxAgeDays ?? null;
  const [saving, setSaving] = useState(false);

  function setInStore(sigMaxAgeDays: number | null) {
    useMapStore.setState((s) => ({
      map: { ...s.map, sigMaxAgeDays },
      maps: s.maps.map((m) => (m.id === map.id ? { ...m, sigMaxAgeDays } : m)),
    }));
  }

  async function save(next: number | null) {
    const before = current;
    setSaving(true);
    setInStore(next);
    try {
      await api(`/api/maps/${map.id}`, { method: 'PATCH', body: JSON.stringify({ sigMaxAgeDays: next }) });
    } catch (e) {
      setInStore(before);
      toast.error(e instanceof Error ? e.message : t('mapSidebar.updateSettingFailed'));
    } finally {
      setSaving(false);
    }
  }

  const options = [...new Set([...DAYS, ...(current ? [current] : [])])].sort((a, b) => a - b);
  return (
    <div className="map-sidebar__field">
      <label className="map-sidebar__label" htmlFor="sig-max-age">{t('mapSidebar.sigMaxAge.label')}</label>
      <Select
        id="sig-max-age"
        value={current ? String(current) : ''}
        disabled={saving}
        onChange={(v) => void save(v === '' ? null : Number(v))}
        options={[
          { value: '', label: t('mapSidebar.sigMaxAge.off') },
          ...options.map((d) => ({ value: String(d), label: t('mapSidebar.sigMaxAge.days', { count: d }) })),
        ]}
      />
      <div className="map-sidebar__hint">{t('mapSidebar.sigMaxAge.hint')}</div>
    </div>
  );
}
