<script setup lang="ts">
// One LLM member of the party. The row says when they reply or what they are
// doing now, and holds Reply now and the switches; its sections hold the
// settings. Edits the draft in place, which saves itself.
import { computed, nextTick, ref } from 'vue';
import { useToast } from '@nuxt/ui/composables/useToast';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import DragGrip from '@/components/container/DragGrip.vue';
import type { DragOrder } from '@/composables/use-drag-order';
import FormField from '@/components/container/FormField.vue';
import FormSection from '@/components/container/FormSection.vue';
import type { Sheet } from '@/contracts/wire.generated';
import { icons } from '@/design/icons';
import { useAfterMenu } from '@/composables/use-after-menu';
import { useSettingsStore } from '@/stores';
import type { PartyMemberActivity } from '@/stores/chat-core';
import CardPictureDialog from '@/components/library/CardPictureDialog.vue';
import { characterDraftValueFromSheet, characterPictureCard } from '@/components/library/editors/editor-helpers';
import MemberChangeDialog from './MemberChangeDialog.vue';
import MemberNotes from './MemberNotes.vue';
import PartyRow from './PartyRow.vue';
import type { StageState } from './PartyRow.vue';
import PartyTriggers from './PartyTriggers.vue';
import {
  PARTY_TRIGGER_MODE_OPTIONS,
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
  /** Off while the order is locked: the row then has no grip. */
  movable: boolean;
  order: DragOrder;
  /** Everyone speaks when it is their turn: no triggers, only the mute switch. */
  partyChat?: boolean;
  /** The switch of the whole party is off. */
  partyMuted?: boolean;
  rename: (name: string, tell: boolean) => Promise<string>;
  /** Party chat: the place in the turn order and why. */
  inLine?: string;
}>();
const emit = defineEmits<{
  ask: [];
  stop: [];
  /** A change that is saved at once. */
  now: [change: Partial<Pick<PartyDraftMember, 'enabled' | 'present'>>];
  character: [id: string];
  remove: [];
}>();

const settings = useSettingsStore();

const triggers = computed(() => memberRepliesWhen(props.member, props.partyChat));
/** In a free-form party the place in line, else what makes them reply. */
const when = computed(() => (props.partyChat ? props.inLine || triggers.value : triggers.value));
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

async function openSection(section: InstanceType<typeof FormSection> | null): Promise<void> {
  row.value?.show();
  section?.show();
  await nextTick();
  (section?.$el as HTMLElement | undefined)?.scrollIntoView?.({ block: 'nearest' });
}

const { afterMenu, onCloseAutoFocus } = useAfterMenu();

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

const change = ref<InstanceType<typeof MemberChangeDialog> | null>(null);
/** What the fields below do not offer; the dialogs open once the menu let go of the focus. */
const menu = computed<DropdownMenuItem[][]>(() => [
  [
    {
      label: 'Change character',
      icon: icons.users,
      disabled: !props.member.id,
      onSelect: afterMenu(() => change.value?.open('character')),
    },
    {
      label: 'Rename in this chat',
      icon: icons.pencil,
      disabled: !props.member.id,
      onSelect: afterMenu(() => change.value?.open('name')),
    },
    ...(props.character ? [{ label: 'Generate picture', icon: icons.image, onSelect: afterMenu(() => void openPicture()) }] : []),
  ],
  [{ label: 'Remove', icon: icons.trash, color: 'error', onSelect: () => emit('remove') }],
]);

/** On stage exists only for a member who stays once triggered. */
const stays = computed(() => props.member.triggerMode === 'sticky');
/** The story sends them off, and the next turn brings them back. */
const returnsAtOnce = computed(
  () => stays.value && props.member.triggers.some((token) => /^turn:\w+:1$/.test(token.trim())),
);
const stage = computed<StageState | undefined>(() => {
  if (props.partyMuted || !props.member.enabled) return 'muted';
  if (!stays.value) return undefined;
  return props.member.present ? 'on_stage' : 'off_stage';
});
const stageText = computed(() => {
  if (props.partyMuted) return 'The whole party is muted: replies only with Reply now';
  switch (stage.value) {
    case 'muted':
      return 'Muted: replies only with Reply now';
    case 'on_stage':
      return props.partyChat ? 'On stage: in line for a turn' : 'On stage: replies every turn';
    case 'off_stage':
      return 'Off stage: comes on when a trigger fires';
    default:
      return props.partyChat ? 'Takes part' : 'Replies when a trigger fires';
  }
});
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
    :stage="stage"
    :stage-text="stageText"
  >
    <template v-if="props.movable" #leading>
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
      <button
        v-else
        type="button"
        data-party-member-when
        class="min-w-0 cursor-pointer line-clamp-2 wrap-anywhere rounded-sm text-left text-meta hover:underline focus-visible:outline-2 focus-visible:outline-primary"
        :class="stage !== 'muted' && props.inLine?.startsWith('Next') ? 'text-primary' : 'text-muted hover:text-default'"
        :title="`${stage === 'muted' ? `Muted. Would reply: ${triggers}` : when}. Change when they reply`"
        @click="openSection(whenSection)"
      >
        {{ stage === 'muted' ? 'Muted' : when }}
      </button>
    </template>

    <template #actions>
      <USwitch
        data-party-member-enabled
        size="sm"
        :aria-label="`${props.name} replies automatically`"
        :title="props.member.enabled ? 'Triggers decide when they reply. Turn off to mute' : 'Muted: replies only with Reply now. Turn on to let triggers decide'"
        :checked-icon="icons.readAloud"
        :unchecked-icon="icons.stopReading"
        :model-value="props.member.enabled"
        @update:model-value="emit('now', { enabled: $event === true })"
      />
      <USwitch
        v-if="stays"
        data-party-member-present
        size="sm"
        :aria-label="`${props.name} is on stage`"
        :title="props.member.present ? `${stageText}. Turn off to send them off` : 'Off stage: comes on when a trigger fires. Turn on to bring them on now'"
        :checked-icon="icons.onStage"
        :unchecked-icon="icons.offStage"
        :model-value="props.member.present"
        @update:model-value="emit('now', { present: $event === true })"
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
        :title="!props.member.id ? 'Just added; ready in a moment' : props.askBlockedReason || 'Reply now, muted or not'"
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
          title="Character, name, picture or remove"
        />
      </UDropdownMenu>
    </template>

    <FormSection ref="whenSection" title="When they reply" row closed :summary="triggers" body-class="flex min-w-0 flex-col gap-3">
      <PartyTriggers :member="props.member" :name="props.name" :errors="props.errors" :party-chat="props.partyChat" />
      <FormField
        label="When triggered"
        :help="props.partyChat ? 'Reply once: they are always in line. Come on stage and stay: off stage they wait for a trigger, then stay in line until the story or you send them off.' : 'Reply once: they answer that turn. Come on stage and stay: from then on they answer every turn, until the story or you send them off.'"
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
      <p v-if="returnsAtOnce" data-party-member-stage-hint class="m-0 text-meta text-muted">
        With Cadence at 1 they come straight back on stage after they leave. Keywords or a chance suit this better.
      </p>
    </FormSection>

    <MemberNotes v-if="props.member.characterId" :character-id="props.member.characterId" :name="props.name" />

    <FormSection title="Connection" row closed :summary="connectionSummary" body-class="flex min-w-0 flex-col gap-3">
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

    <FormSection title="Extra instructions" row closed :summary="props.member.overrides.instructionAppend.trim() || 'None'">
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
    <MemberChangeDialog
      ref="change"
      :name="props.name"
      :character-id="props.member.characterId"
      :rename="props.rename"
      @character="emit('character', $event)"
    />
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
