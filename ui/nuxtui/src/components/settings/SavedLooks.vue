<script setup lang="ts">
// Named looks: save the current one, switch, and take one from or to a file. A
// file from someone else shows its style rules before any of them apply.
import { computed, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UFileUpload from '@nuxt/ui/components/FileUpload.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import ContainerFooter from '@/components/container/ContainerFooter.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import FormField from '@/components/container/FormField.vue';
import FormSection from '@/components/container/FormSection.vue';
import { downloadJson, safeExportSlug } from '@/components/library/editors/download';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { icons } from '@/design/icons';
import { useSavedLooks } from '@/composables/use-saved-looks';
import { LOOK_NAME_MAX, ORIGINAL_LOOK, SAVED_LOOKS_MAX, cssLoads } from '@/shared/saved-looks';
import type { LookValues, SavedLook } from '@/shared/saved-looks';
import { LOOKS } from '@/shared/theme';
import { lookFile, parseLookFile } from './look-file';

const THEMES = { light: 'light', dark: 'dark', system: 'light or dark like the device' } as const;

const saved = useSavedLooks();
const { looks, originalInUse, unsaved, full, named } = saved;

function describe({ look, theme, customCss }: LookValues): string {
  const colors = LOOKS.find(({ value }) => value === look)?.label ?? look;
  return [colors, THEMES[theme], ...(customCss.trim() ? ['custom CSS'] : [])].join(', ');
}

// --- Saving the current one ----------------------------------------------------

const name = ref('');
const replaces = computed(() => named(name.value));
const canSave = computed(() => name.value.trim() !== '' && (!full.value || replaces.value !== undefined));
async function saveCurrent(): Promise<void> {
  if (canSave.value && (await saved.save({ name: name.value, ...saved.current.value }))) name.value = '';
}

// --- Switching and deleting ----------------------------------------------------

/** Waiting for a yes: using it would lose a look that has no name. */
const switching = ref<{ name: string; look: LookValues } | null>(null);
function use(label: string, look: LookValues): void {
  if (unsaved.value) switching.value = { name: label, look };
  else void saved.use(look);
}
function confirmSwitch(): void {
  if (switching.value) void saved.use(switching.value.look);
  switching.value = null;
}
const deleting = ref<{ id: string; name: string } | null>(null);
function confirmDelete(): void {
  if (deleting.value) void saved.remove(deleting.value.id);
  deleting.value = null;
}

// --- Files ---------------------------------------------------------------------

const fileError = ref('');
const arrived = ref<SavedLook | null>(null);
const arrivedName = ref('');
const loads = computed(() => cssLoads(arrived.value?.customCss ?? ''));
const arrivedReplaces = computed(() => named(arrivedName.value));
const canKeep = computed(
  () => arrivedName.value.trim() !== '' && (!full.value || arrivedReplaces.value !== undefined),
);

function exportLook({ name: label, theme, look, appearance, customCss }: SavedLook): void {
  const file = lookFile({ name: label, theme, look, appearance, customCss });
  fileError.value = downloadJson(file, `look-${safeExportSlug(label, 'mine')}.json`)
    ? ''
    : 'The browser did not start the download.';
}

async function readFile(value: unknown): Promise<void> {
  fileError.value = '';
  if (!(value instanceof File)) return;
  const read = parseLookFile(await value.text());
  if (read.error !== null) {
    fileError.value = read.error;
    return;
  }
  arrived.value = read.look;
  arrivedName.value = read.look.name;
}

async function keep(andUse: boolean): Promise<void> {
  const look = arrived.value;
  if (!look || !canKeep.value) return;
  const label = arrivedName.value.trim();
  if (!(await saved.save({ ...look, name: label }))) return;
  arrived.value = null;
  if (andUse) use(label, look);
}
</script>

<template>
  <FormSection
    title="Saved looks"
    :summary="looks.length === 0 ? 'None yet' : looks.map((look) => look.name).join(', ')"
    help="A look is everything on this page together with the colors and light or dark from the Display menu."
    closed
    data-saved-looks
  >
    <div class="flex flex-col gap-3">
      <ul class="m-0 flex list-none flex-col divide-y divide-default p-0">
        <li class="flex min-w-0 flex-wrap items-center gap-2 py-2">
          <div class="min-w-0 flex-1 basis-40">
            <span class="font-medium text-highlighted">As the app comes</span>
            <p class="m-0 text-xs text-muted">{{ describe(ORIGINAL_LOOK) }}</p>
          </div>
          <UBadge v-if="originalInUse" label="In use" color="success" variant="subtle" />
          <UButton
            v-else
            label="Use"
            aria-label="Use the look the app comes with"
            color="neutral"
            variant="outline"
            size="sm"
            class="touch-target"
            data-look-original
            @click="use('As the app comes', ORIGINAL_LOOK)"
          />
        </li>
        <li
          v-for="look in looks"
          :key="look.id"
          class="flex min-w-0 flex-wrap items-center gap-2 py-2"
          :data-saved-look="look.name"
        >
          <div class="min-w-0 flex-1 basis-40">
            <span class="font-medium break-words text-highlighted">{{ look.name }}</span>
            <p class="m-0 text-xs text-muted">{{ describe(look) }}</p>
          </div>
          <UBadge v-if="look.inUse" label="In use" color="success" variant="subtle" />
          <UButton
            v-else
            label="Use"
            :aria-label="`Use the look ${look.name}`"
            color="neutral"
            variant="outline"
            size="sm"
            class="touch-target"
            data-look-use
            @click="use(look.name, look)"
          />
          <UButton
            label="Export"
            :aria-label="`Export the look ${look.name}`"
            title="Save this look as a file, for another device or someone else"
            :icon="icons.download"
            color="neutral"
            variant="ghost"
            size="sm"
            class="touch-target"
            :ui="{ label: 'max-sm:sr-only' }"
            data-look-export
            @click="exportLook(look)"
          />
          <UButton
            label="Delete"
            :aria-label="`Delete the look ${look.name}`"
            :icon="icons.trash"
            color="error"
            variant="ghost"
            size="sm"
            class="touch-target"
            :ui="{ label: 'max-sm:sr-only' }"
            data-look-delete
            @click="deleting = { id: look.id, name: look.name }"
          />
        </li>
      </ul>

      <div class="flex flex-wrap items-end gap-2">
        <FormField label="Save the current look as" name="look-name" class="min-w-0 flex-1 basis-48 max-w-sm">
          <UInput
            v-model="name"
            :maxlength="LOOK_NAME_MAX"
            placeholder="Name"
            class="w-full"
            data-look-name
            @keydown.enter.prevent="saveCurrent"
          />
        </FormField>
        <UButton
          :label="replaces ? 'Replace' : 'Save'"
          :title="replaces ? `Put the current look in place of ${replaces.name}` : undefined"
          :disabled="!canSave"
          class="touch-target"
          data-look-save
          @click="saveCurrent"
        />
        <UFileUpload
          v-slot="{ open }"
          accept=".json,application/json"
          :multiple="false"
          :preview="false"
          :model-value="null"
          class="w-auto"
          data-look-import-file
          @update:model-value="readFile"
        >
          <UButton
            type="button"
            label="Import"
            title="Read a look from a file. You see what is in it before it is used."
            :icon="icons.upload"
            color="neutral"
            variant="outline"
            class="touch-target"
            data-look-import
            @click="open()"
          />
        </UFileUpload>
      </div>
      <p v-if="full" class="m-0 text-xs text-muted">
        You have {{ SAVED_LOOKS_MAX }} looks, the most there can be. Delete one to save another.
      </p>
      <UAlert v-if="fileError" color="error" variant="subtle" :title="fileError" role="alert" data-look-file-error />
    </div>

    <ConfirmDialog
      :open="switching !== null"
      title="Your current look is not saved"
      :message="`Using &quot;${switching?.name}&quot; replaces it. To keep it, cancel and save it under a name first.`"
      confirm-label="Use anyway"
      @confirm="confirmSwitch"
      @cancel="switching = null"
    />
    <ConfirmDialog
      :open="deleting !== null"
      title="Delete this look?"
      :message="`&quot;${deleting?.name}&quot; is deleted. How the app looks now does not change.`"
      confirm-label="Delete"
      destructive
      @confirm="confirmDelete"
      @cancel="deleting = null"
    />
    <DialogContainer :open="arrived !== null" title="Import a look" @update:open="(on) => { if (!on) arrived = null; }">
      <template #body>
        <div v-if="arrived" class="flex flex-col gap-3 p-3" data-look-arrived>
          <FormField
            label="Name"
            name="look-arrived-name"
            :note="arrivedReplaces ? `You have a look with this name. It is replaced.` : undefined"
          >
            <UInput v-model="arrivedName" :maxlength="LOOK_NAME_MAX" class="w-full" data-look-arrived-name />
          </FormField>
          <p class="m-0 text-sm">{{ describe(arrived) }}</p>
          <template v-if="arrived.customCss.trim()">
            <UAlert
              color="warning"
              variant="subtle"
              title="This look contains custom CSS"
              :description="
                loads.length > 0
                  ? `It can change or hide any part of the app, and it loads something from ${loads.join(', ')}, which then sees when you use the app. Use it only if you trust where it comes from.`
                  : 'It can change or hide any part of the app. Use it only if you trust where it comes from.'
              "
              data-look-css-warning
            />
            <FormField
              label="The CSS in it"
              name="look-arrived-css"
              note="If it hides something you need, open the app with ?custom-css=off at the end of the address."
            >
              <UTextarea
                :model-value="arrived.customCss"
                readonly
                :rows="8"
                spellcheck="false"
                class="w-full"
                :ui="{ base: 'font-mono' }"
                data-look-css
              />
            </FormField>
          </template>
        </div>
      </template>
      <template #footer>
        <ContainerFooter>
          <UButton label="Cancel" color="neutral" variant="ghost" class="touch-target" @click="arrived = null" />
          <UButton
            label="Save"
            color="neutral"
            variant="outline"
            :disabled="!canKeep"
            class="touch-target"
            data-look-keep
            @click="keep(false)"
          />
          <UButton label="Save and use" :disabled="!canKeep" class="touch-target" data-look-keep-use @click="keep(true)" />
        </ContainerFooter>
      </template>
    </DialogContainer>
  </FormSection>
</template>
