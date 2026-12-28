// Where an API is reached: a full address, a host and port, or a port on the
// computer the user is on. Shared by the API editor and the guided start.
import { computed, reactive, ref } from 'vue';
import {
  apiAddressType,
  clientAddress,
  clientAddressPort,
  withClientAddressPort,
} from '@/stores';
import type { ApiAddressType, ApiDraftValue } from '@/stores';
import { useConnectionNumberField } from './connection-editor-draft';

export interface ApiAddressOptions {
  value: () => ApiDraftValue | null;
  update: (mutator: (prev: ApiDraftValue) => ApiDraftValue) => void;
  /** The port the chosen program usually listens on. */
  usualPort: () => number | undefined;
}

const text = (next: unknown): string => (next === null || next === undefined ? '' : String(next));

export function useApiAddress({ value, update, usualPort }: ApiAddressOptions) {
  const typesClientUrl = ref(false);
  /** Addresses of the other address types, to come back to. */
  const kept = ref<{ client?: string; url?: string }>({});

  const type = computed<ApiAddressType>(() => {
    const current = value();
    const given = current ? apiAddressType(current) : 'url';
    return given === 'client' && typesClientUrl.value ? 'url' : given;
  });
  const fixedPort = useConnectionNumberField({
    value: () => value()?.fixed_port ?? null,
    set: (next) => {
      if (value()) update((prev) => ({ ...prev, fixed_port: next }));
    },
  });
  const clientPort = useConnectionNumberField({
    value: () => clientAddressPort(value()?.base_url ?? ''),
    set: (next) => update((prev) => ({ ...prev, base_url: withClientAddressPort(prev.base_url, next) })),
  });
  /** Ports that are no number, by field. */
  const errors = computed<Record<string, string>>(() => ({
    ...(fixedPort.error.value && type.value === 'fixed' ? { fixed_port: fixedPort.error.value } : {}),
    ...(clientPort.error.value && type.value === 'client' ? { base_url: clientPort.error.value } : {}),
  }));

  function setType(next: unknown): void {
    const from = type.value;
    const to = text(next) as ApiAddressType;
    const current = value();
    if (!current || from === to) return;
    if (from !== 'fixed') kept.value[from] = current.base_url;
    typesClientUrl.value = to === 'url';
    const port = clientAddressPort(current.base_url) ?? current.fixed_port ?? usualPort() ?? null;
    update((prev) => {
      if (to === 'fixed') return { ...prev, endpoint_mode: 'fixed', fixed_port: prev.fixed_port ?? port };
      const base_url =
        to === 'client'
          ? (kept.value.client ??
            (apiAddressType({ ...prev, endpoint_mode: 'api' }) === 'client'
              ? prev.base_url
              : clientAddress(prev.protocol, port)))
          : (kept.value.url ?? prev.base_url);
      return { ...prev, endpoint_mode: 'api', base_url };
    });
  }
  function setBaseUrl(next: unknown): void {
    // Typing my-computer does not take the field away.
    typesClientUrl.value = true;
    update((prev) => ({ ...prev, base_url: text(next) }));
  }
  function setHost(next: unknown): void {
    update((prev) => ({ ...prev, fixed_host: text(next) }));
  }
  /** Another provider: its address shows in its own way again. */
  function restart(): void {
    typesClientUrl.value = false;
  }
  /** Another record: nothing to come back to. */
  function forget(): void {
    restart();
    kept.value = {};
  }

  return reactive({
    type,
    baseUrl: computed(() => value()?.base_url ?? ''),
    host: computed(() => value()?.fixed_host ?? ''),
    fixedPortText: fixedPort.text,
    clientPortText: clientPort.text,
    errors,
    setType,
    setBaseUrl,
    setHost,
    setFixedPort: fixedPort.onInput,
    setClientPort: clientPort.onInput,
    restart,
    forget,
  });
}
export type ApiAddress = ReturnType<typeof useApiAddress>;
