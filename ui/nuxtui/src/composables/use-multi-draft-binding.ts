// Shared feature-layer multi-draft binding over the draft binding controller:
// manages a dynamic collection of target entries (each with its own draft id
// and optional channel), syncing open/refresh/stale-mirror-ignore through the
// same controller semantics as `useDraftBinding`, closing clean drafts for
// removed entries or unmount while leaving dirty drafts for the shared leave
// guard. Components read per-entry bindings by stable collection id.

import { computed, onBeforeUnmount, shallowRef, watch } from 'vue';
import type { ComputedRef, ShallowRef } from 'vue';
import { createDraftBindingController } from './use-draft-binding';
import type {
  DraftBinding,
  DraftBindingController,
  DraftBindingSource,
  DraftBindingTarget,
} from './use-draft-binding';
import type { DraftEcho } from '@/stores';

export interface MultiDraftBindingEntry<E> {
  /** Stable collection key used for lookup and change tracking. */
  id: string;
  /** Draft id: existing record id or synthetic create id. */
  draftId: string;
  /** Existing record id (`''` while creating). */
  entityId: string;
  creating?: boolean;
  /** Optional draft channel (`draftKey` channel; omit for the default). */
  channel?: string;
  entity: E | null;
}

export interface MultiDraftBindingSource<
  T,
  E extends { revision: number },
  Entry extends MultiDraftBindingEntry<E> = MultiDraftBindingEntry<E>,
> {
  kind: string;
  entries: ComputedRef<readonly Entry[]>;
  toValue(entity: E, entry: Entry): T;
  emptyValue?: (entry: Entry) => T;
  /** Optional conflict/server entity transform; omit to use the store default. */
  adopt?: (current: unknown, entry: Entry) => DraftEcho<T> | null;
  load?: (entry: Entry) => Promise<DraftEcho<T>>;
  save?: (value: T, expectedRevision: number, entry: Entry) => Promise<DraftEcho<T>>;
  create?: (value: T, entry: Entry) => Promise<{ id: string; echo: DraftEcho<T> }>;
  update?: (
    id: string,
    value: T,
    expectedRevision: number,
    entry: Entry,
  ) => Promise<DraftEcho<T>>;
  onCreated?: (id: string, entry: Entry) => void;
  missingTargetMessage?: string;
}

export interface MultiDraftBinding<T> {
  /** Reactive collection map keyed by entry id. */
  bindings: Readonly<ShallowRef<ReadonlyMap<string, DraftBinding<T>>>>;
  get(id: string): DraftBinding<T> | undefined;
}

interface EntryRecord<
  T,
  E extends { revision: number },
  Entry extends MultiDraftBindingEntry<E>,
> {
  holder: ShallowRef<Entry>;
  controller: DraftBindingController<T>;
}

export function useMultiDraftBinding<
  T,
  E extends { revision: number },
  Entry extends MultiDraftBindingEntry<E> = MultiDraftBindingEntry<E>,
>(source: MultiDraftBindingSource<T, E, Entry>): MultiDraftBinding<T> {
  const bindings = shallowRef<ReadonlyMap<string, DraftBinding<T>>>(new Map());
  const records = new Map<string, EntryRecord<T, E, Entry>>();

  function createRecord(entry: Entry): EntryRecord<T, E, Entry> {
    const holder = shallowRef(entry) as ShallowRef<Entry>;
    const target = computed<DraftBindingTarget | null>(() => {
      const current = holder.value;
      return {
        draftId: current.draftId,
        entityId: current.entityId,
        creating: current.creating === true,
        ...(current.channel !== undefined ? { channel: current.channel } : {}),
      };
    });
    const entity = computed<E | null>(() => holder.value.entity);
    const controller = createDraftBindingController<T, E>({
      kind: source.kind,
      target,
      entity,
      toValue: (item) => source.toValue(item, holder.value),
      ...(source.emptyValue ? { emptyValue: () => source.emptyValue!(holder.value) } : {}),
      ...(source.adopt
        ? { adopt: (current: unknown) => source.adopt!(current, holder.value) }
        : {}),
      ...(source.load ? { load: () => source.load!(holder.value) } : {}),
      ...(source.save
        ? {
            save: (value: T, expectedRevision: number) =>
              source.save!(value, expectedRevision, holder.value),
          }
        : {}),
      ...(source.create
        ? { create: (value: T) => source.create!(value, holder.value) }
        : {}),
      ...(source.update
        ? {
            update: (id: string, value: T, expectedRevision: number) =>
              source.update!(id, value, expectedRevision, holder.value),
          }
        : {}),
      ...(source.onCreated
        ? { onCreated: (id: string) => source.onCreated!(id, holder.value) }
        : {}),
      ...(source.missingTargetMessage !== undefined
        ? { missingTargetMessage: source.missingTargetMessage }
        : {}),
    });
    return { holder, controller };
  }

  function publish(): void {
    const next = new Map<string, DraftBinding<T>>();
    for (const [id, record] of records) next.set(id, record.controller);
    bindings.value = next;
  }

  watch(
    source.entries,
    (entries) => {
      const seen = new Set<string>();
      for (const entry of entries) {
        seen.add(entry.id);
        const existing = records.get(entry.id);
        if (!existing) {
          const record = createRecord(entry);
          records.set(entry.id, record);
          record.controller.sync(null);
          continue;
        }
        const previousTarget = existing.controller.target.value;
        existing.holder.value = entry;
        existing.controller.sync(previousTarget);
      }
      for (const [id, record] of [...records]) {
        if (seen.has(id)) continue;
        record.controller.closeClean();
        records.delete(id);
      }
      publish();
    },
    { immediate: true },
  );

  onBeforeUnmount(() => {
    for (const record of records.values()) record.controller.closeClean();
  });

  function get(id: string): DraftBinding<T> | undefined {
    return bindings.value.get(id);
  }

  return { bindings, get };
}
