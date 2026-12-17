// Small display formatters shared by landing/auth/shell (UI-only, no state).

export function formatDateTime(value: string | number | Date | null | undefined): string {
  if (value === null || value === undefined || value === '') return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatCount(value: number, singular: string, plural?: string): string {
  const label = value === 1 ? singular : (plural ?? `${singular}s`);
  return `${value} ${label}`;
}
