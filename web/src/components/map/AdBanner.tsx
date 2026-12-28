import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MegaphoneIcon } from '../../icons';
import { buildCycle, iskShort, msToNextSlot, slotIndexAt } from '../../utils/adCycle';
import type { AdsInfo } from '../../hooks/useAds';
import { AdvertiseModal } from '../ui/AdvertiseModal';

/**
 * The banner, bottom right of the map. It cannot be closed. It shows one corp's
 * advert a minute, with "how to advertise here" at least every third slot (see
 * utils/adCycle). Which slot shows is read off the clock, so all pilots see
 * the same corp at the same time.
 */
export function AdBanner({ info, right }: { info: AdsInfo; right: number }) {
  const { t } = useTranslation();
  const slotSeconds = info.slotSeconds ?? 60;
  const [now, setNow] = useState(() => Date.now());
  const [showModal, setShowModal] = useState(false);

  // Wake at each slot boundary, not on a fixed interval that would drift.
  useEffect(() => {
    const id = setTimeout(() => setNow(Date.now()), msToNextSlot(now, slotSeconds) + 50);
    return () => clearTimeout(id);
  }, [now, slotSeconds]);

  const cycle = buildCycle(info.ads ?? []);
  const slot = cycle[slotIndexAt(now, slotSeconds, cycle.length)];
  const price = iskShort(info.priceIsk ?? 0);

  return (
    <>
      <aside className="ad-banner" style={{ right }} aria-label={t('ads.label')}>
        {slot.kind === 'ad' ? (
          <a
            key={slot.ad.corpId}
            className="ad-banner__body"
            href={`https://evewho.com/corporation/${slot.ad.corpId}`}
            target="_blank"
            rel="noopener noreferrer sponsored"
            data-tooltip={t('ads.openCorp', { corp: slot.ad.name })}
          >
            <img
              className="ad-banner__logo"
              src={`https://images.evetech.net/corporations/${slot.ad.corpId}/logo?size=64`}
              alt=""
              width={40}
              height={40}
            />
            <span className="ad-banner__text">
              <span className="ad-banner__name">
                {slot.ad.name}
                {slot.ad.ticker && <span className="ad-banner__ticker"> [{slot.ad.ticker}]</span>}
              </span>
              {slot.ad.tagline && <span className="ad-banner__tagline">{slot.ad.tagline}</span>}
            </span>
          </a>
        ) : (
          <button key="howto" type="button" className="ad-banner__body" onClick={() => setShowModal(true)}>
            <span className="ad-banner__logo ad-banner__logo--icon"><MegaphoneIcon size={22} weight="bold" /></span>
            <span className="ad-banner__text">
              <span className="ad-banner__name">{t('ads.howtoTitle')}</span>
              <span className="ad-banner__tagline">{t('ads.howtoLine', { amount: price, days: info.days ?? 30 })}</span>
            </span>
          </button>
        )}
        <button
          type="button"
          className="ad-banner__tag"
          onClick={() => setShowModal(true)}
          data-tooltip={t('ads.tagTooltip')}
        >
          {t('ads.tag')}
        </button>
      </aside>
      {showModal && <AdvertiseModal info={info} onClose={() => setShowModal(false)} />}
    </>
  );
}
