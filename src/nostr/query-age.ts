export type QueryAge = '30d' | '90d' | '6mo' | '1y';

export const QUERY_AGE_OPTIONS: { value: QueryAge; label: string; days: number }[] = [
  { value: '30d', label: '30 days', days: 30 },
  { value: '90d', label: '90 days', days: 90 },
  { value: '6mo', label: '6 months', days: 183 },
  { value: '1y', label: '1 year', days: 365 },
];

export function sinceForAge(age: QueryAge): number {
  const days = QUERY_AGE_OPTIONS.find((o) => o.value === age)?.days ?? 30;
  return Math.floor(Date.now() / 1000) - days * 24 * 60 * 60;
}

export function loadQueryAge(storageKey: string, fallback: QueryAge = '30d'): QueryAge {
  try {
    const raw = localStorage.getItem(storageKey);
    if (QUERY_AGE_OPTIONS.some((o) => o.value === raw)) return raw as QueryAge;
  } catch {
    // ignore
  }
  return fallback;
}

export function saveQueryAge(storageKey: string, age: QueryAge): void {
  try {
    localStorage.setItem(storageKey, age);
  } catch {
    // ignore
  }
}

export function queryAgeSelectHtml(
  selected: QueryAge,
  id = 'query-age',
  label = 'Show',
  embedded = false,
): string {
  const inner = `
      <label for="${id}">${label}</label>
      <select id="${id}" class="query-age-select">
        ${QUERY_AGE_OPTIONS.map(
          (opt) =>
            `<option value="${opt.value}"${opt.value === selected ? ' selected' : ''}>${opt.label}</option>`,
        ).join('')}
      </select>
  `;
  if (embedded) return inner;
  return `<div class="toolbar query-age-toolbar">${inner}</div>`;
}
