// Seconds and bytes as people read them: a whole number and a unit. The value
// itself stays in seconds or bytes.

export type UnitKind = 'time' | 'size';

export interface Unit {
  name: string;
  one: string;
  factor: number;
}

const UNITS: Record<UnitKind, readonly Unit[]> = {
  time: [
    { name: 'seconds', one: 'second', factor: 1 },
    { name: 'minutes', one: 'minute', factor: 60 },
    { name: 'hours', one: 'hour', factor: 3600 },
    { name: 'days', one: 'day', factor: 86400 },
  ],
  size: [
    { name: 'bytes', one: 'byte', factor: 1 },
    { name: 'KB', one: 'KB', factor: 1024 },
    { name: 'MB', one: 'MB', factor: 1024 ** 2 },
    { name: 'GB', one: 'GB', factor: 1024 ** 3 },
  ],
};

export function unitsOf(kind: UnitKind): readonly Unit[] {
  return UNITS[kind];
}

/** The largest unit that shows the value as a whole number. */
export function fittingUnit(kind: UnitKind, value: number | undefined): Unit {
  const units = UNITS[kind];
  // Nothing yet: seconds, or megabytes, as nobody counts files in bytes.
  if (!value) return units[kind === 'size' ? 2 : 0]!;
  return units.filter((unit) => value % unit.factor === 0).pop() ?? units[0]!;
}

export function unitText(kind: UnitKind, value: number): string {
  const unit = fittingUnit(kind, value);
  const count = value / unit.factor;
  return `${count} ${count === 1 ? unit.one : unit.name}`;
}

/** A size to read: 2.00 KB, 180.0 KB. `n/a` when it is not known. */
export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return 'n/a';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[index]}`;
}
