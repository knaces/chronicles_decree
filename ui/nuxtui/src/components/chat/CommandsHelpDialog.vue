<script setup lang="ts">
// Composer commands/keys help dialog: controlled modal listing the supported
// slash commands, server/rule-only commands, keyboard behavior, and the note
// that quick replies share the slash menu with /roll and /image.
import UCard from '@nuxt/ui/components/Card.vue';
import UKbd from '@nuxt/ui/components/Kbd.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { detectPlatform, formatKeyCombo, shortcutKeys } from '@/app/hotkeys';
import { SERVER_ONLY_COMMANDS, SLASH_COMMANDS } from './commands';

// Held as a value: written in the template it would be interpolated.
const EXPRESSION_SYNTAX = '{{= expression }}';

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
</script>

<template>
  <DialogContainer
    mode="modal"
    informational
    :open="props.open"
    title="Composer commands and keys"
    @update:open="onOpen"
  >
    <template #body>
      <div class="flex min-w-0 flex-col gap-3 p-3 text-sm" data-commands-help>
        <UCard as="section" :ui="{ header: 'px-3 py-2', body: 'p-3' }" aria-labelledby="commands-help-commands">
          <template #header>
            <h3 id="commands-help-commands" class="m-0 font-medium text-highlighted">Commands</h3>
          </template>
          <ul class="flex list-disc flex-col gap-1 pl-5 text-default">
            <li v-for="cmd in SLASH_COMMANDS" :key="cmd.name">
              <code class="font-mono text-meta text-highlighted">{{ cmd.usage }}</code>
              <span class="text-muted"> - {{ cmd.summary }}</span>
            </li>
          </ul>
          <p class="mt-2 mb-0 text-muted" data-commands-help-expressions>
            In any command, <code class="font-mono text-meta">{{ EXPRESSION_SYNTAX }}</code> is
            replaced by its result, for example
            <code class="font-mono text-meta">/calc stats.hero.hp - 5</code>.
          </p>
        </UCard>

        <UCard as="section" :ui="{ header: 'px-3 py-2', body: 'p-3' }" aria-labelledby="commands-help-server">
          <template #header>
            <h3 id="commands-help-server" class="m-0 font-medium text-highlighted">
              Server / rule-only commands
            </h3>
          </template>
          <ul class="flex list-disc flex-col gap-1 pl-5 text-default">
            <li v-for="cmd in SERVER_ONLY_COMMANDS" :key="cmd.name">
              <code class="font-mono text-meta text-highlighted">/{{ cmd.name }}</code>
              <span class="text-muted"> - {{ cmd.note }}</span>
            </li>
          </ul>
        </UCard>

        <UCard as="section" :ui="{ header: 'px-3 py-2', body: 'p-3' }" aria-labelledby="commands-help-keys">
          <template #header>
            <h3 id="commands-help-keys" class="m-0 font-medium text-highlighted">Keyboard</h3>
          </template>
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
        </UCard>

        <p class="text-meta text-muted">
          Quick replies appear in the slash menu alongside matching slash entries.
          <code class="font-mono text-highlighted">/roll</code> resolves on the client and replaces
          the command with the result text before sending.
          <code class="font-mono text-highlighted">/image</code> supports scene, focus, raw, and
          edit modes; with no prompt it opens a prompt dialog.
        </p>
      </div>
    </template>
  </DialogContainer>
</template>
