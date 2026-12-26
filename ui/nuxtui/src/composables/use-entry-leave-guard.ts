// Registers an open EntryEditor with the drafts store so the route leave guard
// and unload guard see typed-but-unsaved text in hosts that have no draft of
// their own.

import { onBeforeUnmount, ref, watch } from 'vue';
import { useDraftsStore } from '@/stores/drafts';
import { provideDraftKey } from '@/composables/use-unfinished-text';
import { entryRecordsDirty } from '@/composables/entry-form';
import type {
  EntryEditorOutput,
  EntryEditorValue,
  EntryVariant,
} from '@/composables/entry-form';

export function useEntryLeaveGuard(variant: EntryVariant, onDiscard: () => void) {
  const drafts = useDraftsStore();
  const key = ref<string | null>(null);
  provideDraftKey(key);
  const kind = `entry_editor_${variant}`;
  let persist: ((output: EntryEditorOutput) => Promise<void>) | null = null;

  function release(): void {
    const current = key.value;
    key.value = null;
    if (current) drafts.close(current, { discard: true });
  }

  /** `save` must reject when nothing was persisted. */
  function track(
    id: string,
    value: EntryEditorValue,
    save: (output: EntryEditorOutput) => Promise<void>,
  ): void {
    release();
    persist = save;
    key.value = drafts.open<{ key: string; spec: unknown }>({
      kind,
      id,
      value: { key: value.key, spec: value.spec },
      revision: 0,
      save: async (next) => {
        await save(next as EntryEditorOutput);
        return { value: next, revision: 0 };
      },
    });
  }

  function change(output: EntryEditorOutput): void {
    const state = key.value ? drafts.drafts[key.value] : undefined;
    if (!state) return;
    const baseline = state.baseline as { key: string; spec: unknown };
    drafts.setValue(
      state.key,
      entryRecordsDirty(output, baseline, variant) ? output : baseline,
    );
  }

  /** The editor's own Save: runs as the draft's save, so leaving waits for it. */
  async function save(output: EntryEditorOutput): Promise<void> {
    change(output);
    const current = key.value;
    if (current && drafts.isDirty(current)) await drafts.save(current);
    // Nothing typed (a new entry from defaults): the host shows its own error.
    else await persist?.(output).catch(() => undefined);
  }

  // The guard's Discard removes the draft; drop the editor's local text too.
  watch(
    () => key.value !== null && drafts.drafts[key.value] === undefined,
    (gone) => {
      if (!gone) return;
      key.value = null;
      onDiscard();
    },
  );

  onBeforeUnmount(release);

  return { track, change, save, release };
}
