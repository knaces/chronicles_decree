<script setup lang="ts">
// Settings > New chats: what a new chat starts with besides its connections
// (Connections > Defaults), picture settings (Connections > Images) and what
// fills the prompt (Settings > Scroll).
import { computed, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import { formatUiErrorText } from '@/shared/errors';
import ConfigField from '@/components/config-form/ConfigField.vue';
import ConfigFieldControl from '@/components/config-form/ConfigFieldControl.vue';
import NewChatsNote from '@/components/config-form/NewChatsNote.vue';
import ConfigFormShell from '@/components/config-form/ConfigFormShell.vue';
import {
  appendMissingOptionIds,
  isSimpleConfigControl,
  normalizeStringListSelection,
  readStringRefList,
} from '@/components/config-form/config-form-helpers';
import AdvancedConfigJson from './AdvancedConfigJson.vue';
import CreatorsNotes from '@/components/container/CreatorsNotes.vue';
import FormFooter from '@/components/container/FormFooter.vue';
import FormSection from '@/components/container/FormSection.vue';
import WorldTurns from '@/components/panels/WorldTurns.vue';
import { worldSummary, worldTriggerErrors, worldTurnsOf } from '@/components/panels/party-helpers';
import BrowserVoiceField from '@/components/speech/BrowserVoiceField.vue';
import VoiceField from '@/components/speech/VoiceField.vue';
import {
  NEW_CHATS_EXPRESSION_SECTIONS,
  NEW_CHATS_MUSIC_SECTIONS,
  NEW_CHATS_SPEECH_SECTIONS,
  PARTY_USER_INHERIT_VALUE,
  characterOptionLabel,
  lorebookOptionLabel,
  profileFieldDef,
  profileSectionGroups,
  promptbookOptionLabel,
} from '@/composables/profile-form-helpers';
import { useProfileConfigForm } from '@/composables/use-profile-config-form';
import { useShippedLorebooks } from '@/composables/shipped-lorebooks';
import { useVoiceSource } from '@/composables/use-voice-source';
import { creatorsNotes, PICKER_FIELDS } from '@/shared/entities';
import { PARTY_SETTINGS, WORLD_SETTINGS } from '@/shared/party-run';
import { useCollectionsStore } from '@/stores';
import type { ProfileFieldDef } from '@/stores';
import { MUSIC_LIMIT_KEYS } from '@/shared/music';
import CategoryPicker from '@/components/library/CategoryPicker.vue';
import SettingsTabPanel from './SettingsTabPanel.vue';

const form = useProfileConfigForm('new-chats');
const collections = useCollectionsStore();

const promptbookDef = profileFieldDef('prompting.promptbook') as ProfileFieldDef;
const lorebookDef = profileFieldDef('prompting.lorebook') as ProfileFieldDef;
const newTypeDef = profileFieldDef('chat.new_type') as ProfileFieldDef;
const picturesDef = profileFieldDef('chat.internet_pictures') as ProfileFieldDef;
const speedDef = profileFieldDef(PARTY_SETTINGS.readingSpeed) as ProfileFieldDef;
const worldDef = profileFieldDef(WORLD_SETTINGS.on) as ProfileFieldDef;
const partyUserDef = profileFieldDef('party.user_character_id') as ProfileFieldDef;

const speechDefs = profileSectionGroups('new-chats', NEW_CHATS_SPEECH_SECTIONS).flatMap(
  (group) => group.defs,
);
const musicDefs = profileSectionGroups('new-chats', NEW_CHATS_MUSIC_SECTIONS).flatMap(
  (group) => group.defs,
);
/** The limits count only where the story has tracks made. */
const shownMusicDefs = computed(() =>
  musicDefs.filter(
    (def) => !(MUSIC_LIMIT_KEYS as readonly string[]).includes(def.path) || defaultText('music.mode') === 'create' || storedText('music.mode') === 'create',
  ),
);
const expressionDefs = profileSectionGroups('new-chats', NEW_CHATS_EXPRESSION_SECTIONS).flatMap(
  (group) => group.defs,
);

function storedText(path: string): string {
  const value = form.leafValue(path);
  return typeof value === 'string' ? value : '';
}

function defaultText(path: string): string {
  const value = form.effectiveValue(path);
  return typeof value === 'string' ? value : '';
}

/** Chosen on another page, so only what is saved counts. */
const speechConnectionId = computed(() => defaultText('speech.connection_id'));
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

const shipped = useShippedLorebooks();
const lorebookSelected = computed(() => readStringRefList(form.leafValue(lorebookDef.path)));
const lorebookOptions = computed(() => {
  const items = collections.lorebooks.map((book) => ({
    label: lorebookOptionLabel(book),
    value: book.id,
    description: creatorsNotes(book),
  }));
  appendMissingOptionIds(items, lorebookSelected.value);
  return shipped.withShipped(items);
});
async function onLorebooksUpdate(value: unknown): Promise<void> {
  const picked = normalizeStringListSelection(value) ?? [];
  const ids = await Promise.all(picked.map(shipped.take));
  onRefsUpdate(lorebookDef.path, ids.filter(Boolean));
}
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

function retryCharacters(): void {
  void collections.refresh('characters');
}
</script>

<template>
  <ConfigFormShell
    tab="new-chats"
    :loading="form.loading"
    :load-error="form.loadError"
    :refreshing="form.refreshing"
    :stale="form.stale"
    :refresh-error="form.refreshError"
    @refresh="form.refresh()"
    @retry="form.retryLoad()"
  >
    <SettingsTabPanel data-profile-body>
      <NewChatsNote text="New chats start with these. A chat you already have keeps its own. Lore limits, recall and example messages are in Scroll." />
      <!-- Start of a chat -->
      <FormSection
        title="Start of a chat"
        :fields="4"
        heading-id="new-chats-new-chats-heading"
        aria-labelledby="new-chats-new-chats-heading"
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
        <ConfigField
          :form="form"
          :path="speedDef.path"
          :label="speedDef.label"
          :help="speedDef.help"
          :inline="isSimpleConfigControl(speedDef.control)"
          @reset="resetField(speedDef.path)"
        >
          <ConfigFieldControl :form="form" :def="speedDef" />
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

      <!-- Promptbook and lorebooks -->
      <FormSection
        title="Promptbook and lorebooks"
        :fields="2"
        heading-id="new-chats-attachments-heading"
        aria-labelledby="new-chats-attachments-heading"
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
            @update:open="$event && shipped.load()"
            @update:model-value="onLorebooksUpdate"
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

      <!-- Reading aloud -->
      <FormSection
        title="Reading aloud"
        heading-id="new-chats-speech-heading"
        aria-labelledby="new-chats-speech-heading"
        form
      >
        <NewChatsNote
          text="The speech service is chosen in Connections > Defaults."
        />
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

      <!-- Music -->
      <FormSection
        title="Music" closed
        heading-id="new-chats-music-heading"
        aria-labelledby="new-chats-music-heading"
        form
      >
        <NewChatsNote text="Your tracks are in Library > Music. What makes new ones is chosen in Connections > Defaults." />
        <ConfigField
          v-for="def in shownMusicDefs"
          :key="def.path"
          :form="form"
          :path="def.path"
          :label="def.label"
          :group-label="def.groupLabel"
          :help="def.help"
          :inline="isSimpleConfigControl(def.control)"
          @reset="resetField(def.path)"
        >
          <CategoryPicker
            v-if="def.control === 'music-categories'"
            bare
            :label="def.label"
            :help="def.help ?? ''"
            :model-value="readStringRefList(form.effectiveValue(def.path))"
            :disabled="form.saving"
            :data-profile-input="def.path"
            @update:model-value="(value) => onRefsUpdate(def.path, value)"
          />
          <ConfigFieldControl v-else :form="form" :def="def" />
        </ConfigField>
      </FormSection>

      <!-- Expressions -->
      <FormSection
        title="Expressions" closed
        heading-id="new-chats-expressions-heading"
        aria-labelledby="new-chats-expressions-heading"
        form
      >
        <NewChatsNote
          text="The keywords count for every chat, also those you already have."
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

      <!-- Advanced raw JSON -->
      <FormSection
        title="Advanced" closed
        heading-id="new-chats-advanced-heading"
        aria-labelledby="new-chats-advanced-heading"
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
        save-label="Save new chat settings"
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
