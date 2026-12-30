<script setup lang="ts">
// The guide on top of whatever is open, on every page and in a chat. It can move
// to a browser tab of its own, or beside the chat.
import UButton from '@nuxt/ui/components/Button.vue';
import { useChatRoute } from '@/app/chat-route';
import { useChatPanelToggle } from '@/components/chat/chat-panel-drawer';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { icons } from '@/design/icons';
import { closeGuide, guideDialogOpen, guidePlace } from '@/guide/state';
import { usePopOut } from '@/surfaces/pop-out';
import GuidePanel from './GuidePanel.vue';

const { chatId, pageOpen } = useChatRoute();
const { showPanel } = useChatPanelToggle();
const popOut = usePopOut();

function toTab(): void {
  const { topic, part } = guidePlace.value ?? {};
  const context = { surfaceId: 'app.guide', ...(topic && { tab: topic }), ...(part && { extra: { part } }) };
  if (popOut('app.guide', context).ok) closeGuide();
}

function toPanel(): void {
  showPanel(chatId.value, 'app.guide');
  closeGuide();
}
</script>

<template>
  <DialogContainer :open="guideDialogOpen" title="Guide" informational wide @update:open="!$event && closeGuide()">
    <template #actions>
      <div class="ms-auto flex shrink-0 items-center gap-1">
        <UButton
          v-if="chatId && !pageOpen"
          data-guide-beside
          :icon="icons.panelRightOpen"
          label="Beside the chat"
          title="Keep the guide open in a side panel"
          color="neutral"
          variant="ghost"
          size="sm"
          class="touch-target"
          @click="toPanel"
        />
        <UButton
          data-guide-own-tab
          :icon="icons.popout"
          label="Own tab"
          title="Open the guide in a new browser tab"
          color="neutral"
          variant="ghost"
          size="sm"
          class="touch-target"
          @click="toTab"
        />
      </div>
    </template>
    <template #body>
      <GuidePanel class="min-h-[min(40rem,75dvh)]" />
    </template>
  </DialogContainer>
</template>
