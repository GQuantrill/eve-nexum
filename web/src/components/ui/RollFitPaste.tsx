import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { createStaticResource } from '../../hooks/createStaticResource';
import { fitMass, type ShipMassTable } from '../../utils/fitMass';

// Paste a fit into the roll plan: reads the ship and its mass modules and
// adds the ship with its real cold and hot mass. The ship data loads only
// when the box first opens.

const { useResource: useShipMasses } = createStaticResource<ShipMassTable>(
  '/api/wormholes/ship-masses', { ships: {}, mods: {}, aliases: {} });

interface Props {
  massShort: (kg: number) => string;
  onAdd: (name: string, coldKg: number, hotKg: number) => void;
  onClose: () => void;
}

export function RollFitPaste({ massShort, onAdd, onClose }: Props) {
  const { t } = useTranslation();
  const table = useShipMasses();
  const [text, setText] = useState('');
  const loaded = Object.keys(table.ships).length > 0;
  const fit = text.trim() && loaded ? fitMass(text, table) : null;

  return (
    <div className="roll-plan__fit">
      <textarea rows={5} value={text} autoFocus spellCheck={false}
        aria-label={t('rollPlan.fitHint')} placeholder={t('rollPlan.fitHint')}
        onChange={(e) => setText(e.target.value)} />
      <div className="roll-plan__muted">
        {!loaded
          ? t('rollPlan.fitLoading')
          : !fit
            ? null
            : fit.ok
              ? <>
                  {t('rollPlan.fitResult', { ship: fit.hull, cold: massShort(fit.coldKg), hot: massShort(fit.hotKg) })}
                  {!fit.prop && <> {t('rollPlan.fitNoProp')}</>}
                </>
              : fit.error === 'noHeader'
                ? t('rollPlan.fitNoHeader')
                : t('rollPlan.fitUnknownShip', { ship: fit.hull })}
      </div>
      <div className="roll-actions">
        <button type="button" className="sys-btn" disabled={!fit?.ok}
          onClick={() => { if (fit?.ok) onAdd(fit.hull, fit.coldKg, fit.hotKg); }}>
          {t('rollPlan.fitAdd')}
        </button>
        <button type="button" className="sys-btn" onClick={onClose}>{t('rollPlan.fitCancel')}</button>
      </div>
    </div>
  );
}
