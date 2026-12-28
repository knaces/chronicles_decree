import type { EntitySource } from '@/contracts/wire.generated';

/** Where a library record came from; a link is named after the text. */
export function sourceText(from: EntitySource): string {
  switch (from.origin) {
    case 'shipped':
      return 'Came with the app';
    case 'file':
      return `Imported from the file ${from.name}`;
    case 'link':
      return 'Imported from';
    case 'universe':
      return `Added from the universe ${from.name}`;
    default:
      return 'Made here';
  }
}
