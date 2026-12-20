<script setup lang="ts">
// Shared scaffold for top-level settings-like pages: title/description
// topbar with a standard nowrap Close/Back button, a bounded scroll
// container, and the SettingsView-equivalent dirty guard (close action,
// route leave, browser unload) over the shared settings draft registry.
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { usePageLeaveGuard } from '@/composables/usePageLeaveGuard';
import SettingsGuardDialog from '@/components/settings/SettingsGuardDialog.vue';
import PageTopbar from './PageTopbar.vue';

const props = withDefaults(
  defineProps<{
    title: string;
    description?: string;
    closeLabel?: string;
    /** Route pushed by the close/back button (defaults to the explorer). */
    closeTo?: string;
  }>(),
  { description: '', closeLabel: 'Back', closeTo: '/' },
);

const router = useRouter();
const slug = computed(() => props.title.toLowerCase());
const guard = usePageLeaveGuard({
  close: () => {
    void router.push(props.closeTo);
  },
  closeLabel: `Closing ${slug.value}`,
  leaveLabel: `Leaving ${slug.value}`,
});
const {
  guardOpen,
  guardBusy,
  guardError,
  guardActionLabel,
  guardSummaries,
  closePage,
  saveAndContinue,
  discardAndContinue,
  stay,
} = guard;
</script>

<template>
  <div class="page-scaffold">
    <PageTopbar
      :title="props.title"
      :description="props.description"
      :close-label="props.closeLabel"
      @close="closePage"
    />
    <div
      class="page-scaffold__main u-col u-gap-3 u-grow u-scroll-y"
      :aria-label="`${props.title} content`"
    >
      <slot />
    </div>
    <SettingsGuardDialog
      :visible="guardOpen"
      :summaries="guardSummaries"
      :action-label="guardActionLabel"
      :busy="guardBusy"
      :error="guardError"
      @save="saveAndContinue"
      @discard="discardAndContinue"
      @stay="stay"
    />
  </div>
</template>

<style scoped>
.page-scaffold {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  padding: 0.75rem;
  box-sizing: border-box;
}
.page-scaffold__main {
  padding-bottom: 1rem;
}
</style>
