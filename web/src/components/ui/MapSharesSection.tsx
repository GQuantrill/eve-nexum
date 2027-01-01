import { useEffect, useRef, useState } from 'react';
import { charPortrait, corpLogo, allianceLogo } from '../../utils/eveImages';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../../api/client';
import { useMapStore } from '../../store/mapStore';
import { useAuth } from '../../context/AuthContext';
import { toast } from '../../utils/toastStore';
import { XIcon, PlusIcon } from '../../icons';

interface ShareRow {
  id:        string;
  kind:      'character' | 'corp' | 'alliance';
  targetId:  number;
  name:      string | null;
  canWrite:  boolean;
  createdAt: string;
}

type PickerKind = 'character' | 'corp' | 'alliance';
const SEARCH_ENDPOINT: Record<PickerKind, string> = {
  character: '/api/search/characters',
  corp:      '/api/search/corporations',
  alliance:  '/api/search/alliances',
};

interface ResolvedMatch {
  id:   number;
  name: string;
}

// A target queued for sharing. `error` is set (after a failed submit) so it
// stays visible with the reason instead of silently vanishing.
interface StagedTarget {
  kind:  PickerKind;
  id:    number;
  name:  string;
  error?: string;
}

const DEBOUNCE_MS = 350;

const logoFor = (kind: PickerKind, id: number) =>
  kind === 'character' ? charPortrait(id, 32) : kind === 'corp' ? corpLogo(id, 32) : allianceLogo(id, 32);

export function MapSharesSection() {
  const { t } = useTranslation();
  const mapId  = useMapStore((s) => s.activeMapId);
  const [shares, setShares] = useState<ShareRow[]>([]);
  // How many accounts have taken this map off their own list. Only an org
  // grant can be left this way, so this is the only signal the owner gets
  // that a corp share isn't actually wanted.
  const [optedOut, setOptedOut] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError]     = useState<string | null>(null);

  // Picker state
  const { user } = useAuth();
  // Every install can share with an alliance (on a restricted one it's gated
  // on the deployment's standing toward it, like a corp).
  const KINDS: PickerKind[] = ['character', 'corp', 'alliance'];
  const [kind, setKind]   = useState<PickerKind>('character');
  const [query, setQuery] = useState('');
  const [match, setMatch] = useState<ResolvedMatch | null>(null);
  const [searching, setSearching] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // Targets queued to share with in one go ("share to many").
  const [staged, setStaged] = useState<StagedTarget[]>([]);
  // Access level applied to every target in this batch: edit (can_write=true)
  // or view-only. Defaults to view-only — the safer default for sharing an org
  // map outward.
  const [canWrite, setCanWrite] = useState(false);
  // On a restricted deployment, sharing to a corp/alliance can also admit their
  // members to log in (they'd otherwise be shared-but-locked-out). Default on.
  const [grantLogin, setGrantLogin] = useState(true);
  const canGrantLogin = !!user?.corpMode || !!user?.allianceMode;

  // Re-load shares whenever the active map changes; clear any staging.
  useEffect(() => {
    // Deliberate: clears this pane's own state when the record it shows changes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setStaged([]);
    if (!mapId) { setShares([]); setOptedOut(0); return; }
    setLoading(true);
    setError(null);
    api<{ shares: ShareRow[]; optedOut?: number }>(`/api/maps/${mapId}/shares`)
      .then((r) => { setShares(r.shares); setOptedOut(r.optedOut ?? 0); })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, [mapId]);

  // Debounced ESI name lookup. Re-runs whenever the query or the kind toggle
  // changes. Clears the match while the user is still typing.
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    // Deliberate: clears this pane's own state when the record it shows changes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMatch(null);
    const q = query.trim();
    if (q.length < 3) { setSearching(false); return; }

    setSearching(true);
    searchTimer.current = setTimeout(() => {
      api<{ match: ResolvedMatch | null }>(`${SEARCH_ENDPOINT[kind]}?q=${encodeURIComponent(q)}`)
        .then((r) => setMatch(r.match))
        .catch(() => setMatch(null))
        .finally(() => setSearching(false));
    }, DEBOUNCE_MS);

    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    };
  }, [query, kind]);

  // Queue the current match for the batch. Skips a target already staged or
  // already shared, then clears the input for the next search.
  function stageMatch() {
    if (!match) return;
    const dupeStaged = staged.some((s) => s.kind === kind && s.id === match.id);
    const dupeShared = shares.some((s) => s.kind === kind && s.targetId === match.id);
    if (dupeStaged || dupeShared) {
      setError(t('mapShares.alreadyStaged', { name: match.name }));
    } else {
      setStaged((prev) => [...prev, { kind, id: match.id, name: match.name }]);
      setError(null);
    }
    setQuery('');
    setMatch(null);
  }

  function removeStaged(k: PickerKind, id: number) {
    setStaged((prev) => prev.filter((s) => !(s.kind === k && s.id === id)));
  }

  // Share the map with every staged target, one validated request each (reuses
  // the standing gate, self-share guard, dedup and per-map ceiling server-side).
  // Successful targets move into the shares list; failures stay staged, tagged
  // with the reason.
  async function shareAll() {
    if (!mapId || staged.length === 0) return;
    const alsoGrantLogin = canGrantLogin && grantLogin;
    setSubmitting(true);
    setError(null);

    const succeeded: ShareRow[] = [];
    const failed: StagedTarget[] = [];
    for (const tgt of staged) {
      try {
        const row = await api<ShareRow & { loginGranted?: boolean }>(`/api/maps/${mapId}/shares`, {
          method: 'POST',
          body:   JSON.stringify({ kind: tgt.kind, targetId: tgt.id, canWrite, alsoGrantLogin }),
        });
        succeeded.push(row);
      } catch (e) {
        const code      = e instanceof ApiError ? e.code : undefined;
        const serverMsg = e instanceof ApiError ? e.serverMessage : undefined;
        const reason =
          code === 'standing_not_positive'  ? t('mapShares.errStanding') :
          code === 'alliance_not_supported' ? t('mapShares.errAllianceUnsupported') :
          (serverMsg ?? (e instanceof Error ? e.message : t('mapShares.addFailed')));
        failed.push({ ...tgt, error: reason });
      }
    }

    setShares((prev) => [...prev, ...succeeded]);
    setStaged(failed);          // keep only the ones that failed, with their reason
    setSubmitting(false);

    if (succeeded.length > 0 && failed.length === 0) {
      toast.success(t('mapShares.batchShared', { count: succeeded.length }));
    } else if (succeeded.length > 0) {
      toast.info(t('mapShares.batchPartial', { shared: succeeded.length, skipped: failed.length }));
    } else {
      toast.error(t('mapShares.batchNone', { count: failed.length }));
    }
  }

  async function revokeShare(shareId: string) {
    if (!mapId) return;
    const target = shares.find((s) => s.id === shareId);
    setShares((prev) => prev.filter((s) => s.id !== shareId));
    try {
      await api(`/api/maps/${mapId}/shares/${shareId}`, { method: 'DELETE' });
      toast.info(target?.name ? t('mapShares.accessRevokedFor', { name: target.name }) : t('mapShares.accessRevoked'));
    } catch (e) {
      // Restore the row so the UI doesn't lie about state.
      if (target) setShares((prev) => [...prev, target].sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
      setError(e instanceof Error ? e.message : t('mapShares.revokeFailed'));
    }
  }

  return (
    <>
      <div className="map-sidebar__hint">
        {t('mapShares.hint')}
      </div>
      {/* A share only reaches pilots signed in to this same server: a friend on
          another (the desktop app's default, say) never sees the map. */}
      <div className="map-sidebar__hint">
        {t('mapShares.sameServer', { server: window.location.host })}
      </div>

      <div className="map-shares__picker">
        <div className="map-sidebar__btn-group">
          {KINDS.map((k) => (
            <button
              key={k}
              type="button"
              className={`map-sidebar__btn-group-item${kind === k ? ' map-sidebar__btn-group-item--active' : ''}`}
              onClick={() => { setKind(k); setMatch(null); }}
            >
              {t(`mapShares.${k}`)}
            </button>
          ))}
        </div>

        <div className="map-shares__search-row">
          <input
            className="map-shares__input"
            placeholder={kind === 'character' ? t('mapShares.placeholderChar')
              : kind === 'corp' ? t('mapShares.placeholderCorp')
              : t('mapShares.placeholderAlliance')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && match) stageMatch(); }}
            maxLength={50}
            spellCheck={false}
          />
          <button
            type="button"
            className="map-shares__add-btn"
            onClick={stageMatch}
            disabled={!match || submitting}
            title={t('mapShares.addToList')}
          >
            <PlusIcon size={13} weight="bold" />
          </button>
        </div>

        <div className="map-shares__match">
          {query.trim().length < 3
            ? <span className="map-shares__match--hint">{t('mapShares.typeAtLeast3')}</span>
            : searching
              ? <span className="map-shares__match--hint">{t('mapShares.searching')}</span>
              : match
                ? <span className="map-shares__match--ok">{t('mapShares.found', { name: match.name })}</span>
                : <span className="map-shares__match--miss">{t('mapShares.noMatch')}</span>}
        </div>

        {staged.length > 0 && (
          <div className="map-shares__staged">
            <div className="map-shares__staged-head">{t('mapShares.staged', { count: staged.length })}</div>
            {staged.map((s) => (
              <div
                key={`${s.kind}:${s.id}`}
                className={`map-shares__chip${s.error ? ' map-shares__chip--error' : ''}`}
                title={s.error ?? String(s.id)}
              >
                <img className="map-shares__chip-avatar" src={logoFor(s.kind, s.id)} alt="" loading="lazy" />
                <span className="map-shares__chip-name">{s.name}</span>
                <button
                  type="button"
                  className="map-shares__chip-remove"
                  onClick={() => removeStaged(s.kind, s.id)}
                  title={t('mapShares.removeStaged')}
                >
                  <XIcon size={11} weight="bold" />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="map-shares__access">
          <span className="map-shares__access-label">{t('mapShares.accessLabel')}</span>
          <div className="map-sidebar__btn-group">
            <button
              type="button"
              className={`map-sidebar__btn-group-item${!canWrite ? ' map-sidebar__btn-group-item--active' : ''}`}
              onClick={() => setCanWrite(false)}
            >
              {t('mapShares.accessView')}
            </button>
            <button
              type="button"
              className={`map-sidebar__btn-group-item${canWrite ? ' map-sidebar__btn-group-item--active' : ''}`}
              onClick={() => setCanWrite(true)}
            >
              {t('mapShares.accessEdit')}
            </button>
          </div>
        </div>

        {canGrantLogin && (
          <label className="map-shares__grant-login">
            <input type="checkbox" checked={grantLogin} onChange={(e) => setGrantLogin(e.target.checked)} />
            {t('mapShares.alsoGrantLogin')}
          </label>
        )}

        <button
          type="button"
          className="map-sidebar__action"
          onClick={shareAll}
          disabled={staged.length === 0 || submitting}
        >
          {submitting ? t('mapShares.sharingMany') : t('mapShares.shareCount', { count: staged.length })}
        </button>
      </div>

      {optedOut > 0 && (
        <div className="map-sidebar__hint">{t('mapShares.optedOut', { count: optedOut })}</div>
      )}
      <div className="map-shares__list">
        {loading
          ? <div className="map-sidebar__hint">{t('mapShares.loading')}</div>
          : shares.length === 0
            ? <div className="map-sidebar__hint">{t('mapShares.none')}</div>
            : shares.map((s) => (
                <div key={s.id} className="map-shares__row">
                  <img
                    className="map-shares__avatar"
                    src={logoFor(s.kind, s.targetId)}
                    alt=""
                    loading="lazy"
                  />
                  <span className={`map-shares__kind map-shares__kind--${s.kind}`}>
                    {s.kind === 'character' ? t('mapShares.badgeChar')
                      : s.kind === 'corp' ? t('mapShares.badgeCorp')
                      : t('mapShares.badgeAlliance')}
                  </span>
                  <span className="map-shares__name" title={String(s.targetId)}>
                    {s.name ?? t('mapShares.unknownTarget', { kind: s.kind, id: s.targetId })}
                  </span>
                  <span className={`map-shares__access-badge map-shares__access-badge--${s.canWrite ? 'edit' : 'view'}`}>
                    {s.canWrite ? t('mapShares.accessEdit') : t('mapShares.accessView')}
                  </span>
                  <button
                    type="button"
                    className="map-shares__revoke"
                    onClick={() => revokeShare(s.id)}
                    title={t('mapShares.revokeAccess')}
                  >
                    <XIcon size={12} weight="bold" />
                  </button>
                </div>
              ))}
      </div>

      {error && <div className="map-sidebar__hint map-sidebar__hint--error">{error}</div>}
    </>
  );
}
