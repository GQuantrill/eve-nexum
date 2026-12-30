// Building blocks for the setting pieces (settings/pieces/*): the rows every
// setting is made of, so both layouts (classic and new) draw them the same.
import { useTranslation } from 'react-i18next';
import { useUserSetting } from '../hooks/useUserSetting';
import { notifyDefault } from '../utils/notificationPrefs';
import { SEASONAL_KEY, useSeasonalOn } from '../utils/seasonal';

// Single labelled checkbox row backed by useUserSetting so the on/off
// state syncs cross-device via users.ui_settings. Anywhere a section needs a
// row of plain on/off flags, this is the building block.
export function SettingToggle({
  settingKey,
  label,
  defaultOn = true,
  invert = false,
  hint,
}: {
  settingKey: string;
  label: string;
  /** Shown on hover. */
  hint?: string;
  defaultOn?: boolean;
  /** The setting stores the opposite of the box (a "skip" flag shown as
   *  "ask"). defaultOn is then the box's default, not the setting's. */
  invert?: boolean;
}) {
  const [stored, setStored] = useUserSetting<boolean>(settingKey, invert ? !defaultOn : defaultOn);
  // Older values of a skip flag were the string "true".
  const value = (stored as unknown) === 'true' ? true : (stored as unknown) === 'false' ? false : !!stored;
  const enabled = invert ? !value : value;
  return (
    <label className="map-sidebar__row map-sidebar__toggle-row" title={hint}>
      <span className="map-sidebar__label">{label}</span>
      <input
        type="checkbox"
        className="map-sidebar__toggle-input"
        checked={enabled}
        onChange={(e) => setStored(invert ? !e.target.checked : e.target.checked)}
      />
    </label>
  );
}

// A row with an On / Off button (the older style of switch, kept so classic
// looks exactly as it did).
export function OnOffRow({ label, on, onChange, tooltip, onLabel, offLabel }: {
  label: string;
  on: boolean;
  onChange: (next: boolean) => void;
  tooltip?: string;
  /** Words on the button instead of On / Off. */
  onLabel?: string;
  offLabel?: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="map-sidebar__row">
      <label className="map-sidebar__label">{label}</label>
      <button
        className={`toolbar__toggle${on ? ' toolbar__toggle--on' : ''}`}
        onClick={() => onChange(!on)}
        aria-pressed={on}
        data-tooltip={tooltip}
      >
        {on ? (onLabel ?? t('actions.on')) : (offLabel ?? t('actions.off'))}
      </button>
    </div>
  );
}

// The seasonal theme's switch. Not a SettingToggle: where it starts depends on
// the pilot's colour theme (utils/seasonal.ts), so it follows that until set.
export function SeasonalToggle({ label }: { label: string }) {
  const on = useSeasonalOn();
  const [, setOn] = useUserSetting<boolean | null>(SEASONAL_KEY, null);
  return (
    <label className="map-sidebar__row map-sidebar__toggle-row">
      <span className="map-sidebar__label">{label}</span>
      <input
        type="checkbox"
        className="map-sidebar__toggle-input"
        checked={on}
        onChange={(e) => setOn(e.target.checked)}
      />
    </label>
  );
}

// One event row in the Notifications grid: an event label with independent
// desktop + sound checkboxes, each backed by its own ui_settings key.
export function NotifRow({ label, desktopKey, soundKey }: {
  label: string;
  desktopKey: string;
  soundKey: string;
}) {
  // Defaults come from NOTIFY_DEFAULTS, the same table the alerts read at fire
  // time. They used to be per-row props, which let a box render ticked for an
  // alert that was actually off.
  const [desktop, setDesktop] = useUserSetting<boolean>(desktopKey, notifyDefault(desktopKey));
  const [sound, setSound]     = useUserSetting<boolean>(soundKey, notifyDefault(soundKey));
  return (
    <div className="notif-grid__row">
      <span className="notif-grid__label">{label}</span>
      <input
        type="checkbox"
        className="map-sidebar__toggle-input"
        checked={desktop}
        onChange={(e) => setDesktop(e.target.checked)}
        aria-label={`${label} — desktop`}
      />
      <input
        type="checkbox"
        className="map-sidebar__toggle-input"
        checked={sound}
        onChange={(e) => setSound(e.target.checked)}
        aria-label={`${label} — sound`}
      />
    </div>
  );
}
