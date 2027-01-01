// Paging for long admin tables: sort and filter run over every row, only the
// page being looked at is drawn.

export const PAGE_SIZES = [25, 50, 100, 250] as const;
export const DEFAULT_PAGE_SIZE = 50;

/** A page size the pager offers (a stored value that isn't falls back). */
export function pageSizeOf(v: unknown): number {
  return (PAGE_SIZES as readonly number[]).includes(v as number) ? (v as number) : DEFAULT_PAGE_SIZE;
}

/** How many pages `total` rows make (at least one). */
export function pageCount(total: number, size: number): number {
  return Math.max(1, Math.ceil(total / size));
}

/** `page` kept inside 0 .. last page, so a shrinking list never shows an empty page. */
export function clampPage(page: number, total: number, size: number): number {
  return Math.min(Math.max(0, page), pageCount(total, size) - 1);
}

/** The rows on `page` (0-based). */
export function pageSlice<T>(rows: readonly T[], page: number, size: number): T[] {
  const p = clampPage(page, rows.length, size);
  return rows.slice(p * size, p * size + size);
}
