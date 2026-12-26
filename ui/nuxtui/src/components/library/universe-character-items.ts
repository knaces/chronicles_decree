// The characters bundled with a universe, as rows to pick from.
import type { Card } from '@/contracts/wire.generated';
import { firstLine } from '@/components/library/editors/editor-helpers';
import { named } from './character-reading';

export interface UniverseCharacterItem {
  key: string;
  name: string;
  summary: string;
}

export function universeCharacterItems(card: Card | null | undefined): UniverseCharacterItem[] {
  return (card?.data?.characters ?? []).map((row) => ({
    key: row.key,
    name: row.name,
    summary: named(firstLine(row.data?.description?.description ?? ''), row.name),
  }));
}
