<script setup lang="ts">
// The guide: the list of topics with one search over topics and terms, and the
// topic beside it, or instead of it where there is no room. A topic shows its
// short answer; its parts are closed until wanted. Used in the dialog
// (GuideDialog), as a side panel of a chat and in a browser tab of its own.
import { computed, nextTick, ref, shallowRef, useTemplateRef, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import { useGuideJump } from '@/app/guide-jump';
import FormSection from '@/components/container/FormSection.vue';
import { reveal } from '@/components/container/reveal';
import { icons } from '@/design/icons';
import type { IconName } from '@/design/icons';
import { GLOSSARY, loadGuide, searchGuide } from '@/guide/content';
import type { Guide } from '@/guide/content';
import { closeGuide, guidePlace } from '@/guide/state';
import type { GuidePlace } from '@/guide/state';
import type { SurfaceContext } from '@/surfaces/types';
import { openShortcuts } from '@/surfaces/openers';
import GuideText from './GuideText.vue';
import { provideGuide } from './guide-context';

const props = defineProps<{ context?: SurfaceContext }>();

// A tab of its own opens on the topic its address names.
if (props.context?.tab) {
  const part = props.context.extra?.part;
  guidePlace.value = { topic: props.context.tab, ...(part && { part }) };
}

const guide = shallowRef<Guide | null>(null);
const failed = ref(false);
async function load(): Promise<void> {
  failed.value = false;
  try {
    guide.value = await loadGuide();
  } catch {
    failed.value = true;
  }
}
void load();

const query = ref('');
const hits = computed(() => (guide.value ? searchGuide(guide.value, query.value) : []));
const searching = computed(() => query.value.trim() !== '');

/** With room for both, the first topic shows beside the list. */
const shown = computed<GuidePlace | null>(() => {
  const first = guide.value?.groups[0]?.topics[0];
  return guidePlace.value ?? (first ? { topic: first.id } : null);
});
const topic = computed(() => guide.value?.topics.get(shown.value?.topic ?? ''));
const inGlossary = computed(() => shown.value?.topic === GLOSSARY);

/** Without room for both: the list, or the topic. */
const listShown = ref(guidePlace.value === null);
const trail = ref<GuidePlace[]>([]);

const root = useTemplateRef<HTMLElement>('root');
const content = useTemplateRef<HTMLElement>('content');
const partSections = new Map<string, { show: () => void }>();
function keepSection(id: string, section: unknown): void {
  if (section) partSections.set(id, section as { show: () => void });
  else partSections.delete(id);
}

function open(id: string, part?: string): void {
  guidePlace.value = part ? { topic: id, part } : { topic: id };
}
function followed(id: string, part?: string): void {
  if (shown.value) trail.value.push(shown.value);
  open(id, part);
}
function fromList(id: string, part?: string): void {
  trail.value = [];
  open(id, part);
  listShown.value = false;
}
function back(): void {
  const before = trail.value.pop();
  if (before) guidePlace.value = before;
  else listShown.value = true;
}

function shortcuts(): void {
  closeGuide();
  openShortcuts();
}

const jump = useGuideJump();
provideGuide({
  guide: () => guide.value,
  open: followed,
  jump: (to) => void jump(to, props.context?.chatId),
});

watch(query, (now) => {
  if (now.trim()) listShown.value = true;
});
watch(
  [guidePlace, guide],
  async ([place, loaded], [before]) => {
    if (!place || !loaded) return;
    listShown.value = false;
    await nextTick();
    if (!place.part) {
      if (before && before.topic !== place.topic) root.value?.scrollIntoView({ block: 'start' });
      return;
    }
    partSections.get(place.part)?.show();
    await nextTick();
    const target = content.value?.querySelector(`[data-guide-part="${CSS.escape(place.part)}"]`);
    if (target instanceof HTMLElement) reveal(target);
  },
  { immediate: true },
);

const icon = (name: string): string => icons[name as IconName] ?? icons.circleHelp;
</script>

<template>
  <div ref="root" data-guide class="@container flex min-w-0 flex-col">
    <div class="sticky top-0 z-10 flex min-w-0 items-center gap-2 border-b border-default bg-default p-3">
      <UButton
        v-if="!listShown || trail.length > 0"
        data-guide-back
        :icon="icons.chevronLeft"
        :label="trail.length > 0 ? 'Back' : 'Topics'"
        color="neutral"
        variant="soft"
        class="touch-target shrink-0"
        :class="trail.length === 0 && '@2xl:hidden'"
        @click="back"
      />
      <UInput
        v-model="query"
        data-guide-search
        type="search"
        :icon="icons.search"
        placeholder="Search"
        aria-label="Search the guide"
        class="min-w-0 flex-1 @2xl:max-w-md"
      />
    </div>

    <UAlert v-if="failed" class="m-3" color="error" variant="subtle" title="The guide did not load">
      <template #actions><UButton label="Retry" size="xs" color="neutral" variant="outline" @click="load" /></template>
    </UAlert>
    <div v-else-if="!guide" class="flex flex-col gap-2 p-3" aria-busy="true">
      <USkeleton class="h-5 w-1/2" />
      <USkeleton class="h-16 w-full" />
    </div>

    <div v-else class="flex min-w-0 items-start @2xl:gap-6 @2xl:p-4">
      <nav
        aria-label="Guide"
        class="w-full min-w-0 shrink-0 p-3 @2xl:block @2xl:w-64 @2xl:p-0"
        :class="listShown ? '' : 'hidden'"
      >
        <template v-if="searching">
          <p v-if="hits.length === 0" data-guide-none class="m-0 text-sm text-muted">
            Nothing found. Try one word, or another one for the same thing.
          </p>
          <ul v-else class="m-0 flex list-none flex-col gap-1 p-0">
            <li v-for="hit in hits" :key="`${hit.topic}/${hit.part}`">
              <button
                type="button"
                data-guide-hit
                class="flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-md p-2 text-left hover:bg-elevated focus-visible:outline-2 focus-visible:outline-primary"
                @click="fromList(hit.topic, hit.part)"
              >
                <UIcon :name="icon(hit.icon)" class="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                <span class="min-w-0">
                  <span class="block text-sm font-medium text-highlighted">{{ hit.title }}</span>
                  <span v-if="hit.within" class="block text-xs text-default">{{ hit.within }}</span>
                  <span class="block text-xs text-muted" :class="hit.topic === GLOSSARY && 'line-clamp-3'">{{ hit.snippet }}</span>
                </span>
              </button>
            </li>
          </ul>
        </template>
        <div v-else class="flex flex-col gap-4">
          <section v-for="group in guide.groups" :key="group.title">
            <h3 class="m-0 mb-1 px-2 text-xs font-semibold tracking-wide text-muted uppercase">{{ group.title }}</h3>
            <ul class="m-0 flex list-none flex-col p-0">
              <li v-for="one in group.topics" :key="one.id">
                <UButton
                  :data-guide-topic="one.id"
                  :icon="icon(one.icon)"
                  :label="one.title"
                  :color="topic === one ? 'primary' : 'neutral'"
                  variant="ghost"
                  class="touch-target w-full text-left"
                  :class="topic === one && '@2xl:bg-primary/10'"
                  :aria-current="topic === one ? 'true' : undefined"
                  :ui="{ label: 'whitespace-normal' }"
                  @click="fromList(one.id)"
                />
              </li>
            </ul>
          </section>
          <section>
            <h3 class="m-0 mb-1 px-2 text-xs font-semibold tracking-wide text-muted uppercase">Look up</h3>
            <UButton
              data-guide-topic="glossary"
              :icon="icons.book"
              label="Glossary: what the words mean"
              :color="inGlossary ? 'primary' : 'neutral'"
              variant="ghost"
              class="touch-target w-full text-left"
              :class="inGlossary && '@2xl:bg-primary/10'"
              :ui="{ label: 'whitespace-normal' }"
              @click="fromList(GLOSSARY)"
            />
            <UButton
              v-if="!props.context"
              :icon="icons.command"
              label="Keyboard shortcuts"
              color="neutral"
              variant="ghost"
              class="touch-target w-full text-left"
              @click="shortcuts"
            />
          </section>
        </div>
      </nav>

      <div
        ref="content"
        class="min-w-0 flex-1 p-3 @2xl:block @2xl:p-0"
        :class="listShown ? 'hidden' : ''"
      >
        <template v-if="inGlossary">
          <h2 class="m-0 mb-3 text-lg font-semibold text-highlighted">Glossary</h2>
          <dl class="m-0 flex flex-col gap-3">
            <div v-for="term in guide.terms" :key="term.id" :data-guide-part="term.id" class="scroll-mt-18 rounded-sm">
              <dt class="text-sm font-semibold text-highlighted">{{ term.title }}</dt>
              <dd class="m-0"><GuideText :text="term.text" /></dd>
            </div>
          </dl>
        </template>
        <article v-else-if="topic" :key="topic.id" :data-guide-article="topic.id" class="flex min-w-0 flex-col gap-3">
          <h2 class="m-0 flex items-center gap-2 text-lg font-semibold text-highlighted">
            <UIcon :name="icon(topic.icon)" class="size-5 shrink-0 text-primary" aria-hidden="true" />
            {{ topic.title }}
          </h2>
          <GuideText :text="topic.short" />
          <div v-if="topic.parts.length > 0" class="mt-1 flex flex-col gap-2">
            <FormSection
              v-for="part in topic.parts"
              :key="part.id"
              :ref="(section) => keepSection(part.id, section)"
              :data-guide-part="part.id"
              :title="part.title"
              class="scroll-mt-18"
              row
              closed
            >
              <GuideText :text="part.text" />
            </FormSection>
          </div>
        </article>
      </div>
    </div>
  </div>
</template>
