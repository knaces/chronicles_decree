<script setup lang="ts">
// What makes one member reply by themself: the trigger rows of the lore entry
// form and a cooldown. Edits the member's draft in place;
// `party-helpers.ts` owns how a trigger is stored. The world of a party chat has
// the same three triggers and none of the rest.
import { computed, ref } from 'vue';
import UInputNumber from '@nuxt/ui/components/InputNumber.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import { WORD_ORDER_HELP, WORD_ORDER_LABEL, WORD_ORDER_OPTIONS, readWordOrder } from '@/composables/entry-form';
import FormField from '@/components/container/FormField.vue';
import TriggerStep from '@/components/container/TriggerStep.vue';
import { useSectionField } from '@/components/container/sections';
import TagListInput from '@/components/library/editors/TagListInput.vue';
import { PARTY_TRIGGER_TURN_BASIS_OPTIONS, keywordText, newMemberTriggers, parseTriggerToken, worldRoundMessages, worldSummary } from './party-helpers';
import type { PartyDraftMember } from './party-helpers';

const props = defineProps<{ member: PartyDraftMember; name: string; errors: Record<string, string>; partyChat?: boolean; world?: boolean; worldMembers?: number }>();

const prefix = computed(() => `members.${props.member.key}`);
useSectionField(() => ({
  error: Object.keys(props.errors).some((key) => key.startsWith(`${prefix.value}.triggers`)),
}));

type Kind = 'turn' | 'keyword' | 'probability';
const STARTERS: Record<Kind, string> = { turn: props.world ? 'turn:party:1' : newMemberTriggers(props.partyChat === true)[0]!, keyword: 'keyword:', probability: 'probability:0.3' };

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
/** What switching a trigger off took away, so switching it on brings it back. */
const removed = ref<Partial<Record<Kind, string>>>({});

const unit = computed(() => (props.partyChat ? 'message' : 'turn'));
const turnCount = (count: number): string => `${count} ${unit.value}${count === 1 ? '' : 's'}`;
const summaries = computed(() => ({
  turn: steps.value.turn.index < 0 ? 'Off' : props.world ? worldSummary([props.member.triggers[steps.value.turn.index] ?? ''], props.worldMembers) : turn.value.every === 1 ? 'Every turn' : `Every ${turnCount(turn.value.every)}`,
  keyword: steps.value.keyword.index < 0 ? 'Off' : keywords.value.map(keywordText).join(', ') || 'No keywords yet',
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
</script>

<template>
  <div class="flex min-w-0 flex-col gap-3">
    <div data-party-triggers class="flex min-w-0 flex-col gap-2">
      <p class="m-0 text-meta text-muted">{{ props.partyChat ? 'Each of these moves them forward in line. Waiting counts for everyone, and nothing forces who is next.' : 'Any one of these is enough.' }}</p>
      <p v-if="props.errors[`${prefix}.triggers`]" class="m-0 text-meta text-error" role="alert">
        {{ props.errors[`${prefix}.triggers`] }}
      </p>
      <TriggerStep
        data-party-trigger="turn"
        title="Cadence"
        :on="steps.turn.index >= 0"
        :summary="summaries.turn"
        :help="props.world ? 'Takes a turn once so many messages came since its last one.' : props.partyChat ? 'Moves them forward once so many messages came since their last turn.' : 'Replies every so many turns, whatever is said.'"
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
          :label="props.partyChat ? 'Every so many messages' : !props.world ? 'Every so many turns' : turn.basis === 'party' ? 'Multiplier (1x, 2x, 3x)' : 'Every so many messages'"
          :name="`party-member-${props.member.key}-every`"
          :error="steps.turn.error"
          :help="props.partyChat ? '1 is always. Higher: they speak less often, but still get a turn in the end.' : !props.world ? '1 is every turn.' : turn.basis === 'party' ? 'A round is as many messages as members who take turns; muted ones do not count. With four members, 1x is a turn after four messages and 2x after eight.' : 'Counted from its last turn. 1 is after every message.'"
        >
          <UInputNumber
            data-party-trigger-every
            :model-value="turn.every"
            :min="1"
            class="w-28"
            @update:model-value="setTurn(turn.basis, $event)"
          />
        </FormField>
        <FormField v-if="!props.world && !props.partyChat" label="Counted" :name="`party-member-${props.member.key}-basis`">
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
        :help="props.world ? 'Takes a turn when any one of the keywords is said. After its own turn it does not listen for a round, so everyone has room to speak.' : props.partyChat ? 'Moves them forward when any one of the keywords was said since their last turn, a little more with each repeat.' : 'Replies when any one of the keywords comes up in the scanned messages. Words that already made this member reply do not count again.'"
        @update:on="switchTrigger('keyword', $event)"
      >
        <FormField label="Keywords" :help="props.world ? undefined : props.partyChat ? '{{self}} stands for their name in this chat. Being named already counts for everyone; as a keyword it also brings them on stage.' : '{{self}} stands for their name in this chat, also after a rename.'" :name="`party-member-${props.member.key}-keywords`" :error="steps.keyword.error" class="col-span-full">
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
          v-if="!props.world && !props.partyChat"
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
        :help="props.world ? 'Takes a turn by chance, rolled once for each message. After its own turn no chance is rolled for a round.' : props.partyChat ? 'Moves them forward by chance, rolled once for each message since their last turn.' : 'Replies by chance, rolled once each turn.'"
        @update:on="switchTrigger('probability', $event)"
      >
        <FormField label="Chance, percent" :name="`party-member-${props.member.key}-chance`" :error="steps.probability.error" :help="props.partyChat || props.world ? '100 wins every roll, 0 none.' : '100 always replies, 0 never replies by chance.'">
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
      <TriggerStep
        v-if="!props.world"
        data-party-trigger="cooldown"
        title="Cooldown"
        :on="props.member.cooldown > 0"
        :summary="summaries.cooldown"
        :help="props.partyChat ? 'After their turn none of the triggers above counts for a while. Waiting and being named still do.' : 'After they reply, nothing triggers them for a while and no chance is rolled. Then only something new does: words from before or during the wait do not count. Staying in the scene and Reply now ignore it.'"
        @update:on="props.member.cooldown = $event ? 3 : 0"
      >
        <FormField :label="props.partyChat ? 'Messages' : 'Turns'" :help="props.partyChat ? undefined : 'Turns they stay quiet. A turn is one universe reply.'" :name="`party-member-${props.member.key}-cooldown`">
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
  </div>
</template>
