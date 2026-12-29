// `?field=<path>` on a settings page: the form shows that field, and a later
// reload stays where it is.
import { onBeforeUnmount, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { wantedField } from '@/components/container/sections';

export function useWantedField(): void {
  const route = useRoute();
  const router = useRouter();
  watch(
    () => route.query.field,
    (field) => {
      if (typeof field !== 'string' || !field) return;
      wantedField.value = field;
      const { field: _shown, ...query } = route.query;
      void router.replace({ params: route.params, query });
    },
    { immediate: true },
  );
  onBeforeUnmount(() => {
    wantedField.value = '';
  });
}
