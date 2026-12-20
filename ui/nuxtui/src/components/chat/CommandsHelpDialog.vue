<script setup lang="ts">
// Composer commands/keys help dialog: controlled modal listing the supported
// slash commands, server/rule-only commands, keyboard behavior, and the note
// that quick replies share the slash menu with /roll and /image.
import UButton from '@nuxt/ui/components/Button.vue';
import UKbd from '@nuxt/ui/components/Kbd.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { detectPlatform, formatKeyCombo, shortcutKeys } from '@/app/hotkeys';
import { SERVER_ONLY_COMMANDS, SLASH_COMMANDS } from './commands';

const props = withDefaults(defineProps<{ open?: boolean }>(), { open: false });
const emit = defineEmits<{ 'update:open': [open: boolean] }>();

const platform = detectPlatform();
const sendKey = formatKeyCombo(shortcutKeys('composer.send'), platform);
const newlineKey = formatKeyCombo(shortcutKeys('composer.newline'), platform);
const forceSendKey = formatKeyCombo(shortcutKeys('composer.forceSend'), platform);
const escapeKey = formatKeyCombo(shortcutKeys('composer.escape'), platform);

function onOpen(open: boolean): void {
  emit('update:open', open);
}

function close(): void {
  emit('update:open', false);
}
</script>

<template>
  <DialogContainer
    mode="modal"
    :open="props.open"
    title="Composer commands and keys"
    @update:open="onOpen"
  >
    <template #body>
      <div class="flex min-w-0 flex-col gap-3 p-3 text-sm" data-commands-help>
        <section aria-labelledby="commands-help-commands">
          <h3 id="commands-help-commands" class="mb-1 font-medium text-highlighted">Commands</h3>
          <ul class="flex list-disc flex-col gap-1 pl-5 text-default">
            <li v-for="cmd in SLASH_COMMANDS" :key="cmd.name">
              <code class="font-mono text-meta text-highlighted">{{ cmd.usage }}</code>
              <span class="text-muted"> - {{ cmd.summary }}</span>
            </li>
          </ul>
        </section>

        <section aria-labelledby="commands-help-server">
          <h3 id="commands-help-server" class="mb-1 font-medium text-highlighted">
            Server / rule-only commands
          </h3>
          <ul class="flex list-disc flex-col gap-1 pl-5 text-default">
            <li v-for="cmd in SERVER_ONLY_COMMANDS" :key="cmd.name">
              <code class="font-mono text-meta text-highlighted">/{{ cmd.name }}</code>
              <span class="text-muted"> - {{ cmd.note }}</span>
            </li>
          </ul>
        </section>

        <section aria-labelledby="commands-help-keys">
          <h3 id="commands-help-keys" class="mb-1 font-medium text-highlighted">Keyboard</h3>
          <ul class="flex list-disc flex-col gap-1 pl-5 text-default">
            <li>
              <UKbd :value="sendKey" size="sm" /> sends or runs a command (adds a new line while
              generating).
            </li>
            <li><UKbd :value="newlineKey" size="sm" /> adds a new line.</li>
            <li>
              <UKbd :value="forceSendKey" size="sm" /> forces send (Stop &amp; Send while generating).
            </li>
            <li>
              Type <code class="font-mono text-meta text-highlighted">/</code> at a line start or
              after whitespace to open the command and quick-reply menu at the caret.
            </li>
            <li><UKbd :value="escapeKey" size="sm" /> closes the menu or dialog.</li>
          </ul>
          <p class="mt-2 text-muted">
            Stop cancels the current generation and keeps any written text. Stop &amp; Send
            queues this message after stopping and keeps the draft until the send is accepted.
          </p>
        </section>

        <p class="text-meta text-muted">
          Quick replies appear in the slash menu alongside matching slash entries.
          <code class="font-mono text-highlighted">/roll</code> resolves on the client and replaces
          the command with the result text before sending.
          <code class="font-mono text-highlighted">/image</code> supports scene, focus, raw, and
          edit modes; with no prompt it opens a prompt dialog.
        </p>
      </div>
    </template>

    <template #footer>
      <div class="flex flex-wrap justify-end gap-2 border-t border-default p-2">
        <UButton
          type="button"
          data-commands-help-close
          label="Close"
          color="neutral"
          variant="ghost"
          class="touch-target"
          @click="close"
        />
      </div>
    </template>
  </DialogContainer>
</template>
