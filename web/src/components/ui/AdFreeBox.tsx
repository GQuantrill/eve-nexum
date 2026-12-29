import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';

export interface AdFreeInfo {
  /** The account's donations go to hiding adverts (not maps). */
  on: boolean;
  /** Adverts hidden until then (null: never bought). */
  until: string | null;
  balance: number;
  priceIsk: number;
  days: number;
}

function isk(n: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(n);
}

/**
 * Hiding the adverts for the whole account. A pilot turns on "My donations
 * hide adverts" BEFORE donating: from then on their account's ISK donations
 * buy time without adverts instead of maps, until they turn it off. Donations
 * already received keep what they were for. Shown in the advert window and in
 * Get more maps, so whoever donates can see where their ISK goes.
 */
export function AdFreeBox({ info, recipient, onChange }: {
  info: AdFreeInfo; recipient: string; onChange: (next: AdFreeInfo) => void;
}) {
  const { t, i18n } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [now] = useState(() => Date.now());
  const until = info.until ? new Date(info.until) : null;
  const running = !!until && until.getTime() > now;
  const amount = isk(info.priceIsk, i18n.language);

  async function toggle(on: boolean) {
    setBusy(true); setFailed(false);
    try {
      const r = await api<{ adFree: AdFreeInfo }>('/api/ads/adfree', { method: 'PUT', body: JSON.stringify({ on }) });
      onChange({ ...info, ...r.adFree });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ad-free">
      <h3 className="advertise__heading">{t('ads.free.title')}</h3>
      <div className="map-sidebar__hint">{t('ads.free.intro', { amount, days: info.days })}</div>
      {running && (
        <div className="map-sidebar__hint">{t('ads.free.until', { date: until!.toLocaleDateString(i18n.language) })}</div>
      )}
      {info.balance > 0 && (
        <div className="map-sidebar__hint">{t('ads.free.balance', { amount: isk(info.balance, i18n.language) })}</div>
      )}
      <label className="ad-free__switch">
        <input type="checkbox" checked={info.on} disabled={busy} onChange={(e) => void toggle(e.target.checked)} />
        <span>{t('ads.free.switch')}</span>
      </label>
      <div className="map-sidebar__hint">
        {info.on ? t('ads.free.onHint', { amount, corp: recipient }) : t('ads.free.offHint')}
      </div>
      {failed && <div className="map-sidebar__hint map-sidebar__hint--error" role="alert">{t('ads.free.failed')}</div>}
    </div>
  );
}
