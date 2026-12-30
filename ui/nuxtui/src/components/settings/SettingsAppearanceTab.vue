<script setup lang="ts">
// Settings > Appearance: every appearance value the Display menu leaves out,
// next to the two text sizes it shares with the menu. All apply at once in
// every open window; only the custom CSS waits for its button.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import ULink from '@nuxt/ui/components/Link.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import UToggleGroup from '@nuxt/ui/components/ToggleGroup.vue';
import { OWN_UI_GUIDE_URL } from '@/app/menus';
import TagMenuDialog from '@/components/library/TagMenuDialog.vue';
import MarkdownProse from '@/components/chat/MarkdownProse.vue';
import FieldGroup from '@/components/container/FieldGroup.vue';
import FormField from '@/components/container/FormField.vue';
import FormSection from '@/components/container/FormSection.vue';
import { icons } from '@/design/icons';
import { useAppearance } from '@/composables/use-appearance';
import {
  APP_SIZE,
  BACKGROUND_OPACITY,
  CHAT_SIZE,
  CORNERS,
  CUSTOM_CSS_MAX,
  DEFAULT_APPEARANCE,
  DENSITIES,
  FONTS,
  LINE_HEIGHTS,
  PARAGRAPH_GAPS,
  PICTURE_SIDES,
  PICTURE_SIDE_LENGTH,
  PICTURE_SIZES,
  TEXT_COLORS,
} from '@/shared/appearance';
import type { Appearance, FontChoice, PictureSide, TextColor } from '@/shared/appearance';
import { useUiStateStore } from '@/stores';
import InterfaceChoice from './InterfaceChoice.vue';
import SavedLooks from './SavedLooks.vue';
import SettingsTabPanel from './SettingsTabPanel.vue';
import SizeField from './SizeField.vue';

const SAMPLE = `The rain has not let up since noon. *She shakes the water from her coat and looks around the taproom.*

"You are late," she says. "I was about to order without you."`;

const uiState = useUiStateStore();
const { appearance, set, changed, reset, setCustomCss, saveError } = useAppearance();

const PICTURES = [
  'chatAvatars',
  'pictureSide',
  'pictureSize',
  'pictureWidth',
  'pictureHeight',
  'backgrounds',
  'backgroundOpacity',
  'backgroundMax',
] as const satisfies readonly (keyof Appearance)[];
const TEXT = (Object.keys(DEFAULT_APPEARANCE) as (keyof Appearance)[]).filter(
  (key) => !(PICTURES as readonly string[]).includes(key),
);
const pictureSummary = computed(() => {
  const { chatAvatars, pictureSide, backgrounds } = appearance.value;
  const place = PICTURE_SIDES.find((side) => side.value === pictureSide)?.label;
  return `Beside names: ${chatAvatars ? 'on' : 'off'}, in a turn: ${place}, behind the messages: ${backgrounds ? 'on' : 'off'}`;
});

type ChoiceKey = 'chatLine' | 'chatGap' | 'pictureSize' | 'density' | 'corners';
const items = <T extends { label: string }>(options: readonly T[]): T[] => [...options];
const appFonts = items(FONTS);
const chatFonts = FONTS.map((font) =>
  font.value === 'system' ? { ...font, label: 'Same as the app' } : { ...font },
);

// A toggle group sends nothing when the chosen one is pressed again.
function choose(key: ChoiceKey, value: unknown): void {
  if (typeof value === 'number') void set(key, value);
}
function chooseSide(value: unknown): void {
  if (value) void set('pictureSide', value as PictureSide);
}
const chooseFont = (key: 'chatFont' | 'appFont', value: unknown): void =>
  void set(key, value as FontChoice);
const chooseColor = (key: 'speech' | 'action', value: unknown): void =>
  void set(key, value as TextColor);

const choosingTags = ref(false);

const css = ref(uiState.prefs.customCss);
const cssChanged = computed(() => css.value !== uiState.prefs.customCss);
// Follows a change from another window unless this text has edits of its own.
watch(
  () => uiState.prefs.customCss,
  (next, before) => {
    if (css.value === before) css.value = next;
  },
);
function removeCss(): void {
  css.value = '';
  void setCustomCss('');
}
</script>

<template>
  <SettingsTabPanel sections="appearance" data-settings-appearance>
    <UAlert
      v-if="saveError"
      data-appearance-error
      color="error"
      variant="subtle"
      :title="saveError"
      role="alert"
    />
    <InterfaceChoice />
    <SavedLooks />
    <FormSection title="Text and spacing" data-appearance-text>
      <div class="flex flex-col gap-3">
        <div
          class="max-w-3xl rounded-md border border-default bg-default p-3"
          role="group"
          aria-label="Example message"
          data-appearance-sample
        >
          <MarkdownProse :text="SAMPLE" />
        </div>

        <div class="flex flex-wrap items-start gap-3">
          <FieldGroup title="Chat" :fields="6" cell="line">
            <FormField label="Text size" name="chat-size" help="Messages and the message box.">
              <SizeField
                label="Chat text size"
                :range="CHAT_SIZE"
                :fallback="DEFAULT_APPEARANCE.chatSize"
                :model-value="appearance.chatSize"
                @update:model-value="(value) => set('chatSize', value)"
              />
            </FormField>
            <FormField label="Font" name="chat-font" help="An installed font has to be on every device you use; without it the device shows its own.">
              <div class="flex flex-col gap-2">
                <USelect
                  :items="chatFonts"
                  :model-value="appearance.chatFont"
                  aria-label="Chat font"
                  class="w-full"
                  data-chat-font
                  @update:model-value="(value) => chooseFont('chatFont', value)"
                />
                <UInput
                  v-if="appearance.chatFont === 'other'"
                  :model-value="appearance.chatFontName"
                  placeholder="Name, such as Verdana"
                  aria-label="Name of the chat font"
                  class="w-full"
                  data-chat-font-name
                  @update:model-value="(value) => set('chatFontName', String(value))"
                />
              </div>
            </FormField>
            <FormField label="Line height" name="chat-line">
              <UToggleGroup
                :items="items(LINE_HEIGHTS)"
                :model-value="appearance.chatLine"
                aria-label="Line height"
                variant="outline"
                size="sm"
                class="flex-wrap"
                :ui="{ item: 'touch-target' }"
                data-chat-line
                @update:model-value="(value: unknown) => choose('chatLine', value)"
              />
            </FormField>
            <FormField label="Space between paragraphs" name="chat-gap">
              <UToggleGroup
                :items="items(PARAGRAPH_GAPS)"
                :model-value="appearance.chatGap"
                aria-label="Space between paragraphs"
                variant="outline"
                size="sm"
                class="flex-wrap"
                :ui="{ item: 'touch-target' }"
                data-chat-gap
                @update:model-value="(value: unknown) => choose('chatGap', value)"
              />
            </FormField>
            <FormField label="Color of speech" name="chat-speech" help="Text in quotation marks. The colors change with the look and stay readable in light and dark.">
              <USelect
                :items="items(TEXT_COLORS)"
                :model-value="appearance.speech"
                aria-label="Color of speech"
                class="w-full"
                data-chat-speech
                @update:model-value="(value) => chooseColor('speech', value)"
              />
            </FormField>
            <FormField label="Color of actions" name="chat-action" help="Text between asterisks, *like this*.">
              <USelect
                :items="items(TEXT_COLORS)"
                :model-value="appearance.action"
                aria-label="Color of actions"
                class="w-full"
                data-chat-action
                @update:model-value="(value) => chooseColor('action', value)"
              />
            </FormField>
          </FieldGroup>

          <FieldGroup title="App" :fields="4" cell="line">
            <FormField label="Text size" name="app-size" help="Everything except messages. Buttons, fields and spacing grow along.">
              <SizeField
                label="App text size"
                :range="APP_SIZE"
                :fallback="DEFAULT_APPEARANCE.appSize"
                :model-value="appearance.appSize"
                @update:model-value="(value) => set('appSize', value)"
              />
            </FormField>
            <FormField label="Font" name="app-font">
              <div class="flex flex-col gap-2">
                <USelect
                  :items="appFonts"
                  :model-value="appearance.appFont"
                  aria-label="App font"
                  class="w-full"
                  data-app-font
                  @update:model-value="(value) => chooseFont('appFont', value)"
                />
                <UInput
                  v-if="appearance.appFont === 'other'"
                  :model-value="appearance.appFontName"
                  placeholder="Name, such as Verdana"
                  aria-label="Name of the app font"
                  class="w-full"
                  data-app-font-name
                  @update:model-value="(value) => set('appFontName', String(value))"
                />
              </div>
            </FormField>
            <FormField label="Spacing" name="density">
              <UToggleGroup
                :items="items(DENSITIES)"
                :model-value="appearance.density"
                aria-label="Spacing"
                variant="outline"
                size="sm"
                class="flex-wrap"
                :ui="{ item: 'touch-target' }"
                data-density
                @update:model-value="(value: unknown) => choose('density', value)"
              />
            </FormField>
            <FormField label="Corners" name="corners">
              <UToggleGroup
                :items="items(CORNERS)"
                :model-value="appearance.corners"
                aria-label="Corners"
                variant="outline"
                size="sm"
                class="flex-wrap"
                :ui="{ item: 'touch-target' }"
                data-corners
                @update:model-value="(value: unknown) => choose('corners', value)"
              />
            </FormField>
          </FieldGroup>
        </div>

        <div class="flex flex-wrap items-center gap-3">
          <UButton
            v-if="changed(TEXT)"
            label="Reset text and spacing"
            :icon="icons.rotateCcw"
            type="button"
            color="neutral"
            variant="outline"
            size="sm"
            class="touch-target"
            data-appearance-reset
            @click="reset(TEXT)"
          />
          <p class="m-0 text-xs text-muted">
            Kept for this account and applied in every open window. Light, dark and the colors are in
            the Display menu in the top bar.
          </p>
        </div>
      </div>
    </FormSection>

    <FormSection title="Pictures" closed :summary="pictureSummary" data-appearance-pictures>
      <div class="flex flex-col gap-3">
        <div class="flex flex-wrap items-stretch gap-3">
          <FieldGroup title="Portraits" :fields="1" cell="line">
            <FormField label="Pictures beside names" name="chat-avatars" help="The first picture of a character's or universe's gallery, or initials without one.">
              <USwitch
                :model-value="appearance.chatAvatars"
                aria-label="Pictures beside names"
                data-chat-avatars
                @update:model-value="(value) => set('chatAvatars', value === true)"
              />
            </FormField>
          </FieldGroup>

          <FieldGroup title="In a turn" :fields="appearance.pictureSize === 0 ? 4 : 2" cell="line">
            <FormField label="Place" name="picture-side" help="Left or right puts them beside the reply, where they stay in view while you scroll through a long one. Where the messages are narrow, as on a phone, they go under it.">
              <UToggleGroup
                :items="items(PICTURE_SIDES)"
                :model-value="appearance.pictureSide"
                aria-label="Place of pictures in a turn"
                variant="outline"
                size="sm"
                class="flex-wrap"
                :ui="{ item: 'touch-target' }"
                data-picture-side
                @update:model-value="chooseSide"
              />
            </FormField>
            <FormField label="Size" name="picture-size" help="The most a picture takes. It keeps its proportions, is never wider than the messages, and beside a reply takes less than half of the width. A click shows it in full.">
              <UToggleGroup
                :items="items(PICTURE_SIZES)"
                :model-value="appearance.pictureSize"
                aria-label="Size of pictures in a turn"
                variant="outline"
                size="sm"
                class="flex-wrap"
                :ui="{ item: 'touch-target' }"
                data-picture-size
                @update:model-value="(value: unknown) => choose('pictureSize', value)"
              />
            </FormField>
            <template v-if="appearance.pictureSize === 0">
              <FormField label="Greatest width" name="picture-width">
                <SizeField
                  label="Greatest width of pictures"
                  :step="20"
                  :range="PICTURE_SIDE_LENGTH"
                  :fallback="DEFAULT_APPEARANCE.pictureWidth"
                  :model-value="appearance.pictureWidth"
                  @update:model-value="(value) => set('pictureWidth', value)"
                />
              </FormField>
              <FormField label="Greatest height" name="picture-height">
                <SizeField
                  label="Greatest height of pictures"
                  :step="20"
                  :range="PICTURE_SIDE_LENGTH"
                  :fallback="DEFAULT_APPEARANCE.pictureHeight"
                  :model-value="appearance.pictureHeight"
                  @update:model-value="(value) => set('pictureHeight', value)"
                />
              </FormField>
            </template>
          </FieldGroup>

          <FieldGroup title="Backgrounds" :fields="appearance.backgrounds ? 3 : 1" cell="line">
            <FormField label="Pictures behind the messages" name="chat-backgrounds" help="A card's rules, or you with /background and /scene, choose the picture. Under text only a little of it shows through.">
              <USwitch
                :model-value="appearance.backgrounds"
                aria-label="Pictures behind the messages"
                data-chat-backgrounds
                @update:model-value="(value) => set('backgrounds', value === true)"
              />
            </FormField>
            <template v-if="appearance.backgrounds">
              <FormField label="Opacity" name="background-opacity" help="For a picture that brings no opacity of its own.">
                <SizeField
                  label="Background opacity"
                  unit="%"
                  :step="5"
                  :range="BACKGROUND_OPACITY"
                  :fallback="DEFAULT_APPEARANCE.backgroundOpacity"
                  :model-value="appearance.backgroundOpacity"
                  @update:model-value="(value) => set('backgroundOpacity', value)"
                />
              </FormField>
              <FormField label="Highest opacity" name="background-max" help="No card or command goes above it.">
                <SizeField
                  label="Highest background opacity"
                  unit="%"
                  :step="5"
                  :range="BACKGROUND_OPACITY"
                  :fallback="DEFAULT_APPEARANCE.backgroundMax"
                  :model-value="appearance.backgroundMax"
                  @update:model-value="(value) => set('backgroundMax', value)"
                />
              </FormField>
            </template>
          </FieldGroup>
        </div>
        <UButton
          v-if="changed(PICTURES)"
          label="Reset pictures"
          :icon="icons.rotateCcw"
          type="button"
          color="neutral"
          variant="outline"
          size="sm"
          class="touch-target self-start"
          data-pictures-reset
          @click="reset(PICTURES)"
        />
      </div>
    </FormSection>

    <FormSection title="Tags" closed summary="Which tags the Tags menu offers" data-appearance-tags>
      <UButton
        label="Choose tags..."
        type="button"
        color="neutral"
        variant="outline"
        size="sm"
        class="touch-target"
        data-appearance-choose-tags
        @click="choosingTags = true"
      />
      <TagMenuDialog v-model:open="choosingTags" />
    </FormSection>

    <FormSection title="Custom CSS" closed data-appearance-css>
      <FormField
        label="Your own style rules"
        name="custom-css"
        help="Applied after the app's own rules, in every window."
        note="If a rule hides something you need, open the app with ?custom-css=off at the end of the address and remove it here."
      >
        <UTextarea
          v-model="css"
          :rows="6"
          :maxlength="CUSTOM_CSS_MAX"
          autoresize
          :maxrows="20"
          spellcheck="false"
          class="w-full"
          :ui="{ base: 'font-mono' }"
          data-custom-css
        />
      </FormField>
      <div class="mt-3 flex flex-wrap gap-2">
        <UButton
          label="Apply"
          type="button"
          size="sm"
          class="touch-target"
          :disabled="!cssChanged"
          data-custom-css-apply
          @click="setCustomCss(css)"
        />
        <UButton
          v-if="uiState.prefs.customCss"
          label="Remove"
          type="button"
          color="neutral"
          variant="outline"
          size="sm"
          class="touch-target"
          data-custom-css-remove
          @click="removeCss"
        />
      </div>
      <p class="mt-3 mb-0 text-xs text-muted">
        To change more than CSS can, make a copy of the whole interface and change that:
        <ULink :href="OWN_UI_GUIDE_URL" target="_blank" rel="noopener" class="underline" data-own-ui-guide>how to make your own interface</ULink>.
      </p>
    </FormSection>
  </SettingsTabPanel>
</template>
