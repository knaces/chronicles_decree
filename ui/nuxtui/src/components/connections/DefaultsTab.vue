<script setup lang="ts">
// Connections > Defaults tab body: role default connection pickers with
// effective/source/clear-to-inherit, read-only universe reaction summary
// resolved from party generation, profile attachments, guided overrides,
// party persona default, prompt defaults, and Advanced raw JSON. One
// scrollable body + single sticky footer Save; sparse stored draft owned by
// useProfileConfigForm.
import { computed, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';

import ULink from '@nuxt/ui/components/Link.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import { formatUiErrorText } from '@/shared/errors';
import ConfigField from '@/components/config-form/ConfigField.vue';
import ConfigFieldControl from '@/components/config-form/ConfigFieldControl.vue';
import TriedModels from '@/components/settings/TriedModels.vue';
import NewChatsNote from '@/components/config-form/NewChatsNote.vue';
import ConfigFormShell from '@/components/config-form/ConfigFormShell.vue';
import {
  appendMissingOptionIds,
  isSimpleConfigControl,
  normalizeStringListSelection,
  readStringRefList,
} from '@/components/config-form/config-form-helpers';
import CreatorsNotes from '@/components/container/CreatorsNotes.vue';
import FormFooter from '@/components/container/FormFooter.vue';
import FormSection from '@/components/container/FormSection.vue';
import GroupedFields from '@/components/container/GroupedFields.vue';
import WorldTurns from '@/components/panels/WorldTurns.vue';
import { worldSummary, worldTriggerErrors, worldTurnsOf } from '@/components/panels/party-helpers';
import { WORLD_SETTINGS } from '@/shared/party-run';
import { COT_RULE_ID } from '@/components/settings/regex-core';
import SettingsTabPanel from '@/components/settings/SettingsTabPanel.vue';
import {
  GUIDED_OVERRIDE_KINDS,
  GUIDED_OVERRIDE_LABELS,
  ROLE_DEFAULT_DEFS,
  UNIVERSE_REACTION_KIND,
  UNIVERSE_REACTION_ROLE,
  profileFieldDefs,
  useCollectionsStore,
  useGuidedStore,
} from '@/stores';
import type { ProfileFieldDef } from '@/stores';
import {
  DEFAULTS_EXPRESSION_SECTIONS,
  DEFAULTS_PROMPT_SECTIONS,
  DEFAULTS_SPEECH_SECTIONS,
  PARTY_USER_INHERIT_VALUE,
  characterOptionLabel,
  lorebookOptionLabel,
  profileFieldDef,
  profileSectionGroups,
  promptbookOptionLabel,
} from '@/composables/profile-form-helpers';
import { creatorsNotes, PICKER_FIELDS } from '@/shared/entities';
import { useProfileConfigForm } from '@/composables/use-profile-config-form';
import { useVoiceSource } from '@/composables/use-voice-source';
import AdvancedConfigJson from './AdvancedConfigJson.vue';
import RoleDefaultRow from './RoleDefaultRow.vue';
import VectorStatusLine from './VectorStatusLine.vue';
import BrowserVoiceField from '@/components/speech/BrowserVoiceField.vue';
import VoiceField from '@/components/speech/VoiceField.vue';

const form = useProfileConfigForm('defaults');
const collections = useCollectionsStore();
const guided = useGuidedStore();

const roleDefs = ROLE_DEFAULT_DEFS;
const reactionRole = UNIVERSE_REACTION_ROLE;
const reaction = computed(() => form.resolveRole(UNIVERSE_REACTION_KIND));

const promptbookDef = profileFieldDef('prompting.promptbook') as ProfileFieldDef;
const lorebookDef = profileFieldDef('prompting.lorebook') as ProfileFieldDef;
const newTypeDef = profileFieldDef('chat.new_type') as ProfileFieldDef;
const picturesDef = profileFieldDef('chat.internet_pictures') as ProfileFieldDef;
const worldDef = profileFieldDef(WORLD_SETTINGS.on) as ProfileFieldDef;
const partyUserDef = profileFieldDef('party.user_character_id') as ProfileFieldDef;

const guidedDefs = GUIDED_OVERRIDE_KINDS.flatMap((kind) =>
  profileFieldDefs('defaults')
    .filter((def) => def.path.startsWith(`guided.${kind}.`))
    .map((def) => ({ ...def, subgroup: GUIDED_OVERRIDE_LABELS[kind] })),
);

const speechDefs = profileSectionGroups('defaults', DEFAULTS_SPEECH_SECTIONS).flatMap(
  (group) => group.defs,
);
const expressionDefs = profileSectionGroups('defaults', DEFAULTS_EXPRESSION_SECTIONS).flatMap(
  (group) => group.defs,
);
/** The instructions whose answer the regex rule keeps. */
const COT_PATHS = ['prompting.scene.cot_instruction', 'prompting.universe.party_cot', 'prompting.party.cot'];
const promptGroups = profileSectionGroups('defaults', DEFAULTS_PROMPT_SECTIONS);

function storedText(path: string): string {
  const value = form.leafValue(path);
  return typeof value === 'string' ? value : '';
}

function defaultText(path: string): string {
  const value = form.effectiveValue(path);
  return typeof value === 'string' ? value : '';
}

const speechConnectionId = computed(
  () => storedText('speech.connection_id') || defaultText('speech.connection_id'),
);
const { byBrowser, hasService } = useVoiceSource(() => speechConnectionId.value);
const shownSpeechDefs = computed(() =>
  speechDefs.filter(
    (def) => def.control !== 'voice' || hasService.value || storedText(def.path) || defaultText(def.path),
  ),
);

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
    description: creatorsNotes(entry),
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
    description: creatorsNotes(book),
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

// --- New chats --------------------------------------------------------------

const WORLD_PATHS = Object.values(WORLD_SETTINGS);
const world = computed(() => worldTurnsOf({}, (path) => form.effectiveValue(path)));
watch(
  () => Object.values(worldTriggerErrors(world.value.on, world.value.triggers)),
  (errors) => form.setLocalErrors(WORLD_SETTINGS.triggers, errors),
);

const characterSelected = computed(() => {
  const leaf = form.leafValue(partyUserDef.path);
  const id = typeof leaf === 'string' ? leaf.trim() : '';
  return id.length > 0 ? id : PARTY_USER_INHERIT_VALUE;
});
const characterOptions = computed(() => {
  const items: Array<{ label: string; value: string; description?: string }> = [
    { label: 'None', value: PARTY_USER_INHERIT_VALUE },
  ];
  for (const sheet of collections.characters) {
    items.push({ label: characterOptionLabel(sheet), value: sheet.id, description: creatorsNotes(sheet) });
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
  if (typeof effective !== 'string' || effective.trim().length === 0) return 'Not set';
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

/** Every text by name would be a line nobody reads. */
const guidedSummary = computed(() => {
  const changed = guidedDefs.filter((def) => form.canResetField(def.path)).length;
  return changed === 0 ? 'All original' : `${changed} of ${guidedDefs.length} changed`;
});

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
    @refresh="form.refresh()"
    @retry="form.retryLoad()"
  >
    <SettingsTabPanel data-profile-body>
      <!-- Role defaults -->
      <FormSection
        title="Role defaults"
        heading-id="defaults-roles-heading"
        aria-labelledby="defaults-roles-heading"
        form
      >
        <NewChatsNote
          text="New chats start with these. A chat you already have keeps its own. Guided add and Rewording are not part of a chat: a change there counts at once."
        />
        <RoleDefaultRow
          v-for="def in roleDefs"
          :key="def.kind"
          :form="form"
          :def="def"
        >
          <TriedModels v-if="def.kind === 'reword'" job="reword" />
        </RoleDefaultRow>
        <VectorStatusLine :connection-id="defaultText('vectors.connection_id')" />
        <div
          data-role-universe-reaction
          :data-role-source="reaction.source"
          class="flex min-w-0 max-w-sm flex-col gap-1"
        >
          <span class="text-sm font-medium text-highlighted">{{ reactionRole.label }}</span>
          <span data-role-effective class="text-sm text-toned">{{ reaction.effectiveLabel }}</span>
          <p class="m-0 text-xs text-muted">Always the same connection as Party consolidated calls.</p>
          <UAlert
            v-if="reaction.warning"
            data-role-warning
            color="warning"
            variant="subtle"
            :title="reaction.warning"
            role="status"
          />
        </div>
      </FormSection>

      <!-- Profile attachments -->
      <FormSection
        title="Profile attachments"
        :fields="4"
        heading-id="defaults-attachments-heading"
        aria-labelledby="defaults-attachments-heading"
        form
      >
        <ConfigField
          :form="form"
          :path="promptbookDef.path"
          :label="promptbookDef.label"
          :help="promptbookDef.help"
          @reset="resetField(promptbookDef.path)"
        >
          <USelectMenu
            :filter-fields="PICKER_FIELDS"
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
          >
            <template #item-description="{ item }"><CreatorsNotes :text="item.description" /></template>
          </USelectMenu>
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
            :filter-fields="PICKER_FIELDS"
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
          >
            <template #item-description="{ item }"><CreatorsNotes :text="item.description" /></template>
          </USelectMenu>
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
      </FormSection>

      <!-- Guided overrides -->
      <FormSection
        title="Guided overrides" closed
        :summary="guidedSummary"
        heading-id="defaults-guided-heading"
        aria-labelledby="defaults-guided-heading"
        form
      >
        <UAlert
          v-if="guided.catalogError && !guided.catalogLoaded"
          data-guided-shipped-error
          class="col-span-full"
          color="error"
          variant="subtle"
          title="The original texts could not be read"
          :description="formatUiErrorText(guided.catalogError)"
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
              :loading="guided.catalogLoading"
              @click="guided.retryCatalog()"
            />
          </template>
        </UAlert>
        <GroupedFields v-slot="{ field: def }" :fields="guidedDefs" :wide="() => true">
          <ConfigField
            :form="form"
            :path="def.path"
            :label="def.label"
            :group-label="def.groupLabel"
            :help="def.help"
            :effective-summary="form.canResetField(def.path) ? 'Changed' : 'Original'"
            @reset="resetField(def.path)"
          >
            <ConfigFieldControl
              :form="form"
              :def="def"
              :disabled="!guided.catalogLoaded"
              :placeholder="guided.catalogLoading ? 'Loading the text...' : 'Empty: the original text is used'"
            />
          </ConfigField>
        </GroupedFields>
      </FormSection>

      <!-- New chats -->
      <FormSection
        title="New chats"
        :fields="3"
        heading-id="defaults-new-chats-heading"
        aria-labelledby="defaults-new-chats-heading"
        form
      >
        <ConfigField
          :form="form"
          :path="newTypeDef.path"
          :label="newTypeDef.label"
          :help="newTypeDef.help"
          :inline="isSimpleConfigControl(newTypeDef.control)"
          @reset="resetField(newTypeDef.path)"
        >
          <ConfigFieldControl :form="form" :def="newTypeDef" />
        </ConfigField>
        <div class="order-last max-w-2xl min-w-0">
          <ConfigField
            :form="form"
            :path="worldDef.path"
            :label="worldDef.label"
            :help="worldDef.help"
            :resettable="WORLD_PATHS.some((path) => form.canResetField(path))"
            :effective-summary="world.on ? worldSummary(world.triggers) : 'Off'"
            @reset="WORLD_PATHS.forEach(resetField)"
          >
            <WorldTurns
              :on="world.on"
              :triggers="world.triggers"
              :disabled="form.saving"
              @update:on="form.setField(WORLD_SETTINGS.on, $event)"
              @update:triggers="form.setField(WORLD_SETTINGS.triggers, $event)"
            />
          </ConfigField>
        </div>
        <ConfigField
          :form="form"
          :path="picturesDef.path"
          :label="picturesDef.label"
          :help="picturesDef.help"
          :inline="isSimpleConfigControl(picturesDef.control)"
          @reset="resetField(picturesDef.path)"
        >
          <ConfigFieldControl :form="form" :def="picturesDef" />
        </ConfigField>
        <ConfigField
          :form="form"
          :path="partyUserDef.path"
          :label="partyUserDef.label"
          :help="partyUserDef.help"
          :effective-summary="characterEffectiveSummary"
          @reset="resetField(partyUserDef.path)"
        >
          <USelectMenu
            :filter-fields="PICKER_FIELDS"
            :data-profile-input="partyUserDef.path"
            value-key="value"
            :model-value="characterSelected"
            :items="characterOptions"
            placeholder="None"
            :loading="charactersLoading"
            :disabled="charactersDisabled"
            class="w-full"
            @update:model-value="onCharacterSelect"
          >
            <template #item-description="{ item }"><CreatorsNotes :text="item.description" /></template>
          </USelectMenu>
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
      </FormSection>

      <!-- Reading aloud -->
      <FormSection
        title="Reading aloud"
        heading-id="defaults-speech-heading"
        aria-labelledby="defaults-speech-heading"
        form
      >
        <NewChatsNote />
        <ConfigField
          v-for="def in shownSpeechDefs"
          :key="def.path"
          :form="form"
          :path="def.path"
          :label="def.label"
          :group-label="def.groupLabel"
          :help="def.help"
          :inline="isSimpleConfigControl(def.control)"
          @reset="resetField(def.path)"
        >
          <VoiceField
            v-if="def.control === 'voice'"
            :data-profile-input="def.path"
            :connection-id="speechConnectionId"
            :model-value="storedText(def.path)"
            :placeholder="defaultText(def.path) ? `Default: ${defaultText(def.path)}` : 'Not set'"
            :disabled="form.saving"
            @update:model-value="(value) => form.setField(def.path, value || undefined)"
          />
          <ConfigFieldControl v-else :form="form" :def="def" />
        </ConfigField>
        <template v-if="byBrowser">
          <BrowserVoiceField
            owner="default"
            label="Browser voice"
            help="Reads aloud without a speech connection. Kept in this browser."
            placeholder="Browser's default"
          />
          <BrowserVoiceField
            owner="narrator"
            label="Browser narrator voice"
            help="Voice for text outside quotes. Kept in this browser."
            placeholder="Same as the speaker"
          />
        </template>
      </FormSection>

      <!-- Expressions -->
      <FormSection
        title="Expressions" closed
        heading-id="defaults-expressions-heading"
        aria-labelledby="defaults-expressions-heading"
        form
      >
        <NewChatsNote
          text="New chats start with this choice, and a chat you already have keeps its own. The words count for every chat."
        />
        <ConfigField
          v-for="def in expressionDefs"
          :key="def.path"
          :form="form"
          :path="def.path"
          :label="def.label"
          :group-label="def.groupLabel"
          :help="def.help"
          :inline="isSimpleConfigControl(def.control)"
          @reset="resetField(def.path)"
        >
          <ConfigFieldControl :form="form" :def="def" />
        </ConfigField>
      </FormSection>

      <!-- Prompt defaults -->
      <FormSection
        title="Prompt defaults" closed
        summary="Text the app itself adds to prompts"
        heading-id="defaults-prompts-heading"
        aria-labelledby="defaults-prompts-heading"
        form
      >
        <div
          v-for="group in promptGroups"
          :key="group.section"
          class="contents"
        >
          <h3 class="col-span-full m-0 text-sm font-semibold text-highlighted">{{ group.section }}</h3>
          <GroupedFields v-slot="{ field: def }" :fields="group.defs" :wide="(def) => !isSimpleConfigControl(def.control)">
            <ConfigField
              :form="form"
              :path="def.path"
              :label="def.label"
              :group-label="def.groupLabel"
              :help="def.help"
              :inline="isSimpleConfigControl(def.control)"
              @reset="resetField(def.path)"
            >
              <ConfigFieldControl
                :form="form"
                :def="def"
                :min="def.min"
                :max="def.max"
              />
              <p v-if="COT_PATHS.includes(def.path)" class="m-0 mt-1 text-xs text-muted">
                Taken out of the reply by the rule
                <ULink
                  data-cot-rule-link
                  :to="`/settings/regex?rule=${COT_RULE_ID}`"
                  :active="true"
                  class="underline"
                >{{ COT_RULE_ID }}</ULink>.
              </p>
            </ConfigField>
          </GroupedFields>
        </div>
      </FormSection>

      <!-- Advanced raw JSON -->
      <FormSection
        title="Advanced" closed
        heading-id="defaults-advanced-heading"
        aria-labelledby="defaults-advanced-heading"
        form
      >
        <AdvancedConfigJson :form="form" />
      </FormSection>
    </SettingsTabPanel>

    <template #footer>
      <FormFooter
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
    </template>
  </ConfigFormShell>
</template>
