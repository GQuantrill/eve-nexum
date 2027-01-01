// Settings > System panel, Signatures & bookmarks, Confirmations, Shortcuts.
import { useTranslation } from 'react-i18next';
import { useMapStore } from '../../store/mapStore';
import { useUserSetting } from '../../hooks/useUserSetting';
import {
  DEFAULT_BOOKMARK_FORMAT, BOOKMARK_TOKENS, DEFAULT_SITE_BOOKMARK_FORMAT, SITE_BOOKMARK_TOKENS, K162_BOOKMARK_FORMAT_KEY,
} from '../../utils/signatureBookmark';
import { COPY_BOOKMARK_ON_JUMP } from '../../hooks/whJumpConfirm';
import { CONFIRM_KEY_DELETE_KEY, CONFIRM_SIG_MISMATCH_KEY, SKIP_CONFIRM_KEY } from '../../utils/confirmPref';
import { OnOffRow, SettingToggle } from '../parts';

// Where the docked panel sits: beneath the map (default) or beside it. The
// workspace sidebar has its own left/right control and is unaffected.
export function PanelLayoutSetting() {
  const { t } = useTranslation();
  const panelSideBySide = useMapStore((s) => s.panelSideBySide);
  const setPanelSideBySide = useMapStore((s) => s.setPanelSideBySide);
  return (
    <OnOffRow label={t('mapSidebar.panelLayout')} on={panelSideBySide} onChange={setPanelSideBySide}
      tooltip={t('mapSidebar.panelLayoutTooltip')} onLabel={t('mapSidebar.panelBeside')} offLabel={t('mapSidebar.panelBelow')} />
  );
}

// Split the pane stack into parallel columns, so notes or killboard can sit
// BESIDE signatures rather than below them. Only offered in the
// below-the-map layout: the beside layout is a narrow strip and splitting it
// would leave both halves unreadable.
export function PanelColumnsSetting() {
  const { t } = useTranslation();
  const panelSideBySide = useMapStore((s) => s.panelSideBySide);
  // Read here and in SystemPanel from the same key.
  const [panelColumns, setPanelColumns] = useUserSetting<number>('nexum.systemPanel.columns', 1);
  if (panelSideBySide) return null;
  return (
    <div className="map-sidebar__row">
      <label className="map-sidebar__label">{t('mapSidebar.panelColumns')}</label>
      <div className="map-sidebar__btn-group map-sidebar__btn-group--inline" data-tooltip={t('mapSidebar.panelColumnsTooltip')}>
        {[1, 2, 3].map((n) => (
          <button
            key={n}
            className={`toolbar__toggle${panelColumns === n ? ' toolbar__toggle--on' : ''}`}
            onClick={() => setPanelColumns(n)}
            aria-pressed={panelColumns === n}
          >
            {n}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Read here and in SystemPanel from the same key. */
export const MERGE_ANOMALIES_KEY = 'nexum.systemPanel.mergeAnomalies';

// Anomalies listed under the signatures in one pane, instead of a pane each.
export function MergeAnomaliesSetting() {
  const { t } = useTranslation();
  return (
    <>
      <SettingToggle settingKey={MERGE_ANOMALIES_KEY} label={t('mapSidebar.mergeAnomalies')} defaultOn={false} />
      <p className="map-sidebar__help">{t('mapSidebar.mergeAnomaliesHelp')}</p>
    </>
  );
}

function FormatField({ id, label, value, set, placeholder }: {
  id: string; label: string; value: string; set: (v: string) => void; placeholder: string;
}) {
  return (
    <div className="map-sidebar__field">
      <label className="map-sidebar__label" htmlFor={id}>{label}</label>
      <input id={id} className="map-sidebar__select map-sidebar__select--full" type="text" spellCheck={false} value={value} onChange={(e) => set(e.target.value)} placeholder={placeholder} />
    </div>
  );
}

/** Your wormhole bookmark name format, with its tokens. */
export function WormholeBookmarkSetting() {
  const { t } = useTranslation();
  const [fmt, setFmt] = useUserSetting<string>('nexum.sig.bookmarkFormat', DEFAULT_BOOKMARK_FORMAT);
  return (
    <>
      <FormatField id="sig-bookmark-fmt" label={t('mapSidebar.sigBookmark')} value={fmt} set={setFmt} placeholder={DEFAULT_BOOKMARK_FORMAT} />
      <p className="map-sidebar__help">{t('mapSidebar.bookmarkHelp')}</p>
      <ul className="map-sidebar__tokens">
        {BOOKMARK_TOKENS.map((b) => (
          <li key={b.token}><code>{b.token}</code> - {b.desc}</li>
        ))}
      </ul>
    </>
  );
}

export function K162BookmarkSetting() {
  const { t } = useTranslation();
  const [fmt, setFmt] = useUserSetting<string>(K162_BOOKMARK_FORMAT_KEY, '');
  return (
    <>
      <FormatField id="k162-bookmark-fmt" label={t('mapSidebar.k162Bookmark')} value={fmt} set={setFmt} placeholder={t('mapSidebar.k162BookmarkPlaceholder')} />
      <p className="map-sidebar__help">{t('mapSidebar.k162BookmarkHelp')}</p>
    </>
  );
}

export function CopyBookmarkOnJumpSetting() {
  const { t } = useTranslation();
  return (
    <>
      <SettingToggle settingKey={COPY_BOOKMARK_ON_JUMP} label={t('mapSidebar.copyBookmarkOnJump')} />
      <p className="map-sidebar__help">{t('mapSidebar.copyBookmarkOnJumpHelp')}</p>
    </>
  );
}

/** Your relic / data / gas bookmark name format, with its tokens. */
export function SiteBookmarkSetting() {
  const { t } = useTranslation();
  const [fmt, setFmt] = useUserSetting<string>('nexum.sig.siteBookmarkFormat', DEFAULT_SITE_BOOKMARK_FORMAT);
  return (
    <>
      <FormatField id="site-bookmark-fmt" label={t('mapSidebar.siteBookmark')} value={fmt} set={setFmt} placeholder={DEFAULT_SITE_BOOKMARK_FORMAT} />
      <p className="map-sidebar__help">{t('mapSidebar.siteBookmarkHelp')}</p>
      <ul className="map-sidebar__tokens">
        {SITE_BOOKMARK_TOKENS.map((b) => (
          <li key={b.token}><code>{b.token}</code> - {b.desc}</li>
        ))}
      </ul>
    </>
  );
}

/** Every "Don't show this again" in one place, to turn back on. */
export function ConfirmationsSetting() {
  const { t } = useTranslation();
  return (
    <>
      <p className="map-sidebar__help">{t('mapSidebar.confirmationsHelp')}</p>
      <SettingToggle settingKey={SKIP_CONFIRM_KEY} label={t('mapSidebar.confirmDeletes')} invert />
      <SettingToggle settingKey={CONFIRM_KEY_DELETE_KEY} label={t('mapSidebar.confirmKeyDelete')} />
      <SettingToggle settingKey={CONFIRM_SIG_MISMATCH_KEY} label={t('mapSidebar.confirmSigMismatch')} />
    </>
  );
}

const SHORTCUTS: [string, string][] = [
  ['⌘/Ctrl + K', 'searchSystems'],
  ['H', 'centreHome'],
  ['Del', 'removeSelected'],
  ['⌘/Ctrl + Z', 'undo'],
  ['Shift or ⌘/Ctrl + click', 'multiSelect'],
  ['Shift + drag', 'rubberBand'],
  ['Shift + drag', 'moveLinks'],
  ['Shift + click', 'moveOneLink'],
  ['Shift + double-click', 'lockSide'],
  ['Shift + double-click', 'lockEnd'],
  ['Right-click', 'lockLink'],
  ['Shift + ⌘/Ctrl + V', 'overwriteSigs'],
];

export function ShortcutsList() {
  const { t } = useTranslation();
  return (
    <>
      {SHORTCUTS.map(([keys, id]) => (
        <div key={id} className="map-sidebar__shortcut"><kbd>{keys}</kbd><span>{t(`mapSidebar.shortcut.${id}` as 'mapSidebar.shortcut.undo')}</span></div>
      ))}
      <p className="map-sidebar__shortcut-note">{t('mapSidebar.shortcut.vivaldiNote')}</p>
    </>
  );
}
