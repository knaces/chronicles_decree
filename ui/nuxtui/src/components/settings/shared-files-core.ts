// What the list in Settings > Shared shows: search, type filter and sort. The
// server hands over the whole folder (names, sizes and dates only).
import type { FileInfo } from '@/contracts/wire.generated';

export type SharedFileType = 'all' | 'json' | 'zip' | 'text';
export type SharedFileSort = 'name' | 'newest' | 'largest';

export const SHARED_TYPE_OPTIONS: Array<{ label: string; value: SharedFileType }> = [
  { label: 'All types', value: 'all' },
  { label: 'JSON', value: 'json' },
  { label: 'Archives (zip)', value: 'zip' },
  { label: 'Text (md, txt)', value: 'text' },
];

export const SHARED_SORT_OPTIONS: Array<{ label: string; value: SharedFileSort }> = [
  { label: 'Name A-Z', value: 'name' },
  { label: 'Newest first', value: 'newest' },
  { label: 'Largest first', value: 'largest' },
];

export function sharedFileType(name: string): Exclude<SharedFileType, 'all'> {
  if (/\.json$/i.test(name)) return 'json';
  return /\.zip$/i.test(name) ? 'zip' : 'text';
}

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** The files whose name holds every word of the search, sorted. */
export function sharedFilesShown(
  files: readonly FileInfo[],
  view: { search: string; type: SharedFileType; sort: SharedFileSort },
): FileInfo[] {
  const words = view.search.toLowerCase().split(/\s+/).filter(Boolean);
  return files
    .filter((file) => {
      const name = file.name.toLowerCase();
      return (
        (view.type === 'all' || sharedFileType(name) === view.type) &&
        words.every((word) => name.includes(word))
      );
    })
    .sort((a, b) => {
      const order =
        view.sort === 'newest'
          ? b.modified_at - a.modified_at
          : view.sort === 'largest'
            ? b.size - a.size
            : 0;
      return order || names.compare(a.name, b.name);
    });
}
