<script setup lang="ts">
import { computed } from 'vue';
import { Button, Fieldset, Message, Tag } from 'openvue';
import { useCollectionsStore } from '@/stores';
import {
  asArray,
  fieldDomId,
  formatJson,
  isPlainObject,
} from '../collection-helpers';
import JsonFieldEditor from '../JsonFieldEditor.vue';

// Universe Regex section: card-owned regex rule set (`data.regex`, a
// regex.RuleSet object `{request, response}`) and declarative extension
// definitions (`data.extensions` raw objects keyed by ext_uid). Profile regex
// lives on Settings -> Data -> Regex.

const collections = useCollectionsStore();

const value = computed<Record<string, unknown>>(
  () => collections.workspace('universes').draft?.value ?? {},
);
const data = computed<Record<string, unknown>>(() =>
  isPlainObject(value.value.data) ? (value.value.data as Record<string, unknown>) : {},
);
const regexValue = computed<Record<string, unknown>>(() =>
  isPlainObject(data.value.regex) ? (data.value.regex as Record<string, unknown>) : {},
);
const requestRules = computed(() => asArray<unknown>(regexValue.value.request));
const responseRules = computed(() => asArray<unknown>(regexValue.value.response));
const extensions = computed(() => asArray<Record<string, unknown>>(data.value.extensions));

function setField(path: string, next: unknown): void {
  collections.setField('universes', path, next);
}

function setRegex(next: unknown): void {
  if (isPlainObject(next)) setField('data.regex', next);
}

function clearRegex(): void {
  setField('data.regex', {});
}

function setExtensions(next: unknown): void {
  setField('data.extensions', Array.isArray(next) ? next : []);
}

function extensionUid(ext: unknown): string {
  if (isPlainObject(ext) && typeof ext.ext_uid === 'string' && ext.ext_uid.trim().length > 0) {
    return ext.ext_uid.trim();
  }
  return 'missing ext_uid';
}
</script>

<template>
  <div class="u-col u-gap-3">
    <Fieldset legend="Card regex rule set">
      <div class="u-col u-gap-2">
        <div class="u-flex u-gap-2" style="align-items: center; justify-content: space-between; flex-wrap: wrap">
          <span class="u-muted" style="font-size: 0.85rem">
            Card rules are a regex.RuleSet object with request and response rule arrays; they run
            alongside profile regex rules. Profile rules live on the Settings Regex page.
          </span>
          <Button
            label="Reset card regex"
            size="small"
            severity="secondary"
            text
            :disabled="Object.keys(regexValue).length === 0"
            @click="clearRegex"
          />
        </div>
        <div class="u-flex u-gap-2" style="flex-wrap: wrap">
          <Tag :value="`Request rules: ${requestRules.length}`" severity="secondary" />
          <Tag :value="`Response rules: ${responseRules.length}`" severity="secondary" />
        </div>
        <JsonFieldEditor
          label="Card regex rule set (JSON object)"
          expect="object"
          :id="fieldDomId('data.regex')"
          :model-value="regexValue"
          :rows="10"
          @update:model-value="setRegex"
        />
        <Message
          v-if="(data.regex !== undefined && data.regex !== null && !isPlainObject(data.regex))"
          severity="error"
          :closable="false"
          role="alert"
        >
          Card regex must be a JSON object (regex.RuleSet).
        </Message>
        <details>
          <summary style="cursor: pointer; font-size: 0.85rem">Rule set shape reference</summary>
          <pre style="overflow: auto; font-size: 0.78rem; margin: 0.5rem 0 0">{{
            formatJson({
              request: [{ id: 'r1', name: 'example', find: 'a', replace: 'b', targets: ['user_message'] }],
              response: [{ id: 'r2', name: 'example', find: 'a', replace: 'b', targets: ['to_user_response'] }],
            })
          }}</pre>
        </details>
      </div>
    </Fieldset>

    <Fieldset legend="Extensions">
      <div class="u-col u-gap-2">
        <p v-if="extensions.length === 0" class="u-muted" style="margin: 0">
          No card extension definitions. Extensions declare tracked data namespaces and commands;
          chat records live in the extension store.
        </p>
        <div v-else class="u-flex u-gap-1" style="flex-wrap: wrap">
          <Tag v-for="(ext, index) in extensions" :key="index" :value="extensionUid(ext)" severity="secondary" />
        </div>
        <JsonFieldEditor
          label="Extension definitions (JSON array)"
          expect="array"
          :id="fieldDomId('data.extensions')"
          :model-value="extensions"
          :rows="10"
          @update:model-value="setExtensions"
        />
        <small class="u-muted">
          Each definition follows the card extension contract (ext_uid required, unique;
          namespaces/commands/display/prompt fields preserved as raw JSON).
        </small>
      </div>
    </Fieldset>
  </div>
</template>
