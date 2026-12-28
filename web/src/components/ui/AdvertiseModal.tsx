import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { XIcon, CopyIcon, CheckIcon } from '../../icons';
import { useEscapeClose } from '../../hooks/useEscapeClose';
import type { AdsInfo } from '../../hooks/useAds';

interface Mine {
  enabled: boolean;
  corpId: number | null;
  maxTagline?: number;
  ad: { until: string | null; tagline: string; pending: string | null; suspended: boolean; balance: number } | null;
}

function isk(n: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(n);
}

/**
 * How to advertise a corp in the banner, and the pilot's own corp's advert:
 * how long it runs and its tagline.
 *
 * Plain about two things: the ISK must come from the CORP wallet (a pilot's own
 * donation buys maps instead), and it isn't instant, because EVE publishes the
 * corp wallet hourly.
 */
export function AdvertiseModal({ info, onClose }: { info: AdsInfo; onClose: () => void }) {
  useEscapeClose(onClose);
  const { t, i18n } = useTranslation();
  const [mine, setMine] = useState<Mine | null>(null);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [now] = useState(() => Date.now());

  useEffect(() => {
    let alive = true;
    api<Mine>('/api/ads/mine')
      .then((d) => { if (alive) { setMine(d); setDraft(d.ad?.pending ?? d.ad?.tagline ?? ''); } })
      .catch(() => { /* the instructions still show */ });
    return () => { alive = false; };
  }, []);

  const corpName = info.corpName ?? (info.corpId ? String(info.corpId) : '');
  const amount = isk(info.priceIsk ?? 0, i18n.language);
  const days = info.days ?? 30;
  const ad = mine?.ad ?? null;
  const until = ad?.until ? new Date(ad.until) : null;
  const running = !!until && until.getTime() > now;

  async function copyCorp() {
    try {
      await navigator.clipboard.writeText(corpName);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* the name is on screen to type */ }
  }

  async function save() {
    setSaving(true); setSaved(false); setFailed(false);
    try {
      const r = await api<{ pending: string | null }>('/api/ads/mine/tagline', {
        method: 'PUT', body: JSON.stringify({ tagline: draft }),
      });
      setMine((m) => (m && m.ad ? { ...m, ad: { ...m.ad, pending: r.pending } } : m));
      setSaved(true);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return createPortal(
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true">
        <div className="modal__header">
          <h2 className="modal__title">{t('ads.modal.title')}</h2>
          <button className="icon-btn" onClick={onClose} aria-label={t('actions.close')}>
            <XIcon size={16} weight="bold" />
          </button>
        </div>

        <div className="modal__body">
          <p>{t('ads.modal.intro', { amount, days })}</p>

          <ol className="get-more-maps__steps">
            <li>{t('ads.modal.step1', { amount, corp: corpName })}</li>
            <li>{t('ads.modal.step2')}</li>
            <li>{t('ads.modal.step3')}</li>
          </ol>

          <div className="field">
            <span>{t('ads.modal.recipient')}</span>
            <div className="get-more-maps__corp">
              <code>{corpName}</code>
              <button type="button" className="icon-btn" onClick={copyCorp} aria-label={t('ads.modal.copyCorp')}>
                {copied ? <CheckIcon size={14} weight="bold" /> : <CopyIcon size={14} weight="bold" />}
              </button>
            </div>
          </div>

          <div className="map-sidebar__hint">{t('ads.modal.corpWallet')}</div>
          <div className="map-sidebar__hint">{t('ads.modal.timing')}</div>
          <div className="map-sidebar__hint">{t('ads.modal.renew', { days })}</div>
          <div className="map-sidebar__hint">{t('ads.modal.rules')}</div>

          <h3 className="advertise__heading">{t('ads.modal.yourCorp')}</h3>
          {!mine ? null : !mine.corpId || !ad ? (
            <div className="map-sidebar__hint">{t('ads.modal.noAdvert')}</div>
          ) : (
            <>
              <div className="map-sidebar__hint">
                {ad.suspended
                  ? t('ads.modal.suspended')
                  : running
                    ? t('ads.modal.runsUntil', { date: until!.toLocaleDateString(i18n.language) })
                    : until
                      ? t('ads.modal.ended', { date: until.toLocaleDateString(i18n.language) })
                      : t('ads.modal.notYet')}
                {ad.balance > 0 && <> {t('ads.modal.balance', { amount: isk(ad.balance, i18n.language) })}</>}
              </div>

              <label className="field">
                <span>{t('ads.modal.tagline')}</span>
                <input
                  type="text"
                  value={draft}
                  maxLength={mine.maxTagline ?? 80}
                  placeholder={t('ads.modal.taglinePlaceholder')}
                  onChange={(e) => { setDraft(e.target.value); setSaved(false); }}
                />
              </label>
              <div className="map-sidebar__hint">
                {ad.tagline ? t('ads.modal.taglineLive', { tagline: ad.tagline }) : t('ads.modal.taglineNone')}
                {' '}
                {ad.pending ? t('ads.modal.taglinePending', { tagline: ad.pending }) : t('ads.modal.taglineReview')}
              </div>
              {saved && <div className="map-sidebar__hint" role="status">{t('ads.modal.taglineSaved')}</div>}
              {failed && <div className="map-sidebar__hint map-sidebar__hint--error" role="alert">{t('ads.modal.taglineFailed')}</div>}
              <div className="modal__actions">
                <button type="button" className="btn btn--ghost" disabled={saving} onClick={() => void save()}>
                  {t('ads.modal.taglineSave')}
                </button>
              </div>
            </>
          )}

          <div className="modal__actions">
            <button type="button" className="btn btn--primary" onClick={onClose}>{t('actions.close')}</button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
