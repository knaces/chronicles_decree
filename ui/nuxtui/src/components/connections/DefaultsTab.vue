<script setup lang="ts">
// Connections > Defaults tab body: role default connection pickers with
// effective/source/clear-to-inherit, read-only universe reaction summary
// resolved from party generation, profile attachments, guided overrides,
// party persona default, prompt defaults, and Advanced raw JSON. One
// scrollable body + single sticky footer Save; sparse stored draft owned by
// useProfileConfigForm.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import { formatUiErrorText } from '@/shared/errors';
import ConfigField from '@/components/config-form/ConfigField.vue';
import ConfigFieldControl from '@/components/config-form/ConfigFieldControl.vue';
import ConfigFormShell from '@/components/config-form/ConfigFormShell.vue';
import {
  appendMissingOptionIds,
  normalizeStringListSelection,
  readStringRefList,
} from '@/components/config-form/config-form-helpers';
import FormFooter from '@/components/container/FormFooter.vue';
import {
  ROLE_DEFAULT_DEFS,
  UNIVERSE_REACTION_KIND,
  UNIVERSE_REACTION_ROLE,
  profileFieldDefs,
  useCollectionsStore,
} from '@/stores';
import type { ProfileFieldDef } from '@/stores';
import {
  DEFAULTS_PROMPT_SECTIONS,
  GUIDED_OVERRIDE_KINDS,
  GUIDED_OVERRIDE_LABELS,
  PARTY_USER_INHERIT_VALUE,
  characterOptionLabel,
  lorebookOptionLabel,
  profileFieldDef,
  profileSectionGroups,
  promptbookOptionLabel,
  roleSourceLabel,
} from '@/composables/profile-form-helpers';
import { useProfileConfigForm } from '@/composables/use-profile-config-form';
import AdvancedConfigJson from './AdvancedConfigJson.vue';
import RoleDefaultRow from './RoleDefaultRow.vue';

const form = useProfileConfigForm('defaults');
const collections = useCollectionsStore();

const roleDefs = ROLE_DEFAULT_DEFS;
const reactionRole = UNIVERSE_REACTION_ROLE;
const reaction = computed(() => form.resolveRole(UNIVERSE_REACTION_KIND));
const reactionSource = computed(() => roleSourceLabel(reaction.value.source));

const promptbookDef = profileFieldDef('prompting.promptbook') as ProfileFieldDef;
const lorebookDef = profileFieldDef('prompting.lorebook') as ProfileFieldDef;
const partyUserDef = profileFieldDef('party.user_character_id') as ProfileFieldDef;

const guidedGroups = GUIDED_OVERRIDE_KINDS.map((kind) => ({
  kind,
  label: GUIDED_OVERRIDE_LABELS[kind],
  defs: profileFieldDefs('defaults').filter((def) => def.path.startsWith(`guided.${kind}.`)),
}));

const promptGroups = profileSectionGroups('defaults', DEFAULTS_PROMPT_SECTIONS);

function onRefsUpdate(path: string, value: unknown): void {
  if (value === undefined || value === null) {
    form.setField(path, undefined);
    return;
  }
  const normalized = normalizeStringListSelection(value);
  if (normalized === null) return;
  if (normalized.length === 0) {
    form.setField(path, undefined);
    return;
  }
  form.setField(path, normalized);
}

function resetField(path: string): void {
  form.resetField(path);
}

// --- Attachments ------------------------------------------------------------

const promptbookSelected = computed(() => readStringRefList(form.leafValue(promptbookDef.path)));
const promptbookOptions = computed(() => {
  const items = collections.promptbookEntries.map((entry) => ({
    label: promptbookOptionLabel(entry),
    value: entry.id,
  }));
  appendMissingOptionIds(items, promptbookSelected.value);
  return items;
});
const promptbookLoading = computed(() => Boolean(collections.loading.promptbook));
const promptbookError = computed(() => collections.errors.promptbook);
const promptbookPlaceholder = computed(() =>
  promptbookLoading.value && !collections.loaded.promptbook
    ? 'Loading promptbook...'
    : 'Select promptbook defaults',
);
const promptbookDisabled = computed(
  () => form.saving || promptbookLoading.value || !collections.loaded.promptbook,
);

const lorebookSelected = computed(() => readStringRefList(form.leafValue(lorebookDef.path)));
const lorebookOptions = computed(() => {
  const items = collections.lorebooks.map((book) => ({
    label: lorebookOptionLabel(book),
    value: book.id,
  }));
  appendMissingOptionIds(items, lorebookSelected.value);
  return items;
});
const lorebookLoading = computed(() => Boolean(collections.loading.lorebooks));
const lorebookError = computed(() => collections.errors.lorebooks);
const lorebookPlaceholder = computed(() =>
  lorebookLoading.value && !collections.loaded.lorebooks
    ? 'Loading lorebooks...'
    : 'Select lorebook defaults',
);
const lorebookDisabled = computed(
  () => form.saving || lorebookLoading.value || !collections.loaded.lorebooks,
);

function retryPromptbook(): void {
  void collections.refresh('promptbook');
}

function retryLorebooks(): void {
  void collections.refresh('lorebooks');
}

// --- Party defaults ---------------------------------------------------------

const characterSelected = computed(() => {
  const leaf = form.leafValue(partyUserDef.path);
  const id = typeof leaf === 'string' ? leaf.trim() : '';
  return id.length > 0 ? id : PARTY_USER_INHERIT_VALUE;
});
const characterOptions = computed(() => {
  const items: Array<{ label: string; value: string }> = [
    { label: 'Inherit', value: PARTY_USER_INHERIT_VALUE },
  ];
  for (const sheet of collections.characters) {
    items.push({ label: characterOptionLabel(sheet), value: sheet.id });
  }
  const selected = characterSelected.value;
  if (selected !== PARTY_USER_INHERIT_VALUE && !items.some((item) => item.value === selected)) {
    items.push({ label: selected, value: selected });
  }
  return items;
});
const charactersLoading = computed(() => Boolean(collections.loading.characters));
const charactersError = computed(() => collections.errors.characters);
const charactersDisabled = computed(
  () => form.saving || charactersLoading.value || !collections.loaded.characters,
);
const characterEffectiveSummary = computed(() => {
  const effective = form.effectiveValue(partyUserDef.path);
  if (typeof effective !== 'string' || effective.trim().length === 0) return 'Unset';
  const id = effective.trim();
  const found = collections.characters.find((sheet) => sheet.id === id);
  return found ? characterOptionLabel(found) : id;
});

function onCharacterSelect(value: unknown): void {
  if (typeof value !== 'string') return;
  const selected = value.trim();
  if (selected.length === 0 || selected === PARTY_USER_INHERIT_VALUE) {
    form.resetField(partyUserDef.path);
    return;
  }
  form.setField(partyUserDef.path, selected);
}

function retryCharacters(): void {
  void collections.refresh('characters');
}
</script>

<template>
  <ConfigFormShell
    tab="defaults"
    :loading="form.loading"
    :load-error="form.loadError"
    :refreshing="form.refreshing"
    :stale="form.stale"
    :refresh-error="form.refreshError"
    :saved-message="form.savedMessage"
    @refresh="form.refresh()"
    @retry="form.retryLoad()"
  >
    <div
      data-profile-body
      class="flex min-h-0 min-w-0 flex-1 flex-col gap-6 overflow-y-auto p-3 sm:p-4"
    >
      <!-- Role defaults -->
      <section aria-labelledby="defaults-roles-heading" class="flex min-w-0 flex-col gap-3">
        <h2 id="defaults-roles-heading" class="m-0 text-base font-semibold text-highlighted">
          Role defaults
        </h2>
        <RoleDefaultRow
          v-for="def in roleDefs"
          :key="def.kind"
          :form="form"
          :def="def"
        />
        <div
          data-role-universe-reaction
          class="flex min-w-0 flex-col gap-1.5 rounded-md border border-default p-3"
        >
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-sm font-medium text-highlighted">{{ reactionRole.label }}</span>
            <UBadge label="Read-only" color="neutral" variant="subtle" size="sm" />
          </div>
          <p class="m-0 text-xs text-muted">{{ reactionRole.description }}</p>
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <span data-role-effective class="text-toned">
              Effective: {{ reaction.effectiveLabel }}
            </span>
            <span data-role-source class="text-muted">
              Source: {{ reactionSource }}
            </span>
          </div>
          <UAlert
            v-if="reaction.warning"
            data-role-warning
            color="warning"
            variant="subtle"
            :title="reaction.warning"
            role="status"
          />
        </div>
      </section>

      <!-- Profile attachments -->
      <section
        aria-labelledby="defaults-attachments-heading"
        class="flex min-w-0 flex-col gap-3"
      >
        <h2
          id="defaults-attachments-heading"
          class="m-0 text-base font-semibold text-highlighted"
        >
          Profile attachments
        </h2>
        <ConfigField
          :form="form"
          :path="promptbookDef.path"
          :label="promptbookDef.label"
          :help="promptbookDef.help"
          @reset="resetField(promptbookDef.path)"
        >
          <USelectMenu
            :data-profile-input="promptbookDef.path"
            :model-value="promptbookSelected"
            :items="promptbookOptions"
            multiple
            value-key="value"
            label-key="label"
            search-input
            clear
            :placeholder="promptbookPlaceholder"
            :loading="promptbookLoading"
            :disabled="promptbookDisabled"
            class="w-full"
            @update:model-value="(value) => onRefsUpdate(promptbookDef.path, value)"
          />
          <div v-if="promptbookError" class="mt-2">
            <UAlert
              data-attachments-error="promptbook"
              color="error"
              variant="subtle"
              title="Promptbook unavailable"
              :description="formatUiErrorText(promptbookError)"
              role="alert"
            >
              <template #actions>
                <UButton
                  type="button"
                  label="Retry"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  class="touch-target"
                  :loading="promptbookLoading"
                  @click="retryPromptbook"
                />
              </template>
            </UAlert>
          </div>
        </ConfigField>

        <ConfigField
          :form="form"
          :path="lorebookDef.path"
          :label="lorebookDef.label"
          :help="lorebookDef.help"
          @reset="resetField(lorebookDef.path)"
        >
          <USelectMenu
            :data-profile-input="lorebookDef.path"
            :model-value="lorebookSelected"
            :items="lorebookOptions"
            multiple
            value-key="value"
            label-key="label"
            search-input
            clear
            :placeholder="lorebookPlaceholder"
            :loading="lorebookLoading"
            :disabled="lorebookDisabled"
            class="w-full"
            @update:model-value="(value) => onRefsUpdate(lorebookDef.path, value)"
          />
          <div v-if="lorebookError" class="mt-2">
            <UAlert
              data-attachments-error="lorebooks"
              color="error"
              variant="subtle"
              title="Lorebooks unavailable"
              :description="formatUiErrorText(lorebookError)"
              role="alert"
            >
              <template #actions>
                <UButton
                  type="button"
                  label="Retry"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  class="touch-target"
                  :loading="lorebookLoading"
                  @click="retryLorebooks"
                />
              </template>
            </UAlert>
          </div>
        </ConfigField>
      </section>

      <!-- Guided overrides -->
      <section aria-labelledby="defaults-guided-heading" class="flex min-w-0 flex-col gap-3">
        <h2 id="defaults-guided-heading" class="m-0 text-base font-semibold text-highlighted">
          Guided overrides
        </h2>
        <div
          v-for="group in guidedGroups"
          :key="group.kind"
          class="flex min-w-0 flex-col gap-3"
        >
          <h3 class="m-0 text-sm font-semibold text-highlighted">{{ group.label }}</h3>
          <ConfigField
            v-for="def in group.defs"
            :key="def.path"
            :form="form"
            :path="def.path"
            :label="def.label"
            :help="def.help"
            @reset="resetField(def.path)"
          >
            <ConfigFieldControl
              :form="form"
              :def="def"
              :min="def.min"
              :max="def.max"
              placeholder="Empty uses shipped default"
            />
          </ConfigField>
        </div>
      </section>

      <!-- Party defaults -->
      <section aria-labelledby="defaults-party-heading" class="flex min-w-0 flex-col gap-3">
        <h2 id="defaults-party-heading" class="m-0 text-base font-semibold text-highlighted">
          Party defaults
        </h2>
        <ConfigField
          :form="form"
          :path="partyUserDef.path"
          :label="partyUserDef.label"
          :help="partyUserDef.help"
          :effective-summary="characterEffectiveSummary"
          @reset="resetField(partyUserDef.path)"
        >
          <USelect
            :data-profile-input="partyUserDef.path"
            :model-value="characterSelected"
            :items="characterOptions"
            placeholder="Inherit"
            :loading="charactersLoading"
            :disabled="charactersDisabled"
            class="w-full"
            @update:model-value="onCharacterSelect"
          />
          <div v-if="charactersError" class="mt-2">
            <UAlert
              data-attachments-error="characters"
              color="error"
              variant="subtle"
              title="Characters unavailable"
              :description="formatUiErrorText(charactersError)"
              role="alert"
            >
              <template #actions>
                <UButton
                  type="button"
                  label="Retry"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  class="touch-target"
                  :loading="charactersLoading"
                  @click="retryCharacters"
                />
              </template>
            </UAlert>
          </div>
        </ConfigField>
      </section>

      <!-- Prompt defaults -->
      <section aria-labelledby="defaults-prompts-heading" class="flex min-w-0 flex-col gap-4">
        <h2 id="defaults-prompts-heading" class="m-0 text-base font-semibold text-highlighted">
          Prompt defaults
        </h2>
        <div
          v-for="group in promptGroups"
          :key="group.section"
          class="flex min-w-0 flex-col gap-3"
        >
          <h3 class="m-0 text-sm font-semibold text-highlighted">{{ group.section }}</h3>
          <ConfigField
            v-for="def in group.defs"
            :key="def.path"
            :form="form"
            :path="def.path"
            :label="def.label"
            :help="def.help"
            @reset="resetField(def.path)"
          >
            <ConfigFieldControl
              :form="form"
              :def="def"
              :min="def.min"
              :max="def.max"
            />
          </ConfigField>
        </div>
      </section>

      <!-- Advanced raw JSON -->
      <section aria-labelledby="defaults-advanced-heading" class="flex min-w-0 flex-col gap-3">
        <h2 id="defaults-advanced-heading" class="m-0 text-base font-semibold text-highlighted">
          Advanced
        </h2>
        <AdvancedConfigJson :form="form" />
      </section>
    </div>

    <FormFooter
      class="sticky bottom-0 z-10 shrink-0"
      :dirty="form.dirty"
      :saving="form.saving"
      :save-disabled="form.saveDisabled"
      save-label="Save defaults"
      :error="form.footerError"
      :conflict="form.conflict"
      @save="form.save()"
      @cancel="form.cancel()"
      @reload="form.reload()"
      @overwrite="form.overwrite()"
    />
  </ConfigFormShell>
</template>
