// Whose picture stands beside a message of the open chat. The workspace
// provides it once; message rows and the party bar inject it.
import { computed, inject, provide, type ComputedRef, type InjectionKey } from 'vue';
import { speakerIdOf, type ExpressionRow } from '@/shared/expressions';
import { WORLD_ID } from '@/shared/party-run';
import { useAvatarsStore, useChatStore, useUiStateStore } from '@/stores';

type Speaking = Pick<ExpressionRow, 'role' | 'origin' | 'member_id'>;

/** A picture's URL, empty for initials, null where no avatar belongs. */
export interface ViewAvatars {
  row(row: Speaking): string | null;
  /** A party member, or the world. */
  member(memberId: string): string;
}

const VIEW_AVATARS: InjectionKey<ComputedRef<ViewAvatars | undefined>> = Symbol('view-avatars');

/** Undefined outside a chat workspace and while avatars are switched off. */
export function injectViewAvatars(): ComputedRef<ViewAvatars | undefined> {
  const provided = inject(VIEW_AVATARS, undefined);
  return computed(() => provided?.value);
}

export function provideViewAvatars(): void {
  const chat = useChatStore();
  const avatars = useAvatarsStore();
  const uiState = useUiStateStore();

  const character = (id: string | undefined): string => (id ? avatars.urlFor('character', id) : '');
  const universe = (): string => {
    const id = chat.settings?.values?.['universe_id'];
    return typeof id === 'string' && id ? avatars.urlFor('universe', id) : '';
  };
  const member = (memberId: string): string =>
    memberId === WORLD_ID
      ? universe()
      : character(chat.party?.members.find((one) => one.id === memberId)?.character_id);

  provide(
    VIEW_AVATARS,
    computed(() =>
      uiState.prefs.appearance.chatAvatars
        ? {
            row(row) {
              if (row.role === 'user') return character(chat.party?.user.character_id);
              if (row.role !== 'assistant') return null;
              const speaker = speakerIdOf(row);
              return speaker === '' ? universe() : member(speaker ?? '');
            },
            member,
          }
        : undefined,
    ),
  );
}
