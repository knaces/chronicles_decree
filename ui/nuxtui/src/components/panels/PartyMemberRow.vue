<script setup lang="ts">
// One LLM member of the party. The row says when they reply or what they are
// doing now, and holds Reply now and the mute switch, which work at once; its
// sections hold the settings, which wait for Save. Edits the draft in place.
import { computed, nextTick, ref } from 'vue';
import { useToast } from '@nuxt/ui/composables/useToast';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import DragGrip from '@/components/container/DragGrip.vue';
import type { DragOrder } from '@/composables/use-drag-order';
import CreatorsNotes from '@/components/container/CreatorsNotes.vue';
import { PICKER_FIELDS } from '@/shared/entities';
import FormField from '@/components/container/FormField.vue';
import FormSection from '@/components/container/FormSection.vue';
import WithHelp from '@/components/container/WithHelp.vue';
import type { Sheet } from '@/contracts/wire.generated';
import { icons } from '@/design/icons';
import { useAfterMenu } from '@/composables/use-after-menu';
import { useCollectionsStore, useSettingsStore } from '@/stores';
import type { PartyMemberActivity } from '@/stores/chat-core';
import CardPictureDialog from '@/components/library/CardPictureDialog.vue';
import { characterDraftValueFromSheet, characterPictureCard } from '@/components/library/editors/editor-helpers';
import MemberNotes from './MemberNotes.vue';
import PartyRow from './PartyRow.vue';
import PartyTriggers from './PartyTriggers.vue';
import {
  PARTY_TRIGGER_MODE_OPTIONS,
  characterSelectItems,
  characterSelectValue,
  characterValueFromSelect,
  connectionSelectItems,
  connectionSelectValue,
  connectionValueFromSelect,
  memberRepliesWhen,
} from './party-helpers';
import type { PartyDraftMember } from './party-helpers';

const props = defineProps<{
  member: PartyDraftMember;
  name: string;
  character?: Sheet | undefined;
  errors: Record<string, string>;
  activity?: PartyMemberActivity | undefined;
  canAsk: boolean;
  askBlockedReason: string;
  order: DragOrder;
  /** Everyone speaks when it is their turn: no triggers, only the mute switch. */
  partyChat?: boolean;
  /** Party chat: the place in the turn order and why. */
  inLine?: string;
}>();
const emit = defineEmits<{
  ask: [];
  stop: [];
  /** A change that is saved at once. */
  now: [change: Partial<Pick<PartyDraftMember, 'enabled' | 'present'>>];
  remove: [];
}>();

const settings = useSettingsStore();
const collections = useCollectionsStore();

const when = computed(() => (props.partyChat ? props.inLine || 'Takes part' : memberRepliesWhen(props.member)));
const busy = computed(() => props.activity?.state === 'writing' || props.activity?.state === 'waiting');
const status = computed(() => {
  switch (props.activity?.state) {
    case 'writing':
      return 'Writing';
    case 'waiting':
      return 'Waiting to write';
    case 'silent':
      return 'Had nothing to say';
    case 'failed':
      return 'Reply failed';
    default:
      return '';
  }
});

const row = ref<InstanceType<typeof PartyRow> | null>(null);
const whenSection = ref<InstanceType<typeof FormSection> | null>(null);
const connectionSection = ref<InstanceType<typeof FormSection> | null>(null);
const memberNotes = ref<InstanceType<typeof MemberNotes> | null>(null);
const instructionSection = ref<InstanceType<typeof FormSection> | null>(null);

async function openSection(section: InstanceType<typeof FormSection> | null): Promise<void> {
  row.value?.show();
  section?.show();
  await nextTick();
  (section?.$el as HTMLElement | undefined)?.scrollIntoView?.({ block: 'nearest' });
}

const { afterMenu, onCloseAutoFocus } = useAfterMenu();
function addNote(): void {
  row.value?.show();
  memberNotes.value?.add();
}

const connectionItems = (blank: string, id: string) =>
  connectionSelectItems(settings.chatConnections, blank, id);
const connectionName = (id: string): string =>
  connectionItems('', id).find((item) => item.value === id)?.label ?? id;
const connectionSummary = computed(() => {
  const own = props.member.overrides.responseConnectionId || props.member.connectionId;
  const reactions = props.member.overrides.generationConnectionId;
  if (!own && !reactions) return 'Same as the party';
  return [own && connectionName(own), reactions && `reactions: ${connectionName(reactions)}`].filter(Boolean).join('; ');
});

const toast = useToast();
const pictureDialog = ref<InstanceType<typeof CardPictureDialog> | null>(null);
const pictureWanted = ref(false);
async function openPicture(): Promise<void> {
  pictureWanted.value = true;
  await nextTick();
  pictureDialog.value?.open();
}
function onPictureSent(): void {
  toast.add({ title: `Making a picture of ${props.name}`, description: 'It goes to the gallery of the character.' });
}

const menu = computed<DropdownMenuItem[][]>(() => [
  [
    ...(props.member.characterId ? [{ label: 'Add note', icon: icons.star, onSelect: afterMenu(addNote) }] : []),
    ...(props.partyChat
      ? []
      : [{ label: 'When they reply', icon: icons.clock, onSelect: () => void openSection(whenSection.value) }]),
    { label: 'Connection', icon: icons.plug, onSelect: () => void openSection(connectionSection.value) },
    { label: 'Extra instructions', icon: icons.pencil, onSelect: () => void openSection(instructionSection.value) },
    ...(props.character ? [{ label: 'Generate picture', icon: icons.image, onSelect: () => void openPicture() }] : []),
  ],
  [{ label: 'Remove', icon: icons.trash, color: 'error', onSelect: () => emit('remove') }],
]);
</script>

<template>
  <PartyRow
    ref="row"
    data-party-member
    v-bind="props.order.item(props.member.key)"
    :data-member-id="props.member.id"
    :data-member-key="props.member.key"
    :name="props.name"
    :character="props.character"
  >
    <template #leading>
      <DragGrip :id="props.member.key" :order="props.order" :label="props.name" />
    </template>
    <template #line>
      <span
        v-if="status"
        data-party-member-status
        :data-state="props.activity?.state"
        role="status"
        class="flex min-w-0 items-center gap-1 text-meta"
        :class="props.activity?.state === 'failed' ? 'text-error' : busy ? 'text-primary' : 'text-muted'"
        :title="props.activity?.message || status"
      >
        <UIcon
          v-if="busy"
          :name="props.activity?.state === 'writing' ? icons.loading : icons.clock"
          class="size-3.5 shrink-0"
          :class="props.activity?.state === 'writing' && 'motion-safe:animate-spin'"
          aria-hidden="true"
        />
        <span class="line-clamp-2 wrap-anywhere">{{ status }}</span>
      </span>
      <UButton
        v-else-if="!props.partyChat && props.member.enabled && props.member.triggerMode === 'sticky' && props.member.present"
        data-party-member-leave
        label="In the scene"
        :trailing-icon="icons.close"
        size="xs"
        color="neutral"
        variant="link"
        class="hit-target self-start p-0"
        :aria-label="`Send ${props.name} out of the scene`"
        :title="`Replies every turn while in the scene. Send ${props.name} out`"
        @click="emit('now', { present: false })"
      />
      <span
        v-else-if="props.partyChat"
        data-party-member-when
        class="text-meta"
        :class="props.member.enabled && props.inLine?.startsWith('Next') ? 'text-primary' : 'text-muted'"
      >
        {{ props.member.enabled ? when : 'Muted' }}
      </span>
      <button
        v-else
        type="button"
        data-party-member-when
        class="min-w-0 cursor-pointer line-clamp-2 wrap-anywhere rounded-sm text-left text-meta text-muted hover:text-default hover:underline focus-visible:outline-2 focus-visible:outline-primary"
        :title="`${props.member.enabled ? when : `Muted. Would reply: ${when}`}. Change when they reply`"
        @click="openSection(whenSection)"
      >
        {{ props.member.enabled ? when : 'Muted' }}
      </button>
    </template>

    <template #actions>
      <USwitch
        data-party-member-enabled
        size="sm"
        :aria-label="`${props.name} replies automatically`"
        :title="props.member.enabled ? 'Replies automatically. Turn off to mute' : 'Muted: replies only when you ask'"
        :checked-icon="icons.readAloud"
        :unchecked-icon="icons.stopReading"
        :model-value="props.member.enabled"
        @update:model-value="emit('now', { enabled: $event === true })"
      />
      <UButton
        v-if="busy && props.activity?.alone"
        data-party-member-stop
        :icon="icons.stop"
        color="error"
        variant="soft"
        square
        size="sm"
        class="touch-target touch-square justify-center"
        :aria-label="`Stop ${props.name}`"
        title="Stop"
        @click="emit('stop')"
      />
      <UButton
        v-else
        data-party-member-ask
        :icon="icons.messageSquare"
        color="primary"
        variant="soft"
        square
        size="sm"
        class="touch-target touch-square justify-center"
        :disabled="!props.canAsk || !props.member.id"
        :aria-label="`Reply now: ${props.name}`"
        :title="!props.member.id ? 'Save the party first' : props.askBlockedReason || 'Reply now, muted or not'"
        @click="emit('ask')"
      />
      <UDropdownMenu :items="menu" :content="{ align: 'end', onCloseAutoFocus }">
        <UButton
          data-party-member-menu
          :icon="icons.ellipsis"
          color="neutral"
          variant="ghost"
          square
          size="sm"
          class="touch-target touch-square justify-center"
          :aria-label="`More for ${props.name}`"
          title="Notes, connection, instructions, move or remove"
        />
      </UDropdownMenu>
    </template>

    <FormSection v-if="!props.partyChat" ref="whenSection" title="When they reply" row closed :summary="when" body-class="flex min-w-0 flex-col gap-3">
      <PartyTriggers :member="props.member" :name="props.name" :errors="props.errors" />
      <FormField
        label="When triggered"
        help="Reply once: they answer that turn. Join and stay: from then on they answer every turn, until the story or you send them out of the scene."
        :name="`party-member-${props.member.key}-trigger-mode`"
      >
        <USelect
          data-party-member-trigger-mode
          :items="PARTY_TRIGGER_MODE_OPTIONS"
          :model-value="props.member.triggerMode"
          class="w-full"
          @update:model-value="props.member.triggerMode = $event === 'sticky' ? 'sticky' : 'normal'"
        />
      </FormField>
      <WithHelp v-if="props.member.triggerMode === 'sticky'" label="In the scene" text="They reply every turn until they leave the scene.">
        <USwitch
          data-party-member-present
          label="In the scene"
          :model-value="props.member.present"
          @update:model-value="emit('now', { present: $event === true })"
        />
      </WithHelp>
    </FormSection>

    <MemberNotes v-if="props.member.characterId" ref="memberNotes" :character-id="props.member.characterId" :name="props.name" />

    <FormSection title="Character" row closed :summary="props.character?.display_name || 'None'" body-class="flex min-w-0 flex-col gap-3">
      <FormField label="Character" help="The character sheet this member plays. The AI gets its description." :name="`party-member-${props.member.key}-character`">
        <USelectMenu
          :filter-fields="PICKER_FIELDS"
          data-party-member-character
          value-key="value"
          :items="characterSelectItems(collections.characters, 'No character', props.member.characterId)"
          :model-value="characterSelectValue(props.member.characterId)"
          :loading="collections.loading.characters && !collections.loaded.characters"
          class="w-full"
          @update:model-value="props.member.characterId = characterValueFromSelect($event)"
        >
          <template #item-description="{ item }"><CreatorsNotes :text="item.description" /></template>
        </USelectMenu>
      </FormField>
      <FormField label="Name" help="What the story calls them. Empty takes the character's name." :name="`party-member-${props.member.key}-name`">
        <UInput
          data-party-member-name
          :model-value="props.member.name"
          placeholder="Member name"
          class="w-full"
          @update:model-value="props.member.name = String($event ?? '')"
        />
      </FormField>
    </FormSection>

    <FormSection ref="connectionSection" title="Connection" row closed :summary="connectionSummary" body-class="flex min-w-0 flex-col gap-3">
      <FormField
        label="Model"
        help="Writes what they say, and the world's reaction to them alone unless you pick another below."
        :name="`party-member-${props.member.key}-connection`"
        :error="props.errors[`members.${props.member.key}.connectionId`]"
      >
        <USelectMenu
          data-party-member-connection
          value-key="value"
          :items="connectionItems('Same as the party', props.member.connectionId)"
          :model-value="connectionSelectValue(props.member.connectionId)"
          :loading="settings.loading && !settings.loaded"
          class="w-full"
          @update:model-value="props.member.connectionId = connectionValueFromSelect($event)"
        />
      </FormField>
      <!-- Goes before the model above; only a party that already has it shows it. -->
      <FormField
        v-if="props.member.overrides.responseConnectionId"
        label="Model for their replies only"
        help="Set earlier and goes before the one above. Pick None to drop it."
        :name="`party-member-${props.member.key}-override-response`"
        :error="props.errors[`members.${props.member.key}.overrides.responseConnectionId`]"
      >
        <USelectMenu
          data-party-override-response
          value-key="value"
          :items="connectionItems('None', props.member.overrides.responseConnectionId)"
          :model-value="connectionSelectValue(props.member.overrides.responseConnectionId)"
          class="w-full"
          @update:model-value="props.member.overrides.responseConnectionId = connectionValueFromSelect($event)"
        />
      </FormField>
      <FormField
        v-if="!props.partyChat"
        label="Model for reactions to them"
        help="Used when the world reacts to each member on its own."
        :name="`party-member-${props.member.key}-override-generation`"
        :error="props.errors[`members.${props.member.key}.overrides.generationConnectionId`]"
      >
        <USelectMenu
          data-party-override-generation
          value-key="value"
          :items="connectionItems('Same as above', props.member.overrides.generationConnectionId)"
          :model-value="connectionSelectValue(props.member.overrides.generationConnectionId)"
          :loading="settings.loading && !settings.loaded"
          class="w-full"
          @update:model-value="props.member.overrides.generationConnectionId = connectionValueFromSelect($event)"
        />
      </FormField>
    </FormSection>

    <FormSection ref="instructionSection" title="Extra instructions" row closed :summary="props.member.overrides.instructionAppend.trim() || 'None'">
      <UTextarea
        data-party-override-instruction
        :model-value="props.member.overrides.instructionAppend"
        :rows="3"
        :aria-label="`Extra instructions for ${props.name}`"
        placeholder="Added to the party instructions, for this member only"
        class="w-full"
        @update:model-value="props.member.overrides.instructionAppend = String($event ?? '')"
      />
    </FormSection>
    <CardPictureDialog
      v-if="props.character && pictureWanted"
      ref="pictureDialog"
      entity-kind="character"
      :entity-id="props.character.id"
      :card="() => characterPictureCard(characterDraftValueFromSheet(props.character!))"
      @sent="onPictureSent"
    />
  </PartyRow>
</template>
