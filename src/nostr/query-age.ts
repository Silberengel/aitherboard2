import { readLocalStorage, writeLocalStorage } from '../cache/local-store';

export type QueryAge = '24h' | '1w' | '30d' | '90d' | '6mo' | '1y';

export const QUERY_AGE_OPTIONS: { value: QueryAge; label: string; seconds: number }[] = [
  { value: '24h', label: '24 hours', seconds: 24 * 60 * 60 },
  { value: '1w', label: '1 week', seconds: 7 * 24 * 60 * 60 },
  { value: '30d', label: '30 days', seconds: 30 * 24 * 60 * 60 },
  { value: '90d', label: '90 days', seconds: 90 * 24 * 60 * 60 },
  { value: '6mo', label: '6 months', seconds: 183 * 24 * 60 * 60 },
  { value: '1y', label: '1 year', seconds: 365 * 24 * 60 * 60 },
];

export const DEFAULT_QUERY_AGE: QueryAge = '24h';

export function sinceForAge(age: QueryAge): number {
  const seconds =
    QUERY_AGE_OPTIONS.find((o) => o.value === age)?.seconds ??
    QUERY_AGE_OPTIONS[0]!.seconds;
  return Math.floor(Date.now() / 1000) - seconds;
}

export function loadQueryAge(storageKey: string, fallback: QueryAge = DEFAULT_QUERY_AGE): QueryAge {
  const raw = readLocalStorage(storageKey);
  if (QUERY_AGE_OPTIONS.some((o) => o.value === raw)) return raw as QueryAge;
  return fallback;
}

export function saveQueryAge(storageKey: string, age: QueryAge): void {
  writeLocalStorage(storageKey, age);
}

export function queryAgeSelectHtml(
  selected: QueryAge,
  id = 'query-age',
  label = 'Show',
  embedded = false,
): string {
  const inner = `<label for="${id}">${label}</label><select id="${id}" class="query-age-select">${QUERY_AGE_OPTIONS.map(
    (opt) =>
      `<option value="${opt.value}"${opt.value === selected ? ' selected' : ''}>${opt.label}</option>`,
  ).join('')}</select>`;
  if (embedded) return inner;
  return `<div class="toolbar query-age-toolbar">${inner}</div>`;
}
