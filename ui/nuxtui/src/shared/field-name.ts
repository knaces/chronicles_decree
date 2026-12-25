export function humanizeFieldName(name: string): string {
  const spaced = name.replace(/[_-]+/g, ' ').trim();
  if (spaced.length === 0) return name;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
