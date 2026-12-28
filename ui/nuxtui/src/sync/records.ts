import { WIRE_RECORD_KINDS } from '../shared/entity-kinds';
import { db } from './db';
import type { RecordDoc } from './db';

// Entity mirror records: generic REST snapshots stored in the `records` table
// keyed `[kind+id]`. Arbitrary kind strings stay allowed for future families;
// known kinds are owned by the shared entity-kind vocabulary table.
export const RECORD_KINDS = WIRE_RECORD_KINDS;
export type KnownRecordKind = (typeof RECORD_KINDS)[number];

/** Known kind or an arbitrary future kind string. */
export type RecordKind = KnownRecordKind | (string & {});

/** Singleton record ids (non-entity response mirrors). */
export const SINGLETON_RECORD_ID = 'default';

export async function putRecord<T>(
  kind: RecordKind,
  id: string,
  data: T,
  updatedAt = Date.now(),
): Promise<RecordDoc<T>> {
  const doc: RecordDoc<T> = { kind, id, data, updatedAt };
  await db.records.put(doc);
  return doc;
}

export async function putRecords(
  kind: RecordKind,
  entries: Array<{ id: string; data: unknown }>,
  updatedAt = Date.now(),
): Promise<void> {
  if (entries.length === 0) return;
  const docs: RecordDoc[] = entries.map((entry) => ({
    kind,
    id: entry.id,
    data: entry.data,
    updatedAt,
  }));
  await db.records.bulkPut(docs);
}

/** Replace all records of a kind with the given entries (authoritative list). */
export async function replaceRecords(
  kind: RecordKind,
  entries: Array<{ id: string; data: unknown }>,
  updatedAt = Date.now(),
): Promise<void> {
  await db.transaction('rw', db.records, async () => {
    await db.records.where('kind').equals(kind).delete();
    if (entries.length > 0) {
      const docs: RecordDoc[] = entries.map((entry) => ({
        kind,
        id: entry.id,
        data: entry.data,
        updatedAt,
      }));
      await db.records.bulkPut(docs);
    }
  });
}

/** Replace only the records of `kind` whose key starts with `scopePrefix`. */
export async function replaceScopedRecords(
  kind: RecordKind,
  scopePrefix: string,
  entries: Array<{ id: string; data: unknown }>,
  updatedAt = Date.now(),
): Promise<void> {
  await db.transaction('rw', db.records, async () => {
    const existing = await db.records.where('kind').equals(kind).toArray();
    const staleKeys = existing
      .filter((doc) => doc.id.startsWith(scopePrefix))
      .map((doc) => [kind, doc.id] as [string, string]);
    if (staleKeys.length > 0) await db.records.bulkDelete(staleKeys);
    if (entries.length > 0) {
      const docs: RecordDoc[] = entries.map((entry) => ({
        kind,
        id: entry.id,
        data: entry.data,
        updatedAt,
      }));
      await db.records.bulkPut(docs);
    }
  });
}

export async function removeRecord(kind: RecordKind, id: string): Promise<void> {
  await db.records.delete([kind, id]);
}

export async function getRecordDoc<T = unknown>(
  kind: RecordKind,
  id: string,
): Promise<RecordDoc<T> | undefined> {
  return (await db.records.get([kind, id])) as RecordDoc<T> | undefined;
}

export async function listRecordDocs<T = unknown>(kind: RecordKind): Promise<RecordDoc<T>[]> {
  return (await db.records.where('kind').equals(kind).toArray()) as RecordDoc<T>[];
}
