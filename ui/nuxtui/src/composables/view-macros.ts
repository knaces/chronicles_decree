// Display values for the macros a message may still carry, from the active
// chat's roster and universe. Mirrors the server's runtime names; a value that
// is not loaded leaves its macro as written. The workspace provides them once;
// message rows inject them.
import { computed, inject, onMounted, provide, type ComputedRef, type InjectionKey } from 'vue';
import type { ViewMacros } from '@/components/chat/view-transforms';
import { useChatStore, useCollectionsStore } from '@/stores';

const USER_MEMBER_ID = 'user';
const VIEW_MACROS: InjectionKey<ComputedRef<ViewMacros>> = Symbol('view-macros');

/** Macro values for a message row; undefined outside a chat workspace. */
export function injectViewMacros(): ComputedRef<ViewMacros | undefined> {
  const provided = inject(VIEW_MACROS, undefined);
  return computed(() => provided?.value);
}

export function provideViewMacros(): void {
  const chat = useChatStore();
  const collections = useCollectionsStore();
  onMounted(() => {
    void collections.ensureLoaded('universes');
    void collections.ensureLoaded('characters');
  });

  const values = computed<ViewMacros>(() => {
    const values: Record<string, string> = {};

    const universeId = chat.settings?.values?.['universe_id'];
    const card = (collections.universes ?? []).find((entry) => entry.id === universeId);
    const universe = (card?.display_name || card?.name || '').trim();
    if (universe) values.universe = universe;

    const members = chat.party?.members ?? [];
    if (members.length === 0) return values;
    const nameOf = (member: (typeof members)[number]): string =>
      member.name.trim() ||
      (collections.characters ?? [])
        .find((entry) => entry.id === member.character_id)
        ?.name?.trim() ||
      '';
    const user = members.find((member) => member.id === USER_MEMBER_ID);
    values.user = (user && nameOf(user)) || 'User';
    const others = members
      .filter((member) => member !== user)
      .map(nameOf)
      .filter(Boolean);
    values.allparty = (user ? [values.user, ...others] : others).join(', ');
    values.allnotuser = others.join(', ') || 'a companion';
    if (others[0]) values.firstnotuser = others[0];
    return values;
  });
  provide(VIEW_MACROS, values);
}
