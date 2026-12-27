<script setup lang="ts">
// What makes one member reply by themself: the trigger rows of the lore entry
// form, a cooldown, and switches flipped by hand. Edits the member's draft in place;
// `party-helpers.ts` owns how a trigger is stored. The world of a party chat has
// the same three triggers and none of the rest.
import { computed, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UInputNumber from '@nuxt/ui/components/InputNumber.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import { WORD_ORDER_HELP, WORD_ORDER_LABEL, WORD_ORDER_OPTIONS, readWordOrder } from '@/composables/entry-form';
import FormField from '@/components/container/FormField.vue';
import TriggerStep from '@/components/container/TriggerStep.vue';
import FieldHelp from '@/components/container/FieldHelp.vue';
import { useSectionField } from '@/components/container/sections';
import TagListInput from '@/components/library/editors/TagListInput.vue';
import { icons } from '@/design/icons';
import { prefixedId } from '@/shared/ids';
import { PARTY_TRIGGER_TURN_BASIS_OPTIONS, parseTriggerToken, triggerText, worldRoundMessages, worldSummary } from './party-helpers';
import type { PartyDraftMember, PartyDraftToggle } from './party-helpers';

const props = defineProps<{ member: PartyDraftMember; name: string; errors: Record<string, string>; world?: boolean; worldMembers?: number }>();

const prefix = computed(() => `members.${props.member.key}`);
useSectionField(() => ({
  error: Object.keys(props.errors).some(
    (key) => key.startsWith(`${prefix.value}.triggers`) || key.startsWith(`${prefix.value}.toggles.`),
  ),
}));

type Kind = 'turn' | 'keyword' | 'probability';
const STARTERS: Record<Kind, string> = { turn: props.world ? 'turn:party:1' : 'turn:universe:3', keyword: 'keyword:', probability: 'probability:0.3' };

/** The one trigger of a kind that its row edits: a second would say the same. */
function find(kind: Kind): { index: number; error?: string } {
  const index = props.member.triggers.findIndex((token) => token.trim().startsWith(`${kind}:`));
  return { index, error: props.errors[`${prefix.value}.triggers.${index}`] };
}
const steps = computed(() => ({ turn: find('turn'), keyword: find('keyword'), probability: find('probability') }));

const turn = computed(() => {
  const parsed = parseTriggerToken(props.member.triggers[steps.value.turn.index] ?? '');
  return parsed?.kind === 'turn' ? parsed : { basis: 'universe', every: 1 };
});
const keywords = computed(() => {
  const parsed = parseTriggerToken(props.member.triggers[steps.value.keyword.index] ?? '');
  return parsed?.kind === 'keyword' ? parsed.keywords : [];
});
const percent = computed(() => {
  const parsed = parseTriggerToken(props.member.triggers[steps.value.probability.index] ?? '');
  return parsed?.kind === 'probability' ? Math.round(parsed.chance * 1000) / 10 : 0;
});
/** Triggers without a row of their own, such as "always" from an older party. */
const others = computed(() => {
  const own = Object.values(steps.value).map((step) => step.index);
  return props.member.triggers.map((token, index) => ({ token, index })).filter(({ index }) => !own.includes(index));
});

/** What switching a trigger off took away, so switching it on brings it back. */
const removed = ref<Partial<Record<Kind, string>>>({});

const turnCount = (count: number): string => (count === 1 ? '1 turn' : `${count} turns`);
const summaries = computed(() => ({
  turn: steps.value.turn.index < 0 ? 'Off' : props.world ? worldSummary([props.member.triggers[steps.value.turn.index] ?? ''], props.worldMembers) : turn.value.every === 1 ? 'Every turn' : `Every ${turn.value.every} turns`,
  keyword: steps.value.keyword.index < 0 ? 'Off' : keywords.value.join(', ') || 'No keywords yet',
  probability: steps.value.probability.index < 0 ? 'Off' : `${percent.value}%`,
  cooldown: props.member.cooldown > 0 ? turnCount(props.member.cooldown) : 'Off',
}));

function switchTrigger(kind: Kind, on: boolean): void {
  const { index } = steps.value[kind];
  if (on && index < 0) props.member.triggers.push(removed.value[kind] ?? STARTERS[kind]);
  else if (!on && index >= 0) removed.value[kind] = props.member.triggers.splice(index, 1)[0];
}

function set(kind: Kind, token: string): void {
  const { index } = steps.value[kind];
  if (index >= 0) props.member.triggers[index] = token;
}

function setTurn(basis: string, every: number | null | undefined): void {
  if (every) set('turn', `turn:${basis}:${Math.max(1, Math.trunc(every))}`);
}

const WORLD_COUNTS = [
  { label: 'Auto, by party size', value: 'party' },
  { label: 'Number of messages', value: 'any' },
];

/** Another way to count starts from about the same wait. */
function setWorldCount(basis: string): void {
  if (basis === turn.value.basis) return;
  setTurn(basis, basis === 'party' ? 1 : worldRoundMessages(turn.value.every, props.worldMembers ?? 4));
}

function setChance(value: number | null | undefined): void {
  if (typeof value === 'number') set('probability', `probability:${value / 100}`);
}

function setCount(field: 'matchTurns' | 'cooldown', value: number | null | undefined): void {
  if (typeof value === 'number') props.member[field] = Math.max(1, Math.trunc(value));
}

function addToggle(): void {
  props.member.toggles.push({ key: prefixedId('new-toggle'), name: '', defaultActive: false, state: false });
}

function removeToggle(toggle: PartyDraftToggle): void {
  const index = props.member.toggles.indexOf(toggle);
  if (index >= 0) props.member.toggles.splice(index, 1);
}
</script>

<template>
  <div class="flex min-w-0 flex-col gap-3">
    <div data-party-triggers class="flex min-w-0 flex-col gap-2">
      <p class="m-0 text-meta text-muted">
        {{ props.world || props.member.triggers.length > 0 ? 'Any one of these is enough.' : 'All off: they reply every turn. Switch one on to make them reply less often.' }}
      </p>
      <p v-if="props.errors[`${prefix}.triggers`]" class="m-0 text-meta text-error" role="alert">
        {{ props.errors[`${prefix}.triggers`] }}
      </p>
      <TriggerStep
        data-party-trigger="turn"
        title="Cadence"
        :on="steps.turn.index >= 0"
        :summary="summaries.turn"
        :help="props.world ? 'Takes a turn once so many messages came since its last one.' : 'Replies every so many turns, whatever is said.'"
        @update:on="switchTrigger('turn', $event)"
      >
        <FormField v-if="props.world" label="Counted" :name="`party-member-${props.member.key}-basis`">
          <USelect
            data-party-world-count
            :items="WORLD_COUNTS"
            :model-value="turn.basis === 'party' ? 'party' : 'any'"
            class="w-48 max-w-full"
            @update:model-value="setWorldCount(String($event))"
          />
        </FormField>
        <FormField
          :label="!props.world ? 'Every so many turns' : turn.basis === 'party' ? 'Multiplier (1x, 2x, 3x)' : 'Every so many messages'"
          :name="`party-member-${props.member.key}-every`"
          :error="steps.turn.error"
          :help="!props.world ? '1 is every turn.' : turn.basis === 'party' ? 'A round is as many messages as members who take turns; muted ones do not count. With four members, 1x is a turn after four messages and 2x after eight.' : 'Counted from its last turn. 1 is after every message.'"
        >
          <UInputNumber
            data-party-trigger-every
            :model-value="turn.every"
            :min="1"
            class="w-28"
            @update:model-value="setTurn(turn.basis, $event)"
          />
        </FormField>
        <FormField v-if="!props.world" label="Counted" :name="`party-member-${props.member.key}-basis`">
          <USelect
            data-party-trigger-basis
            :items="PARTY_TRIGGER_TURN_BASIS_OPTIONS"
            :model-value="turn.basis === 'universe' ? 'universe' : 'round'"
            class="w-36 max-w-full"
            @update:model-value="setTurn(String($event), turn.every)"
          />
        </FormField>
      </TriggerStep>
      <TriggerStep
        data-party-trigger="keyword"
        title="Keywords"
        :on="steps.keyword.index >= 0"
        :summary="summaries.keyword"
        :help="props.world ? 'Takes a turn when any one of the keywords is said. After its own turn it does not listen for a round, so everyone has room to speak.' : 'Replies when any one of the keywords comes up in the scanned messages. Words that already made this member reply do not count again.'"
        @update:on="switchTrigger('keyword', $event)"
      >
        <FormField label="Keywords" :name="`party-member-${props.member.key}-keywords`" :error="steps.keyword.error" class="col-span-full">
          <TagListInput
            data-party-trigger-keywords
            :model-value="keywords"
            :aria-label="`Keywords for ${props.name}`"
            placeholder="Type a word or phrase and press Enter"
            @update:model-value="set('keyword', `keyword:${$event.join(', ')}`)"
          />
        </FormField>
        <FormField v-if="!props.world" :label="WORD_ORDER_LABEL" :help="WORD_ORDER_HELP" :name="`party-member-${props.member.key}-word-order`">
          <USelect
            data-party-member-word-order
            :items="WORD_ORDER_OPTIONS"
            :model-value="props.member.wordOrder"
            class="w-52 max-w-full"
            @update:model-value="props.member.wordOrder = readWordOrder($event)"
          />
        </FormField>
        <FormField v-if="!props.world" label="Fuzzy matching" help="Also accepts a keyword misspelled by one letter, from five letters on, and by two from ten. The first letter must be right.">
          <USwitch
            data-party-member-fuzzy
            aria-label="Fuzzy matching"
            :model-value="props.member.fuzzy"
            @update:model-value="props.member.fuzzy = $event === true"
          />
        </FormField>
        <FormField
          v-if="!props.world"
          label="Scan depth, messages"
          help="1 looks for the keywords in the story's newest reply only. 2 adds your message before it, 3 the reply before that, and so on. What party members say is never scanned, so one never sets off another."
          :name="`party-member-${props.member.key}-match-turns`"
        >
          <UInputNumber
            data-party-member-match-turns
            :model-value="props.member.matchTurns"
            :min="1"
            class="w-28"
            @update:model-value="setCount('matchTurns', $event)"
          />
        </FormField>
      </TriggerStep>
      <TriggerStep
        data-party-trigger="probability"
        title="Probability"
        :on="steps.probability.index >= 0"
        :summary="summaries.probability"
        :help="props.world ? 'Takes a turn by chance, rolled once for each message. After its own turn no chance is rolled for a round.' : 'Replies by chance, rolled once each turn.'"
        @update:on="switchTrigger('probability', $event)"
      >
        <FormField label="Chance, percent" :name="`party-member-${props.member.key}-chance`" :error="steps.probability.error" help="100 always replies, 0 never replies by chance.">
          <UInputNumber
            data-party-trigger-chance
            :model-value="percent"
            :min="0"
            :max="100"
            :step="5"
            :step-snapping="false"
            class="w-28"
            @update:model-value="setChance"
          />
        </FormField>
      </TriggerStep>
      <div v-for="other in others" :key="other.index" data-party-trigger-other class="flex min-w-0 items-center gap-2 text-sm">
        <div class="min-w-0 flex-1">
          <span data-party-trigger-text class="block break-words first-letter:uppercase">{{ triggerText(other.token) }}</span>
          <p v-if="props.errors[`${prefix}.triggers.${other.index}`]" class="m-0 text-meta text-error" role="alert">
            {{ props.errors[`${prefix}.triggers.${other.index}`] }}
          </p>
        </div>
        <UButton
          data-party-trigger-remove
          :icon="icons.close"
          color="neutral"
          variant="ghost"
          square
          size="sm"
          class="touch-target touch-square shrink-0"
          :aria-label="`Remove trigger: ${triggerText(other.token)}`"
          title="Remove trigger"
          @click="props.member.triggers.splice(other.index, 1)"
        />
      </div>
      <TriggerStep
        v-if="!props.world"
        data-party-trigger="cooldown"
        title="Cooldown"
        :on="props.member.cooldown > 0"
        :summary="summaries.cooldown"
        help="After they reply, nothing triggers them for a while and no chance is rolled. Then only something new does: words from before or during the wait do not count. Staying in the scene and Reply now ignore it."
        @update:on="props.member.cooldown = $event ? 3 : 0"
      >
        <FormField label="Turns" help="Turns they stay quiet. A turn is one universe reply." :name="`party-member-${props.member.key}-cooldown`">
          <UInputNumber
            data-party-member-cooldown
            :model-value="props.member.cooldown"
            :min="1"
            class="w-28"
            @update:model-value="setCount('cooldown', $event)"
          />
        </FormField>
      </TriggerStep>
    </div>

    <div v-if="!props.world" data-party-toggles class="flex min-w-0 flex-col gap-2">
      <div class="flex items-center gap-1">
        <UButton
          data-party-toggle-add
          label="Switch"
          :icon="icons.plus"
          size="xs"
          color="neutral"
          variant="outline"
          class="touch-target"
          @click="addToggle"
        />
        <FieldHelp label="switches" text="A switch with a name of your choice, such as &quot;Awake&quot;, that you flip here. While it is on, they reply every turn." />
      </div>
      <div
        v-for="toggle in props.member.toggles"
        :key="toggle.key"
        data-party-toggle
        class="flex min-w-0 flex-col gap-1"
      >
        <div class="flex min-w-0 items-center gap-2">
          <USwitch
            data-party-toggle-state
            :aria-label="`${toggle.name.trim() || 'Switch'} on`"
            :model-value="toggle.state"
            @update:model-value="toggle.state = $event === true"
          />
          <UInput
            data-party-toggle-name
            :model-value="toggle.name"
            :aria-label="`Name of a switch for ${props.name}`"
            placeholder="Name, such as Awake"
            class="min-w-0 flex-1"
            @update:model-value="toggle.name = String($event ?? '')"
          />
          <UButton
            data-party-toggle-remove
            :icon="icons.close"
            color="neutral"
            variant="ghost"
            square
            size="sm"
            class="touch-target touch-square shrink-0"
            :aria-label="`Remove switch ${toggle.name.trim() || 'without a name'}`"
            title="Remove switch"
            @click="removeToggle(toggle)"
          />
        </div>
        <p
          v-if="props.errors[`${prefix}.toggles.${toggle.key}`]"
          data-party-toggle-error
          class="m-0 text-meta text-error"
          role="alert"
        >
          {{ props.errors[`${prefix}.toggles.${toggle.key}`] }}
        </p>
      </div>
    </div>
  </div>
</template>
