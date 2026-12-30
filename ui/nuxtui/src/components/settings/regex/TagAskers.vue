<script setup lang="ts">
// In an open response rule: which instructions and lore entries ask the AI for
// the tag the rule reads.
import { computed } from 'vue';
import ULink from '@nuxt/ui/components/Link.vue';
import { useTagAskers } from '@/composables/tag-partners';

const props = defineProps<{ tags: string[] }>();

/** More than these are counted, not named. */
const MOST = 6;
const askers = useTagAskers(() => props.tags);
const names = computed(() => props.tags.map((tag) => `<${tag}>`).join(', '));
</script>

<template>
  <p data-tag-askers class="m-0 text-xs wrap-anywhere text-muted">
    <template v-if="askers.length === 0">
      Nothing in your promptbook, lorebooks or cards asks the AI to write <code>{{ names }}</code>. The rule finds something only if the AI writes it anyway.
    </template>
    <template v-else>
      The AI is asked for <code>{{ names }}</code> by
      <template v-for="(asker, at) in askers.slice(0, MOST)" :key="`${asker.where} ${asker.name}`"
        >{{ at > 0 ? ', ' : '' }}<ULink v-if="asker.path" :to="asker.path" :active="true" class="underline">{{ asker.name }}</ULink><template v-else>{{ asker.name }}</template> ({{ asker.where }})</template
      ><template v-if="askers.length > MOST"> and {{ askers.length - MOST }} more</template>.
    </template>
  </p>
</template>
