// The models an API offers, as the model picker shows them: read on demand,
// dropped when the API, its address or the connection type changes, searched
// and sorted here. Used by the connection editor and by the guided start.
import { computed, reactive, ref, watch } from 'vue';
import type { ModelInfoDTO } from '@/contracts/wire.generated';
import { useSettingsStore } from '@/stores';
import { modelCostText, modelFactsText, pickModels } from './model-list-helpers';
import type { ModelSort } from './model-list-helpers';

export interface ModelItem {
  label: string;
  value: string;
  description: string;
  cost: string;
}

export interface ModelListOptions {
  apiId: () => string;
  type: () => string;
  /** The models that can be chosen, where that is not all of them. */
  usable?: (models: ModelInfoDTO[]) => ModelInfoDTO[];
  /** Entries before the listed models. */
  first?: () => ModelItem[];
  /** The API or type changed; the list is empty again. */
  onChanged?: () => void;
  onLoaded?: () => void;
}

export function useModelList(options: ModelListOptions) {
  const settings = useSettingsStore();
  const models = ref<ModelInfoDTO[]>([]);
  const loading = ref(false);
  const status = ref('');
  const error = ref('');
  // The service charges the models its subscription includes to it at the moment.
  const planPays = ref(false);
  // Typed since the list opened: opening shows every model again, so another one
  // can be picked.
  const search = ref('');
  const sort = ref<ModelSort>('name');
  const included = ref(false);
  let requests = 0;
  // Models are listed once the field is opened or an API is picked. Some
  // services list each kind of model apart: a wanted list is then read again.
  let wanted = false;

  const usable = computed(() => options.usable?.(models.value) ?? models.value);
  const items = computed<ModelItem[]>(() => [
    ...(options.first?.() ?? []),
    ...pickModels(usable.value, { search: search.value, sort: sort.value, included: included.value }).map((model) => ({
      label: model.id,
      value: model.id,
      description: modelFactsText(model),
      cost: modelCostText(model),
    })),
  ]);
  const emptyText = computed(() => {
    if (!options.apiId().trim()) return 'Choose an API to list its models.';
    if (loading.value) return 'Loading models...';
    return models.value.length > 0 ? 'No match; the typed id is used.' : 'No list to pick from; type the model id.';
  });

  function find(id: string): ModelInfoDTO | undefined {
    return models.value.find((model) => model.id === id.trim());
  }

  function reset(): void {
    requests += 1;
    models.value = [];
    planPays.value = false;
    included.value = false;
    loading.value = false;
    status.value = '';
    error.value = '';
  }

  watch(
    () => {
      const apiId = options.apiId();
      // A changed address is another service with another list.
      const api = settings.apis.find(({ id }) => id === apiId);
      return JSON.stringify([
        apiId, options.type(), api?.protocol, api?.endpoint_mode, api?.base_url, api?.fixed_host, api?.fixed_port,
      ]);
    },
    () => {
      reset();
      options.onChanged?.();
      if (wanted) void fetch();
    },
    { flush: 'sync' },
  );

  function onMenuOpen(open: boolean): void {
    if (!open) {
      search.value = '';
      return;
    }
    const asked = status.value !== '' || error.value !== '';
    if (!asked && models.value.length === 0) void fetch();
  }

  async function fetch(): Promise<void> {
    const apiId = options.apiId().trim();
    if (!apiId || loading.value) return;
    wanted = true;
    reset();
    const request = requests;
    loading.value = true;
    const result = await settings.listApiModels(apiId, options.type());
    // The API or type changed while this was loading.
    if (request !== requests) return;
    loading.value = false;
    if (!result.ok) {
      error.value = result.error?.message ?? 'Unable to fetch models.';
      return;
    }
    models.value = result.value.models;
    planPays.value = result.value.plan_pays === true;
    options.onLoaded?.();
    const count = usable.value.length;
    status.value = [
      count === 0
        ? 'The API returned no models; type the model id.'
        : `${count} ${count === 1 ? 'model' : 'models'} available.`,
      ...result.value.warnings,
    ].join(' ');
  }

  /** Reads the list as soon as an API is named. */
  function want(): void {
    wanted = true;
  }

  return reactive({ models, loading, status, error, planPays, search, sort, included, items, emptyText, find, fetch, want, onMenuOpen });
}
export type ModelList = ReturnType<typeof useModelList>;
