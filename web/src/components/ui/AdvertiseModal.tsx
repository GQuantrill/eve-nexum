import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../../api/client';
import { XIcon, CopyIcon, CheckIcon } from '../../icons';
import { useEscapeClose } from '../../hooks/useEscapeClose';
import type { AdsInfo } from '../../hooks/useAds';
import { AdFreeBox, type AdFreeInfo } from './AdFreeBox';
import { buildCycle } from '../../utils/adCycle';

interface MineAd {
  until: string | null; tagline: string; website: string;
  pending: string | null; pendingWebsite: string | null;
  suspended: boolean; balance: number; totalIsk: number;
  live?: boolean; queued?: boolean; startsAt?: string | null;
}
interface Mine {
  enabled: boolean;
  corpId: number | null;
  corpName?: string | null;
  corpTicker?: string | null;
  maxTagline?: number;
  maxWebsite?: number;
  ad: MineAd | null;
}

function isk(n: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(n);
}

/**
 * Advertise a corp in the banner. The pilot applies first, for the corp EVE
 * says they're in now (filled in, never typed): a tagline and the corp's
 * website, which a click on the advert opens. Then the corp pays from its corp
 * wallet. The advert runs once the payment arrives and an admin has approved
 * the application.
 *
 * Plain about two things: the ISK must come from the CORP wallet (a pilot's own
 * donation buys maps instead), and it isn't instant, because EVE publishes the
 * corp wallet hourly.
 */
export function AdvertiseModal({ info, onClose }: { info: AdsInfo; onClose: () => void }) {
  useEscapeClose(onClose);
  const { t, i18n } = useTranslation();
  const [mine, setMine] = useState<Mine | null>(null);
  const [tagline, setTagline] = useState('');
  const [website, setWebsite] = useState('');
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [now] = useState(() => Date.now());
  const [adFree, setAdFree] = useState<AdFreeInfo | null>(info.adFree ?? null);

  const load = () => api<Mine>('/api/ads/mine').then((d) => {
    setMine(d);
    setTagline(d.ad?.pending ?? d.ad?.tagline ?? '');
    setWebsite(d.ad?.pending != null ? d.ad.pendingWebsite ?? '' : d.ad?.website ?? '');
  });

  useEffect(() => {
    let alive = true;
    api<Mine>('/api/ads/mine')
      .then((d) => {
        if (!alive) return;
        setMine(d);
        setTagline(d.ad?.pending ?? d.ad?.tagline ?? '');
        setWebsite(d.ad?.pending != null ? d.ad.pendingWebsite ?? '' : d.ad?.website ?? '');
      })
      .catch(() => { /* the instructions still show */ });
    return () => { alive = false; };
  }, []);

  const recipient = info.corpName ?? (info.corpId ? String(info.corpId) : '');
  const amount = isk(info.priceIsk ?? 0, i18n.language);
  const days = info.days ?? 30;
  const ad = mine?.ad ?? null;
  const until = ad?.until ? new Date(ad.until) : null;
  const running = ad?.live ?? (!!until && until.getTime() > now);
  const myCorp = mine?.corpName ?? (mine?.corpId ? String(mine.corpId) : '');

  // How often a corp shows: one minute per turn round the rotation, which
  // has a "how to advertise" turn after every two adverts.
  const spots = info.spots;
  const inRotation = spots ? (ad?.live ? spots.live : Math.min(spots.live + 1, spots.max)) : 0;
  const everyMinutes = Math.round(
    buildCycle(Array.from({ length: inRotation }, (_, i) => ({ corpId: i, name: '', ticker: '', tagline: '' }))).length
      * (info.slotSeconds ?? 60) / 60,
  );

  async function copyCorp() {
    try {
      await navigator.clipboard.writeText(recipient);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* the name is on screen to type */ }
  }

  async function apply() {
    setSaving(true); setNote(null);
    try {
      await api('/api/ads/mine', { method: 'PUT', body: JSON.stringify({ tagline, website }) });
      await load().catch(() => {});
      setNote({ ok: true, text: t('ads.modal.applied') });
    } catch (err) {
      const code = err instanceof ApiError ? (err.body as { error?: string } | undefined)?.error : undefined;
      setNote({
        ok: false,
        text: code === 'badWebsite' ? t('ads.modal.badWebsite')
          : code === 'empty' ? t('ads.modal.empty')
          : t('ads.modal.applyFailed'),
      });
    } finally {
      setSaving(false);
    }
  }

  async function withdraw() {
    setSaving(true); setNote(null);
    try {
      await api('/api/ads/mine/pending', { method: 'DELETE' });
      await load().catch(() => {});
    } catch {
      setNote({ ok: false, text: t('ads.modal.applyFailed') });
    } finally {
      setSaving(false);
    }
  }

  const status = !ad
    ? t('ads.modal.noAdvert')
    : ad.suspended
      ? t('ads.modal.suspended')
      : ad.queued && ad.startsAt
        ? t('ads.modal.queuedMine', { date: new Date(ad.startsAt).toLocaleDateString(i18n.language) })
      : running
        ? t('ads.modal.runsUntil', { date: until!.toLocaleDateString(i18n.language) })
        : until
          ? t('ads.modal.ended', { date: until.toLocaleDateString(i18n.language) })
          : ad.totalIsk > 0 ? t('ads.modal.notYet') : t('ads.modal.notPaid');

  return createPortal(
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal--long" role="dialog" aria-modal="true">
        <div className="modal__header">
          <h2 className="modal__title">{t('ads.modal.title')}</h2>
          <button className="icon-btn" onClick={onClose} aria-label={t('actions.close')}>
            <XIcon size={16} weight="bold" />
          </button>
        </div>

        <div className="modal__body">
          <p>{t('ads.modal.intro', { amount, days })}</p>

          {spots && (
            <div className="map-sidebar__hint">
              {t('ads.modal.spots', { live: spots.live, max: spots.max })}
              {spots.waiting > 0 && <> {t('ads.modal.waiting', { count: spots.waiting })}</>}
              {' '}
              {spots.newcomerStartsAt && !ad?.live
                ? t('ads.modal.full', { date: new Date(spots.newcomerStartsAt).toLocaleDateString(i18n.language), days })
                : t('ads.modal.often', { minutes: everyMinutes })}
            </div>
          )}

          <ol className="get-more-maps__steps">
            <li>{t('ads.modal.step1')}</li>
            <li>{t('ads.modal.step2', { amount, corp: recipient })}</li>
            <li>{t('ads.modal.step3')}</li>
          </ol>

          <h3 className="advertise__heading">{t('ads.modal.yourCorp')}</h3>
          {!mine ? null : !mine.corpId ? (
            <div className="map-sidebar__hint">{t('ads.modal.noCorp')}</div>
          ) : (
            <>
              <div className="advertise__corp">
                <img
                  className="ad-banner__logo"
                  src={`https://images.evetech.net/corporations/${mine.corpId}/logo?size=64`}
                  alt=""
                  width={40}
                  height={40}
                />
                <span>
                  <strong>{myCorp}</strong>
                  {mine.corpTicker && <span className="ad-banner__ticker"> [{mine.corpTicker}]</span>}
                  <div className="map-sidebar__hint">
                    {status}
                    {ad && ad.balance > 0 && <> {t('ads.modal.balance', { amount: isk(ad.balance, i18n.language) })}</>}
                  </div>
                </span>
              </div>

              <label className="field">
                <span className="advertise__label">
                  {t('ads.modal.tagline')}
                  <span className="advertise__count">{tagline.length} / {mine.maxTagline ?? 80}</span>
                </span>
                <input
                  type="text"
                  value={tagline}
                  maxLength={mine.maxTagline ?? 80}
                  placeholder={t('ads.modal.taglinePlaceholder')}
                  onChange={(e) => { setTagline(e.target.value); setNote(null); }}
                />
              </label>
              <label className="field">
                <span>{t('ads.modal.website')}</span>
                <input
                  type="url"
                  inputMode="url"
                  value={website}
                  maxLength={mine.maxWebsite ?? 200}
                  placeholder={t('ads.modal.websitePlaceholder')}
                  onChange={(e) => { setWebsite(e.target.value); setNote(null); }}
                />
              </label>
              <div className="map-sidebar__hint">{t('ads.modal.websiteHint')}</div>

              {ad && (ad.tagline || ad.website) && (
                <div className="map-sidebar__hint">
                  {t('ads.modal.live', { tagline: ad.tagline || '-', website: ad.website || '-' })}
                </div>
              )}
              <div className="map-sidebar__hint">
                {ad?.pending != null
                  ? t('ads.modal.pending', { tagline: ad.pending || '-', website: ad.pendingWebsite || '-' })
                  : t('ads.modal.review')}
              </div>
              {note && (
                <div className={`map-sidebar__hint${note.ok ? '' : ' map-sidebar__hint--error'}`} role={note.ok ? 'status' : 'alert'}>
                  {note.text}
                </div>
              )}
              <div className="modal__actions">
                {ad?.pending != null && (
                  <button type="button" className="btn btn--ghost" disabled={saving} onClick={() => void withdraw()}>
                    {t('ads.modal.withdraw')}
                  </button>
                )}
                <button type="button" className="btn btn--ghost" disabled={saving || (!tagline.trim() && !website.trim())}
                  onClick={() => void apply()}>
                  {t('ads.modal.apply')}
                </button>
              </div>
            </>
          )}

          <div className="field">
            <span>{t('ads.modal.recipient')}</span>
            <div className="get-more-maps__corp">
              <code>{recipient}</code>
              <button type="button" className="icon-btn" onClick={copyCorp} aria-label={t('ads.modal.copyCorp')}>
                {copied ? <CheckIcon size={14} weight="bold" /> : <CopyIcon size={14} weight="bold" />}
              </button>
            </div>
          </div>

          <div className="map-sidebar__hint">{t('ads.modal.corpWallet')}</div>
          <div className="map-sidebar__hint">{t('ads.modal.timing')}</div>
          <div className="map-sidebar__hint">{t('ads.modal.renew', { days })}</div>
          <div className="map-sidebar__hint">{t('ads.modal.rules')}</div>

          {adFree && <AdFreeBox info={adFree} recipient={recipient} onChange={setAdFree} />}

          <div className="modal__actions">
            <button type="button" className="btn btn--primary" onClick={onClose}>{t('actions.close')}</button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
