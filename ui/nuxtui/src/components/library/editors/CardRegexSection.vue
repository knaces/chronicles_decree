<script setup lang="ts">
// The regex rules of a universe card or a character (`data.regex`), in the list Settings >
// Regex uses. A change replaces one list of the card; the rest of `regex`, and
// any field of a rule the form does not show, stays as the card has it.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import FormSection from '@/components/container/FormSection.vue';
import SectionGroup from '@/components/container/SectionGroup.vue';
import RegexRuleList from '@/components/settings/regex/RegexRuleList.vue';
import { REGEX_SECTIONS, cardRuleSet, ruleSetSummary, withCardRules } from '@/components/settings/regex-core';
import type { RegexValidationIssue } from '@/components/settings/regex-core';

const props = defineProps<{
  regex: unknown;
  issues: readonly RegexValidationIssue[];
  saving?: boolean;
  character?: boolean;
}>();
const emit = defineEmits<{ update: [regex: unknown] }>();

const rules = computed(() => cardRuleSet(props.regex));
</script>

<template>
  <section class="flex min-w-0 flex-col gap-3">
    <SectionGroup :id="props.character ? 'character-regex' : 'universe-regex'">
      <FormSection title="Regex rules" :summary="rules ? ruleSetSummary(rules) : 'Not readable'">
        <p v-if="props.character" class="m-0 px-3 text-xs text-muted">
          Rules this character brings to every chat it is in. A rule runs on what the character says
          and on the universe's direct answer, or on everyone's messages. The rules of whoever wrote
          a message go first. Rules for all then run in party order, or in a free-form party by who
          should speak next. Each chat can switch a rule off in Chat settings.
        </p>
        <p v-else class="m-0 px-3 text-xs text-muted">
          Rules that come with this card and run in every chat with it, before your own rules in
          Settings. Each chat can switch a rule off in Chat settings.
        </p>
        <RegexRuleList
          v-if="rules"
          :rules="rules"
          :issues="props.issues"
          :saving="props.saving"
          :character="props.character"
          @change="(section, next) => emit('update', withCardRules(props.regex, section, next))"
          @replace="(next) => emit('update', REGEX_SECTIONS.reduce((regex, section) => withCardRules(regex, section, next[section]), props.regex))"
        />
        <UAlert
          v-else
          data-universe-regex-unreadable
          color="warning"
          variant="subtle"
          title="These rules cannot be shown as a list"
          description="The regex part of the card is not in the expected form. Correct it on the Advanced tab."
          role="alert"
        />
      </FormSection>
    </SectionGroup>
  </section>
</template>
