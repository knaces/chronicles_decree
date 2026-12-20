import { db } from './db';
import type { RecordDoc } from './db';

// Entity mirror records: generic REST snapshots stored in the `records` table
// keyed `[kind+id]`. Arbitrary kind strings stay allowed for future families;
// known kinds are listed here for typed wrappers.

export const RECORD_KINDS = [
  'universe',
  'character',
  'lorebook',
  'lorebook_entry',
  'promptbook',
  'quick_reply',
  'connection',
  'api',
  'secret',
  'backup',
  'account',
  'session',
  'profile_config',
  'profile_effective',
  'profile_regex',
  'defaults',
  'guided',
  'system_config',
  'models',
  'chat_extensions',
  'chat_actions',
  'chat_stages',
  'chat_lorebook',
  'chat_lorebook_entry',
  'party',
  'starred',
  'shared',
  'admin_audit',
  'backup_detail',
  'backup_restore',
] as const;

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

// --- Chat-scoped records -----------------------------------------------------
// Chat lorebook wire payloads carry no chat id, so chat scope lives in the
// record document key: `<chat>:<book>` for books and `<chat>:<book>:<entry>`
// for entries (each segment URI-encoded; a chat prefix is `<chat>:`).

/** `<encoded chatId>:` key prefix shared by every chat-scoped record kind. */
export function chatScopePrefix(chatId: string): string {
  return `${encodeURIComponent(chatId)}:`;
}

/** Scoped record key for one chat-owned lorebook (`<chat>:<book>`). */
export function chatBookKey(chatId: string, bookId: string): string {
  return chatScopePrefix(chatId) + encodeURIComponent(bookId);
}

/** `<chat>:<book>:` key prefix shared by entries of one chat lorebook. */
export function chatEntryScopePrefix(chatId: string, bookId: string): string {
  return `${chatBookKey(chatId, bookId)}:`;
}

/** Scoped record key for one entry of a chat lorebook (`<chat>:<book>:<entry>`). */
export function chatEntryRecordId(chatId: string, bookId: string, entryId: string): string {
  return chatEntryScopePrefix(chatId, bookId) + encodeURIComponent(entryId);
}

/** Decoded chat id from a scoped record key, or null when absent/invalid. */
export function chatScopeOfRecordId(id: string): string | null {
  const index = id.indexOf(':');
  if (index <= 0) return null;
  try {
    return decodeURIComponent(id.slice(0, index));
  } catch {
    return null;
  }
}

/** Records of one kind whose key starts with `scopePrefix` (one chat/book scope). */
export async function listScopedRecordDocs<T = unknown>(
  kind: RecordKind,
  scopePrefix: string,
): Promise<RecordDoc<T>[]> {
  const docs = (await db.records.where('kind').equals(kind).toArray()) as RecordDoc<T>[];
  return docs.filter((doc) => doc.id.startsWith(scopePrefix));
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

/** Delete only the records of `kind` whose key starts with `scopePrefix`. */
export async function removeScopedRecords(kind: RecordKind, scopePrefix: string): Promise<void> {
  await db.transaction('rw', db.records, async () => {
    const existing = await db.records.where('kind').equals(kind).toArray();
    const keys = existing
      .filter((doc) => doc.id.startsWith(scopePrefix))
      .map((doc) => [kind, doc.id] as [string, string]);
    if (keys.length > 0) await db.records.bulkDelete(keys);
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
