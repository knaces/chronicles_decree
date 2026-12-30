// `?field=<path>` or `?section=<name>` on a page: it shows that field or
// section, and a later reload stays where it is.
import { onBeforeUnmount, watch } from 'vue';
import { useChatRoute } from '@/app/chat-route';
import { useChatPanelToggle } from '@/components/chat/chat-panel-drawer';
import { useRoute, useRouter } from 'vue-router';
import { wantedField, wantedSection } from '@/components/container/sections';

export function useWantedField(): void {
  const route = useRoute();
  const router = useRouter();
  watch(
    () => [route.query.field, route.query.section],
    ([field, section]) => {
      const { field: _field, section: _section, ...query } = route.query;
      if (typeof field === 'string' && field) wantedField.value = field;
      else if (typeof section === 'string' && section) wantedSection.value = section;
      else return;
      void router.replace({ params: route.params, query });
    },
    { immediate: true },
  );
  onBeforeUnmount(() => {
    wantedField.value = '';
    wantedSection.value = '';
  });
}

/** `?panel=<surface>` on a chat: that side panel opens, with `?section=` in it. */
export function useWantedPanel(): void {
  const router = useRouter();
  const { chatRoute, chatId } = useChatRoute();
  const { showPanel } = useChatPanelToggle();
  watch(
    () => chatRoute.value?.query.panel,
    (panel) => {
      const shown = chatRoute.value;
      if (!shown || typeof panel !== 'string' || !panel) return;
      const { panel: _panel, section, ...query } = shown.query;
      showPanel(chatId.value, panel);
      if (typeof section === 'string') wantedSection.value = section;
      void router.replace({ params: shown.params, query });
    },
    { immediate: true },
  );
}
