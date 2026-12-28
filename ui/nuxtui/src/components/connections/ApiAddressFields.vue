<script setup lang="ts">
// The fields of an API's address; what they mean is in use-api-address.ts.
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import FormField from '@/components/container/FormField.vue';
import type { ApiAddressType } from '@/stores';
import type { ApiAddress } from './use-api-address';

/** `grouped`: a title above already says that this is about the address. */
defineProps<{ address: ApiAddress; error: (field: string) => string; grouped?: boolean }>();

const TYPES: Array<{ label: string; value: ApiAddressType }> = [
  { label: 'Full address', value: 'url' },
  { label: 'Host and port', value: 'fixed' },
  { label: "The computer I'm using", value: 'client' },
];
</script>

<template>
  <FormField
    label="Address type"
    :group-label="grouped ? 'Type' : undefined"
    name="endpoint_mode"
    required
    help="A full web address, a host and port on your network, or the computer you open this app on."
    :error="error('endpoint_mode') || undefined">
    <USelect
      data-api-address-type
      :items="TYPES"
      :model-value="address.type"
      aria-label="Address type"
      class="w-full max-w-64"
      @update:model-value="address.setType"
    />
    <template #error v-if="error('endpoint_mode')">
      <p
        data-api-field-error="endpoint_mode"
        class="m-0 text-xs text-error"
        role="alert"
      >
        {{ error('endpoint_mode') }}
      </p>
    </template>
  </FormField>
  <template v-if="address.type === 'fixed'">
    <FormField label="Host" help="The computer the model runs on. 127.0.0.1 is the computer this server runs on." name="fixed_host" required
      :error="error('fixed_host') || undefined">
      <UInput
        data-api-fixed-host
        :model-value="address.host"
        placeholder="For example 127.0.0.1"
        class="w-full max-w-64"
        @update:model-value="address.setHost"
      />
      <template #error v-if="error('fixed_host')">
        <p
          data-api-field-error="fixed_host"
          class="m-0 text-xs text-error"
          role="alert"
        >
          {{ error('fixed_host') }}
        </p>
      </template>
    </FormField>
    <FormField label="Port" help="The port the program listens on, such as 5001 for KoboldCpp or 11434 for Ollama." name="fixed_port" required
      :error="error('fixed_port') || undefined">
      <UInput
        data-api-fixed-port
        type="text"
        inputmode="numeric"
        :model-value="address.fixedPortText"
        placeholder="For example 5001"
        class="w-full max-w-40"
        @update:model-value="address.setFixedPort"
      />
      <template #error v-if="error('fixed_port')">
        <p
          data-api-field-error="fixed_port"
          class="m-0 text-xs text-error"
          role="alert"
        >
          {{ error('fixed_port') }}
        </p>
      </template>
    </FormField>
    </template>
  <FormField
    v-else-if="address.type === 'client'"
    label="Port"
    help="The port the program listens on."
    note="The server fills in your computer's address. The program must accept network connections."
    name="client_port"
    required
    :error="error('base_url') || undefined">
    <UInput
      data-api-client-port
      type="text"
      inputmode="numeric"
      :model-value="address.clientPortText"
      placeholder="For example 5001"
      class="w-full max-w-40"
      @update:model-value="address.setClientPort"
    />
    <template #error v-if="error('base_url')">
      <p data-api-field-error="base_url" class="m-0 text-xs text-error" role="alert">
        {{ error('base_url') }}
      </p>
    </template>
  </FormField>
  <template v-else>
    <FormField label="Address" help="The service's API address, usually ending in /v1. Models and chats are asked for below it." name="base_url" required
      :error="error('base_url') || undefined">
      <UInput
        data-api-base-url
        :model-value="address.baseUrl"
        placeholder="https://api.example.com/v1"
        class="w-full"
        @update:model-value="address.setBaseUrl"
      />
      <template #error v-if="error('base_url')">
        <p
          data-api-field-error="base_url"
          class="m-0 text-xs text-error"
          role="alert"
        >
          {{ error('base_url') }}
        </p>
      </template>
    </FormField>
    </template>
</template>
