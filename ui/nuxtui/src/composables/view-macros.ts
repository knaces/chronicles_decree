// Display values for the macros a message may still carry, from the active
// chat's roster and universe. Mirrors the server's runtime names; a value that
// is not loaded leaves its macro as written. The workspace provides them once;
// message rows inject them.
import { computed, inject, onMounted, provide, type ComputedRef, type InjectionKey } from 'vue';
import type { ViewMacros } from '@/components/chat/view-transforms';
import type { Card } from '@/contracts/wire.generated';
import { entityDisplayName } from '@/shared/entities';
import { useChatStore, useCollectionsStore, useSettingsStore } from '@/stores';
import { getByPath } from '@/stores/helpers';

const NO_COMPANION = 'a companion';
const VIEW_MACROS: InjectionKey<ComputedRef<ViewMacros>> = Symbol('view-macros');

/** Macro values for a message row; undefined outside a chat workspace. */
export function injectViewMacros(): ComputedRef<ViewMacros | undefined> {
  const provided = inject(VIEW_MACROS, undefined);
  return computed(() => provided?.value);
}

/**
 * Macro values before there is a chat: the names a new one starts with. The
 * fallbacks are those of a chat without companions.
 */
export function startingViewMacros(universe: string, user: string): ViewMacros {
  const name = user.trim() || 'User';
  return {
    ...(universe.trim() ? { universe: universe.trim() } : {}),
    user: name,
    allparty: name,
    allnotuser: NO_COMPANION,
  };
}

/**
 * Macro values for a greeting: those of the open chat, else those a new chat
 * starts with. `userName` is the persona picked for it; without one the persona
 * of the profile counts.
 */
export function useGreetingMacros(
  universe: () => Card | null,
  userName: () => string | undefined,
): ComputedRef<ViewMacros> {
  const collections = useCollectionsStore();
  const settings = useSettingsStore();
  const chatMacros = injectViewMacros();
  return computed(() => {
    if (chatMacros.value) return chatMacros.value;
    const card = universe();
    const id = getByPath(settings.effectiveValues, 'party.user_character_id');
    const persona = (collections.characters ?? []).find((entry) => entry.id === id);
    return startingViewMacros(
      card ? entityDisplayName(card) : '',
      userName() ?? (persona ? entityDisplayName(persona) : ''),
    );
  });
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

    const party = chat.party;
    if (!party) return values;
    const nameOf = (person: { name: string; character_id: string }): string =>
      person.name.trim() ||
      (collections.characters ?? [])
        .find((entry) => entry.id === person.character_id)
        ?.name?.trim() ||
      '';
    // The user is not one of the members.
    values.user = nameOf(party.user) || 'User';
    const others = party.members.map(nameOf).filter(Boolean);
    values.allparty = [values.user, ...others].join(', ');
    values.allnotuser = others.join(', ') || NO_COMPANION;
    if (others[0]) values.firstnotuser = others[0];
    return values;
  });
  provide(VIEW_MACROS, values);
}
