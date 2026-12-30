// The lorebooks that come with the app and are not in the library yet, where a
// lorebook is picked for a chat or for new chats. Picking one adds the user's
// own copy to the library, so the caller goes on with an ordinary lorebook.
import { computed } from 'vue';
import { NO_TEMPLATES, buildTemplatesImportBody } from '@/components/library/import/import-helpers';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { entityDisplayName } from '@/shared/entities';
import { useCollectionsStore, useLibraryStore } from '@/stores';

/** Starts the value of a choice that is no library lorebook yet. */
const SHIPPED = 'shipped:';
const nameOf = (value: unknown): string =>
  typeof value === 'string' && value.startsWith(SHIPPED) ? value.slice(SHIPPED.length) : '';

export interface LorebookChoice {
  type?: 'label';
  value: string;
  label: string;
  description?: string;
}

export function useShippedLorebooks() {
  const library = useLibraryStore();
  const collections = useCollectionsStore();
  const toasts = useOutcomeToasts();

  /** `own` first, then what the app offers under a heading. */
  function withShipped(own: LorebookChoice[]): LorebookChoice[][] {
    const offered = (library.templatesCatalog.catalog?.lorebooks ?? []).filter((item) => !item.imported);
    if (offered.length === 0) return own.length > 0 ? [own] : [];
    return [
      ...(own.length > 0 ? [own] : []),
      [
        { type: 'label', value: SHIPPED, label: 'Comes with the app, added to your library' },
        ...offered.map((item) => ({
          value: SHIPPED + item.name,
          label: entityDisplayName(item),
          description: item.description ?? '',
        })),
      ],
    ];
  }

  function load(): void {
    const { loaded, loading, error } = library.templatesCatalog;
    if (!loading && (!loaded || error)) void library.loadTemplates();
  }

  /** The id of the picked lorebook, added to the library first when it comes with the app; '' when that failed. */
  async function take(value: string): Promise<string> {
    const name = nameOf(value);
    if (!name) return value;
    const done = await library.importTemplates(buildTemplatesImportBody({ ...NO_TEMPLATES, lorebooks: [name] }, 'skip'));
    const id = done ? collections.lorebooks.find((book) => book.name === name)?.id : undefined;
    if (!id) {
      toasts.failed('The lorebook could not be added', library.templatesImport.error?.message);
      return '';
    }
    return id;
  }

  return { withShipped, load, take };
}
