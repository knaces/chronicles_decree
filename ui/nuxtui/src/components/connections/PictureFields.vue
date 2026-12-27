<script setup lang="ts">
// Picture settings of a connection to a program of the user's own
// (Automatic1111 and its kin, ComfyUI, SwarmUI, KoboldCpp), and the ComfyUI
// workflow. Samplers, schedulers and the size of a model come from the program,
// read when a field is first used; a name can always be typed. Every setting
// may stay empty.
import { computed, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UFileUpload from '@nuxt/ui/components/FileUpload.vue';
import UInputMenu from '@nuxt/ui/components/InputMenu.vue';
import UInputNumber from '@nuxt/ui/components/InputNumber.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import FormField from '@/components/container/FormField.vue';
import FormSection from '@/components/container/FormSection.vue';
import { icons } from '@/design/icons';
import { useSettingsStore } from '@/stores';
import type { ImageChoicesResponse } from '@/contracts/wire.generated';
import { readWorkflow } from './workflow-file';

const props = defineProps<{
  /** Null for a hosted service: only what the slot adds shows. */
  program: string | null;
  apiId: string;
  model: string;
  options: Record<string, unknown>;
}>();
const emit = defineEmits<{
  /** Options to change; null or empty takes one out. */
  set: [patch: Record<string, unknown>];
  workflow: [workflow: Record<string, unknown> | null];
}>();

const settings = useSettingsStore();

function text(key: string): string {
  const value = props.options[key];
  return typeof value === 'string' ? value : '';
}
function number(key: string): number | null {
  const value = props.options[key];
  return typeof value === 'number' ? value : null;
}

// --- Lists of the program ------------------------------------------------------

const choices = ref<ImageChoicesResponse | null>(null);
const listing = ref(false);
const listError = ref('');
let request = 0;

watch(
  // Only SwarmUI states something about the model.
  () => `${props.apiId}\n${props.program === 'swarmui' ? props.model : ''}`,
  () => {
    request += 1;
    choices.value = null;
    listing.value = false;
    listError.value = '';
  },
);

async function loadChoices(): Promise<void> {
  if (choices.value || listing.value || !props.apiId.trim()) return;
  const mine = ++request;
  listing.value = true;
  listError.value = '';
  const result = await settings.listApiImageChoices(props.apiId.trim(), props.model.trim());
  if (mine !== request) return;
  listing.value = false;
  if (result.ok) choices.value = result.value;
  else listError.value = `List not available: ${result.error.message}`;
}

const LISTS = [
  {
    key: 'sampler',
    label: 'Sampler',
    help: 'The method that turns noise into the picture. Model pages usually name a good one. Empty uses the program\'s own.',
    rows: () => choices.value?.samplers,
  },
  {
    key: 'scheduler',
    label: 'Scheduler',
    help: 'How the steps are spread. It goes with the sampler. Empty uses the program\'s own.',
    rows: () => choices.value?.schedulers,
  },
] as const;

const lists = computed(() =>
  LISTS.map((list) => {
    const rows = list.rows() ?? [];
    const value = text(list.key);
    const chosen = rows.some((row) => row.id === value);
    // A name from the list shows all of them again, so that another can be picked.
    const typed = chosen ? '' : value.toLowerCase();
    return {
      ...list,
      value,
      items: rows
        .filter(({ id, name }) => id.toLowerCase().includes(typed) || name?.toLowerCase().includes(typed))
        .map(({ id, name }) => ({ label: name || id, value: id, description: name && name !== id ? id : undefined })),
      empty: listing.value ? 'Loading...' : rows.length > 0 ? 'No match; the typed name is used.' : 'No list here; type a name.',
    };
    // SD.Next and older programs have no schedulers to choose from.
  }).filter((list) => list.key !== 'scheduler' || list.value || !choices.value || choices.value.schedulers.length > 0),
);

// --- Size ------------------------------------------------------------------------

const SIZES: ReadonlyArray<[number, number]> = [
  [1024, 1024], [832, 1216], [1216, 832], [512, 768], [768, 512],
];
const sizes = computed(() => {
  const { width = 0, height = 0 } = choices.value ?? {};
  const stated = width > 0 && height > 0;
  return [
    ...(stated ? [{ label: `Model's own (${width} x ${height})`, width, height }] : []),
    ...SIZES.filter(([w, h]) => !stated || w !== width || h !== height).map(([w, h]) => ({
      label: `${w} x ${h}`, width: w, height: h,
    })),
  ];
});
const halfSize = computed(() => (number('width') === null) !== (number('height') === null));

// --- Workflow ----------------------------------------------------------------------

const workflowNodes = computed(() => {
  const workflow = props.options.workflow;
  if (!workflow || typeof workflow !== 'object') return 0;
  const inner = (workflow as Record<string, unknown>).prompt;
  return Object.keys(inner && typeof inner === 'object' ? inner : workflow).length;
});
const nodesText = computed(() => (workflowNodes.value === 1 ? '1 node' : `${workflowNodes.value} nodes`));
const pasted = ref('');
const workflowError = ref('');
const steps = computed(() => (workflowNodes.value > 0 ? "Empty keeps the workflow's own." : "Empty uses the chat's."));

function useWorkflow(source: string): void {
  const result = readWorkflow(source);
  workflowError.value = result.error;
  if (!result.workflow) return;
  pasted.value = '';
  emit('workflow', result.workflow);
}
async function onWorkflowFile(file: unknown): Promise<void> {
  if (file instanceof File) useWorkflow(await file.text());
}
function removeWorkflow(): void {
  workflowError.value = '';
  emit('workflow', null);
}
</script>

<template>
  <FormSection
    title="Pictures"
    data-connection-pictures
    body-class="flex min-w-0 flex-wrap items-start gap-x-6 gap-y-3"
  >
    <template v-if="program">
      <FormField
        label="Size"
        name="picture_size"
        help="Width and height in pixels. Use a size the model was made for: about 1024 x 1024 for SDXL and newer models, 512 x 768 for Stable Diffusion 1.5. Empty uses the chat's size."
        :note="halfSize ? 'Set both, or the chat\'s size is used.' : undefined"
        class="min-w-0 basis-80"
      >
        <div class="flex min-w-0 items-center gap-2">
          <UInputNumber
            v-for="side in (['width', 'height'] as const)"
            :key="side"
            :data-connection-picture-size="side"
            :model-value="number(side)"
            :min="64"
            :max="8192"
            :step="64"
            :step-snapping="false"
            :format-options="{ useGrouping: false }"
            :placeholder="side === 'width' ? 'Width' : 'Height'"
            :aria-label="side === 'width' ? 'Width' : 'Height'"
            class="w-32"
            @focusin="loadChoices"
            @update:model-value="(next) => emit('set', { [side]: next ?? null })"
          />
        </div>
        <div role="group" aria-label="Common sizes" class="mt-1.5 flex min-w-0 flex-wrap items-center gap-1">
          <UButton
            v-for="size in sizes"
            :key="size.label"
            type="button"
            data-connection-size-pick
            :label="size.label"
            size="xs"
            :aria-pressed="number('width') === size.width && number('height') === size.height ? 'true' : 'false'"
            :color="number('width') === size.width && number('height') === size.height ? 'primary' : 'neutral'"
            :variant="number('width') === size.width && number('height') === size.height ? 'soft' : 'outline'"
            class="touch-target touch-square justify-center px-1.5"
            @click="emit('set', { width: size.width, height: size.height })"
          />
        </div>
      </FormField>
      <FormField
        label="Steps"
        name="picture_steps"
        :help="`How often the picture is worked over. More takes longer; 20 to 30 suits most models, 4 to 8 the fast ones (Turbo, Lightning). ${steps}`"
      >
        <UInputNumber
          data-connection-picture-steps
          :model-value="number('steps')"
          :min="1"
          :max="150"
          placeholder="Auto"
          aria-label="Steps"
          class="w-32"
          @update:model-value="(next) => emit('set', { steps: next ?? null })"
        />
      </FormField>
      <FormField
        label="CFG"
        name="picture_cfg"
        :help="`How closely the picture follows the prompt. 5 to 7 suits most models, 1 the fast ones and Flux. ${steps}`"
      >
        <UInputNumber
          data-connection-picture-cfg
          :model-value="number('cfg')"
          :min="0.5"
          :max="30"
          :step="0.5"
          :step-snapping="false"
          placeholder="Auto"
          aria-label="CFG"
          class="w-32"
          @update:model-value="(next) => emit('set', { cfg: next ?? null })"
        />
      </FormField>
      <FormField v-for="list in lists" :key="list.key" :label="list.label" :name="`picture_${list.key}`" :help="list.help">
        <UInputMenu
          :data-connection-picture-list="list.key"
          mode="autocomplete"
          :model-value="list.value"
          :items="list.items"
          value-key="value"
          ignore-filter
          open-on-focus
          open-on-click
          :loading="listing"
          placeholder="Automatic"
          :aria-label="list.label"
          class="w-52"
          @focus="loadChoices"
          @update:model-value="(next: unknown) => emit('set', { [list.key]: typeof next === 'string' ? next.trim() : null })"
        >
          <template #empty>{{ list.empty }}</template>
        </UInputMenu>
      </FormField>
      <FormField
        label="Seed"
        name="picture_seed"
        help="The number the noise starts from. The same seed and prompt give the same picture. Empty takes a new one each time."
      >
        <UInputNumber
          data-connection-picture-seed
          :model-value="number('seed')"
          :min="0"
          :format-options="{ useGrouping: false }"
          placeholder="Random"
          aria-label="Seed"
          class="w-40"
          @update:model-value="(next) => emit('set', { seed: next ?? null })"
        />
      </FormField>
      <FormField
        label="Negative prompt"
        name="picture_negative"
        help="What should not be in the picture. Sent with every picture that has no negative prompt of its own. Models such as Flux do not use it."
        class="min-w-0 basis-80 grow"
      >
        <UTextarea
          data-connection-picture-negative
          :model-value="text('negative_prompt')"
          :rows="1"
          autoresize
          placeholder="blurry, extra fingers, text"
          class="w-full"
          @update:model-value="(next) => emit('set', { negative_prompt: String(next ?? '') })"
        />
      </FormField>
      <p v-if="listError" data-connection-picture-list-error role="status" class="m-0 basis-full text-xs text-muted">
        {{ listError }}
      </p>
    </template>
    <slot />
  </FormSection>

  <FormSection
    v-if="props.program === 'comfyui'"
    title="Workflow"
    data-connection-workflow
    closed
    :summary="workflowNodes > 0 ? `Your own, ${nodesText}` : 'Built in: one checkpoint, no extras'"
    body-class="flex min-w-0 flex-col items-start gap-3"
  >
    <p class="m-0 max-w-prose text-sm text-muted">
      The built-in workflow runs any checkpoint (Stable Diffusion 1.5, SDXL and models made from them).
      For Flux, LoRAs, upscaling and the like, use your own: in ComfyUI choose Export (API) and add the file here.
      The prompt, size and the other settings are put where they belong; Test says where.
    </p>
    <div v-if="workflowNodes > 0" class="flex min-w-0 flex-wrap items-center gap-2">
      <span data-connection-workflow-state class="text-sm text-default">Your workflow is used ({{ nodesText }}).</span>
      <UButton
        type="button"
        data-connection-workflow-remove
        label="Use the built-in one"
        size="sm"
        color="neutral"
        variant="outline"
        class="touch-target"
        @click="removeWorkflow"
      />
    </div>
    <UFileUpload
      data-connection-workflow-file
      :model-value="null"
      accept=".json,application/json"
      :multiple="false"
      :preview="false"
      variant="button"
      @update:model-value="onWorkflowFile"
    >
      <template #default="{ open }">
        <UButton
          type="button"
          :label="workflowNodes > 0 ? 'Replace from file' : 'Add from file'"
          :icon="icons.upload"
          color="neutral"
          variant="outline"
          class="touch-target"
          @click="open()"
        />
      </template>
    </UFileUpload>
    <FormField
      label="Or paste it"
      name="workflow_text"
      help="The text of the file from Export (API). To place a value yourself, write %prompt%, %negative_prompt%, %width%, %height%, %steps%, %cfg%, %seed%, %sampler%, %scheduler% or %model% in a node."
      :error="workflowError || undefined"
      class="w-full max-w-2xl"
    >
      <UTextarea
        v-model="pasted"
        data-connection-workflow-text
        :rows="3"
        placeholder="{ &quot;3&quot;: { &quot;class_type&quot;: &quot;KSampler&quot;, ..."
        class="w-full font-mono"
      />
    </FormField>
    <UButton
      v-if="pasted.trim()"
      type="button"
      data-connection-workflow-use
      label="Use this workflow"
      color="neutral"
      variant="subtle"
      class="touch-target"
      @click="useWorkflow(pasted)"
    />
  </FormSection>
</template>
