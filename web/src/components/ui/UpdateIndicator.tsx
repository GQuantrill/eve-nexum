import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { WarningIcon } from '../../icons';
import { useUpdateCheck } from '../../hooks/useUpdateCheck';
import { useUserSetting } from '../../hooks/useUserSetting';
import { useClickOutside } from '../../hooks/useClickOutside';
import { useDebugFlag } from '../../utils/debugFlags';
import { openOutside } from '../../desktop/links';

// Upstream releases page — fallback target when the badge is forced on for
// testing (nexumDebug.updateBadge) before any real release info has loaded.
const RELEASES_URL = 'https://github.com/GQuantrill/eve-nexum/releases';

/** The version an admin hid the alert for; a newer one shows it again. */
export const UPDATE_HIDDEN_KEY = 'nexum.updateHidden';

// Blinking red badge (admins + alliance admins only) shown when a newer upstream
// release exists. Click opens a small menu: see the release, or hide the badge
// until the next version (per pilot, synced). Self-gates via useUpdateCheck, so
// it renders nothing for non-admins / when current.
export function UpdateIndicator() {
  const { t } = useTranslation();
  const { updateAvailable, latest, releaseUrl } = useUpdateCheck();
  const forced = useDebugFlag('forceUpdateBadge'); // nexumDebug.updateBadge() for testing
  const [hidden, setHidden] = useUserSetting<string>(UPDATE_HIDDEN_KEY, '');
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useClickOutside(open, ref, () => setOpen(false));

  if (!forced && (!updateAvailable || !releaseUrl)) return null;
  if (!forced && latest && hidden === latest) return null;

  const label = latest
    ? t('toolbar.updateAvailableVersion', { version: latest })
    : t('toolbar.updateAvailable');

  return (
    <span className="toolbar__update-wrap" ref={ref}>
      <button
        type="button"
        className="toolbar__update"
        onClick={() => setOpen((v) => !v)}
        data-tooltip={open ? undefined : label}
        aria-label={label}
        aria-expanded={open}
      >
        <WarningIcon size={18} weight="fill" />
      </button>
      {open && (
        <div className="map-dropdown toolbar__update-menu" role="menu">
          <button type="button" role="menuitem" className="map-dropdown__item"
            onClick={() => { setOpen(false); openOutside(releaseUrl ?? RELEASES_URL); }}>
            {t('toolbar.updateSeeRelease', { version: latest ?? '' })}
          </button>
          {latest && (
            <button type="button" role="menuitem" className="map-dropdown__item"
              onClick={() => { setOpen(false); setHidden(latest); }}>
              {t('toolbar.updateHide')}
            </button>
          )}
        </div>
      )}
    </span>
  );
}
