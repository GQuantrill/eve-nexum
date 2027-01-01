import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { CaretLeftIcon, CaretRightIcon, CaretDoubleLeftIcon, CaretDoubleRightIcon } from '../../icons';
import { PAGE_SIZES, clampPage, pageCount } from '../../utils/paging';
import { Select } from './Select';
import styles from './AdminPage.module.css';

/** "1-50 of 1,234", first / back / next / last, and rows per page. */
export function Pager({ total, page, size, onPage, onSize }: {
  total: number;
  page: number;
  size: number;
  onPage: (page: number) => void;
  onSize: (size: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const p = clampPage(page, total, size);
  const last = pageCount(total, size) - 1;
  const fmt = (n: number) => n.toLocaleString(i18n.language);
  const from = total === 0 ? 0 : p * size + 1;
  const to = Math.min(total, (p + 1) * size);
  // A new page starts at the top of its table, not where the pager was.
  const ref = useRef<HTMLDivElement>(null);
  const go = (n: number) => {
    onPage(n);
    requestAnimationFrame(() => ref.current?.previousElementSibling?.scrollIntoView({ block: 'start' }));
  };
  return (
    <div className={styles.pager} ref={ref}>
      <span className={styles.pagerRange}>{t('admin.pager.range', { from: fmt(from), to: fmt(to), total: fmt(total) })}</span>
      <button type="button" className="icon-btn" disabled={p === 0} onClick={() => go(0)}
        aria-label={t('admin.pager.first')} data-tooltip={t('admin.pager.first')}>
        <CaretDoubleLeftIcon size={14} weight="bold" />
      </button>
      <button type="button" className="icon-btn" disabled={p === 0} onClick={() => go(p - 1)}
        aria-label={t('admin.pager.prev')} data-tooltip={t('admin.pager.prev')}>
        <CaretLeftIcon size={14} weight="bold" />
      </button>
      <span className={styles.pagerPage}>{t('admin.pager.page', { page: fmt(p + 1), pages: fmt(last + 1) })}</span>
      <button type="button" className="icon-btn" disabled={p >= last} onClick={() => go(p + 1)}
        aria-label={t('admin.pager.next')} data-tooltip={t('admin.pager.next')}>
        <CaretRightIcon size={14} weight="bold" />
      </button>
      <button type="button" className="icon-btn" disabled={p >= last} onClick={() => go(last)}
        aria-label={t('admin.pager.last')} data-tooltip={t('admin.pager.last')}>
        <CaretDoubleRightIcon size={14} weight="bold" />
      </button>
      <Select
        value={String(size)}
        onChange={(v) => onSize(Number(v))}
        ariaLabel={t('admin.pager.perPage')}
        title={t('admin.pager.perPage')}
        options={PAGE_SIZES.map((n) => ({ value: String(n), label: t('admin.pager.perPageN', { n }) }))}
      />
    </div>
  );
}
