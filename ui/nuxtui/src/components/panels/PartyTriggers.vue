<script setup lang="ts">
// What makes one member reply by themself: a list of triggers with a field for
// each kind, and switches flipped by hand. Edits the member's draft in place;
// `party-helpers.ts` owns how a trigger is stored.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UInputNumber from '@nuxt/ui/components/InputNumber.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import { WORD_ORDER_HELP, WORD_ORDER_LABEL, WORD_ORDER_OPTIONS, readWordOrder } from '@/composables/entry-form';
import FormField from '@/components/container/FormField.vue';
import FieldHelp from '@/components/container/FieldHelp.vue';
import { useSectionField } from '@/components/container/sections';
import TagListInput from '@/components/library/editors/TagListInput.vue';
import { icons } from '@/design/icons';
import { prefixedId } from '@/shared/ids';
import { PARTY_TRIGGER_TURN_BASIS_OPTIONS, parseTriggerToken, triggerText } from './party-helpers';
import type { PartyDraftMember, PartyDraftToggle } from './party-helpers';

const props = defineProps<{ member: PartyDraftMember; name: string; errors: Record<string, string> }>();

const prefix = computed(() => `members.${props.member.key}`);
useSectionField(() => ({
  error: Object.keys(props.errors).some(
    (key) => key.startsWith(`${prefix.value}.triggers`) || key.startsWith(`${prefix.value}.toggles.`),
  ),
}));

const rows = computed(() =>
  props.member.triggers.map((token) => {
    // A keyword trigger without its first word is not valid yet, but has its field.
    const parsed = parseTriggerToken(token);
    const keywords = token.trim() === 'keyword:' ? [] : parsed?.kind === 'keyword' ? parsed.keywords : null;
    return { token, parsed, keywords };
  }),
);

const STARTERS = [
  { kind: 'keyword', label: 'Keywords', token: 'keyword:' },
  { kind: 'turn', label: 'Every few turns', token: 'turn:universe:3' },
  { kind: 'probability', label: 'Chance', token: 'probability:0.3' },
];
const hasKeywords = computed(() => rows.value.some((row) => row.keywords));

function setCount(field: 'matchTurns' | 'cooldown', least: number, value: number | null | undefined): void {
  if (typeof value === 'number') props.member[field] = Math.max(least, Math.trunc(value));
}

/** One of each kind: a second would say the same, and keywords share one field. */
const addable = computed(() =>
  STARTERS.filter(({ kind }) => !props.member.triggers.some((token) => token.trim().startsWith(`${kind}:`))),
);

function add(token: string): void {
  props.member.triggers.push(token);
}

function set(index: number, token: string): void {
  props.member.triggers[index] = token;
}

function setTurn(index: number, basis: string, every: number | null | undefined): void {
  if (every) set(index, `turn:${basis}:${Math.max(1, Math.trunc(every))}`);
}

function setChance(index: number, percent: number | null | undefined): void {
  if (typeof percent === 'number') set(index, `probability:${percent / 100}`);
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
        {{ rows.length > 0 ? 'Any one of these is enough.' : 'No triggers: they reply every turn. Add one to make them reply less often.' }}
      </p>
      <ul v-if="rows.length > 0" class="m-0 flex min-w-0 list-none flex-col gap-2 p-0">
        <li v-for="(row, index) in rows" :key="index" data-party-trigger class="flex min-w-0 flex-col gap-1">
          <div class="flex min-w-0 items-center gap-2">
            <div class="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-sm">
              <template v-if="row.keywords">
                <span class="shrink-0">Keywords</span>
                <TagListInput
                  data-party-trigger-keywords
                  :model-value="row.keywords"
                  :aria-label="`Keywords for ${props.name}`"
                  class="min-w-40 flex-1"
                  @update:model-value="set(index, `keyword:${$event.join(', ')}`)"
                />
              </template>
              <template v-else-if="row.parsed?.kind === 'turn'">
                <span class="shrink-0">Every</span>
                <UInputNumber
                  data-party-trigger-every
                  :model-value="row.parsed.every"
                  :min="1"
                  :aria-label="`How many turns between replies of ${props.name}`"
                  class="w-28"
                  @update:model-value="setTurn(index, row.parsed.basis, $event)"
                />
                <USelect
                  data-party-trigger-basis
                  :items="PARTY_TRIGGER_TURN_BASIS_OPTIONS"
                  :model-value="row.parsed.basis === 'universe' ? 'universe' : 'round'"
                  aria-label="What is counted"
                  class="w-36"
                  @update:model-value="setTurn(index, String($event), row.parsed.every)"
                />
              </template>
              <template v-else-if="row.parsed?.kind === 'probability'">
                <span class="shrink-0">Chance each turn</span>
                <UInputNumber
                  data-party-trigger-chance
                  :model-value="Math.round(row.parsed.chance * 1000) / 10"
                  :min="0"
                  :max="100"
                  :step="5"
                  :step-snapping="false"
                  :aria-label="`Chance in percent that ${props.name} replies`"
                  class="w-28"
                  @update:model-value="setChance(index, $event)"
                />
                <span>%</span>
              </template>
              <span v-else data-party-trigger-text class="min-w-0 break-words first-letter:uppercase">{{ triggerText(row.token) }}</span>
            </div>
            <UButton
              data-party-trigger-remove
              :icon="icons.close"
              color="neutral"
              variant="ghost"
              square
              size="sm"
              class="touch-target touch-square shrink-0"
              :aria-label="`Remove trigger: ${triggerText(row.token)}`"
              title="Remove trigger"
              @click="props.member.triggers.splice(index, 1)"
            />
          </div>
          <p
            v-if="props.errors[`${prefix}.triggers.${index}`]"
            data-party-trigger-error
            class="m-0 text-meta text-error"
            role="alert"
          >
            {{ props.errors[`${prefix}.triggers.${index}`] }}
          </p>
        </li>
      </ul>
      <p v-if="props.errors[`${prefix}.triggers`]" class="m-0 text-meta text-error" role="alert">
        {{ props.errors[`${prefix}.triggers`] }}
      </p>
      <div v-if="addable.length > 0" class="flex flex-wrap gap-1">
        <UButton
          v-for="starter in addable"
          :key="starter.kind"
          :data-party-trigger-add="starter.kind"
          :label="starter.label"
          :icon="icons.plus"
          size="xs"
          color="neutral"
          variant="outline"
          class="touch-target"
          @click="add(starter.token)"
        />
      </div>
    </div>

    <div class="flex min-w-0 flex-wrap items-start gap-x-6 gap-y-3">
      <template v-if="hasKeywords">
        <FormField
          label="Recent messages searched"
          help="1 looks for the keywords in the story's newest reply only. 2 adds your message before it, 3 the reply before that, and so on. What party members say is never searched, so one never sets off another. Words that already made this member reply do not count again."
          :name="`party-member-${props.member.key}-match-turns`"
        >
          <UInputNumber
            data-party-member-match-turns
            :model-value="props.member.matchTurns"
            :min="1"
            class="w-28"
            @update:model-value="setCount('matchTurns', 1, $event)"
          />
        </FormField>
        <FormField :label="WORD_ORDER_LABEL" :help="WORD_ORDER_HELP" :name="`party-member-${props.member.key}-word-order`">
          <USelect
            data-party-member-word-order
            :items="WORD_ORDER_OPTIONS"
            :model-value="props.member.wordOrder"
            class="w-52 max-w-full"
            @update:model-value="props.member.wordOrder = readWordOrder($event)"
          />
        </FormField>
        <FormField label="Close spellings count" help="Also finds close spellings of the words. Can make them reply when nobody meant it.">
          <USwitch
            data-party-member-fuzzy
            aria-label="Close spellings count"
            :model-value="props.member.fuzzy"
            @update:model-value="props.member.fuzzy = $event === true"
          />
        </FormField>
      </template>
      <FormField
        label="Rest after a reply, in turns"
        help="After they reply, nothing triggers them for this many turns, and no chance is rolled. Then only something new does: words from before or during the rest do not count. Staying in the scene and Reply now ignore it."
        :name="`party-member-${props.member.key}-cooldown`"
      >
        <UInputNumber
          data-party-member-cooldown
          :model-value="props.member.cooldown"
          :min="0"
          class="w-28"
          @update:model-value="setCount('cooldown', 0, $event)"
        />
      </FormField>
    </div>

    <div data-party-toggles class="flex min-w-0 flex-col gap-2">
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
