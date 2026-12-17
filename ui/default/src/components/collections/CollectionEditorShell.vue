<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Button, Dialog, Message, Tag } from 'openvue';
import type { CollectionDraft, UiError } from '@/stores';
import {
  focusFirstInvalid,
  saveStatusFor,
  copyToClipboard,
} from './collection-helpers';
import type {
  EditorCommandDef,
  EditorSectionDef,
  RowBadge,
  ValidationIssue,
} from './collection-helpers';

// Reusable editor shell: header title/badges, optional section rail, body
// slot, and a footer action region with save status, secondary commands,
// destructive delete, Cancel (dirty) + Save (disabled clean), Ctrl/Cmd+S,
// validation summary with focus-first-invalid, conflict banner, and inline
// save errors with retry + copyable request id. All failures stay in-page.

export interface EditorDestructiveDef {
  label: string;
  confirmTitle: string;
  confirmMessage: string;
  note?: string;
  disabled?: boolean;
  disabledReason?: string;
}

const props = withDefaults(
  defineProps<{
    title: string;
    subtitle?: string;
    badges?: RowBadge[];
    draft: CollectionDraft;
    sections?: EditorSectionDef[];
    activeSection?: string;
    issues?: ValidationIssue[];
    secondaryCommands?: EditorCommandDef[];
    destructive?: EditorDestructiveDef | null;
    commandBusy?: boolean;
    saveLabel?: string;
    /** Hide the Save/Cancel pair for read-only/embedded editors. */
    hideSave?: boolean;
  }>(),
  {
    subtitle: '',
    badges: () => [],
    sections: () => [],
    activeSection: undefined,
    issues: () => [],
    secondaryCommands: () => [],
    destructive: null,
    commandBusy: false,
    saveLabel: 'Save',
    hideSave: false,
  },
);

const emit = defineEmits<{
  (event: 'save'): void;
  (event: 'reload'): void;
  (event: 'overwrite'): void;
  (event: 'delete'): void;
  (event: 'discard'): void;
  (event: 'close'): void;
  (event: 'update:activeSection', section: string): void;
}>();

const now = ref(Date.now());
let clock: ReturnType<typeof setInterval> | null = null;
const attempted = ref(false);
const cancelGuardOpen = ref(false);
const closeAfterSave = ref(false);
const deleteOpen = ref(false);
const copiedRequestId = ref(false);

const status = computed(() => saveStatusFor(props.draft, now.value));
const currentSection = computed(
  () => props.activeSection ?? props.sections[0]?.id ?? '',
);
const validationVisible = computed(() => attempted.value && props.issues.length > 0);
const saveDisabled = computed(() => !props.draft.dirty || props.draft.saving);
const canCancel = computed(() => props.draft.dirty || props.draft.saving);

const requestError = computed<UiError | null>(() => props.draft.error ?? null);
const conflict = computed(() => props.draft.conflict ?? null);
const isConflictError = computed(() => conflict.value !== null);

const saveTick = computed(
  () =>
    `${props.draft.saving ? 1 : 0}:${props.draft.dirty ? 1 : 0}:${props.draft.error ? 1 : 0}:${props.draft.conflict ? 1 : 0}`,
);

watch(saveTick, () => {
  if (!closeAfterSave.value) return;
  if (props.draft.saving) return;
  closeAfterSave.value = false;
  cancelGuardOpen.value = false;
  if (!props.draft.dirty && !props.draft.error && !props.draft.conflict) {
    emit('close');
  }
});

function focusIssue(issue: ValidationIssue): void {
  focusFirstInvalid([issue]);
}

function requestSave(): void {
  if (props.hideSave || props.draft.saving) return;
  if (props.issues.length > 0) {
    attempted.value = true;
    focusFirstInvalid(props.issues);
    return;
  }
  attempted.value = false;
  if (!props.draft.dirty) return;
  emit('save');
}

function requestCancel(): void {
  if (!canCancel.value) return;
  cancelGuardOpen.value = true;
  closeAfterSave.value = false;
}

function onCancelSave(): void {
  closeAfterSave.value = true;
  if (props.issues.length > 0) {
    cancelGuardOpen.value = false;
    attempted.value = true;
    focusFirstInvalid(props.issues);
    return;
  }
  emit('save');
}

function onCancelDiscard(): void {
  cancelGuardOpen.value = false;
  closeAfterSave.value = false;
  attempted.value = false;
  emit('discard');
}

function onCancelStay(): void {
  cancelGuardOpen.value = false;
  closeAfterSave.value = false;
}

function onEscape(): void {
  if (props.draft.dirty && !props.draft.saving) requestCancel();
}

function confirmDelete(): void {
  deleteOpen.value = false;
  emit('delete');
}

async function copyRequestId(): Promise<void> {
  const id = requestError.value?.requestId;
  if (!id) return;
  const ok = await copyToClipboard(id);
  copiedRequestId.value = ok;
  if (ok) {
    window.setTimeout(() => {
      copiedRequestId.value = false;
    }, 1500);
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented) return;
  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && !event.altKey && key === 's') {
    event.preventDefault();
    requestSave();
  }
}

onMounted(() => {
  clock = setInterval(() => {
    now.value = Date.now();
  }, 500);
  if (typeof window !== 'undefined') window.addEventListener('keydown', onKeydown);
});

onBeforeUnmount(() => {
  if (clock) clearInterval(clock);
  if (typeof window !== 'undefined') window.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <div class="ces u-col u-gap-3" tabindex="-1" @keydown.esc="onEscape">
    <header class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
      <h2 style="margin: 0; font-size: 1.15rem">{{ title }}</h2>
      <span
        v-if="draft.dirty && !draft.saving"
        class="dirty-dot"
        role="img"
        aria-label="Unsaved changes"
      />
      <Tag
        v-for="badge in badges.slice(0, 3)"
        :key="badge.label"
        :value="badge.label"
        :severity="badge.severity ?? 'secondary'"
      />
      <span v-if="subtitle" class="u-muted" style="font-size: 0.875rem">{{ subtitle }}</span>
    </header>

    <div class="u-flex u-grow u-gap-3" style="min-height: 0; overflow: hidden">
      <nav
        v-if="sections.length > 0"
        class="u-col u-gap-1"
        aria-label="Editor sections"
        style="flex: none; min-width: 8.5rem"
      >
        <button
          v-for="section in sections"
          :key="section.id"
          type="button"
          class="ces-nav"
          :class="{ 'ces-nav--active': section.id === currentSection }"
          :aria-current="section.id === currentSection ? 'true' : undefined"
          @click="emit('update:activeSection', section.id)"
        >
          {{ section.label }}
        </button>
      </nav>

      <div class="u-col u-gap-3 u-grow u-scroll-y">
        <Message
          v-if="conflict"
          severity="warn"
          :closable="false"
          role="alert"
          aria-live="assertive"
        >
          <div class="u-col u-gap-2">
            <strong>Changed elsewhere</strong>
            <span>
              This item was modified on the server while you were editing. Reload to take the
              server version, or overwrite it with your edits.
            </span>
            <div class="u-flex u-gap-2" style="flex-wrap: wrap">
              <Button
                label="Reload"
                size="small"
                severity="secondary"
                outlined
                :disabled="draft.saving"
                @click="emit('reload')"
              />
              <Button
                label="Overwrite"
                size="small"
                severity="warn"
                :disabled="draft.saving"
                @click="emit('overwrite')"
              />
            </div>
          </div>
        </Message>

        <Message
          v-if="requestError && !isConflictError"
          severity="error"
          :closable="false"
          role="alert"
        >
          <div class="u-col u-gap-1">
            <strong>{{ requestError.message }}</strong>
            <span v-if="requestError.requestId" class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <span class="u-muted">Request id:</span>
              <code>{{ requestError.requestId }}</code>
              <Button
                :label="copiedRequestId ? 'Copied' : 'Copy id'"
                size="small"
                text
                :aria-label="`Copy request id ${requestError.requestId}`"
                @click="copyRequestId"
              />
            </span>
            <div v-if="draft.dirty" class="u-flex u-gap-2">
              <Button
                label="Retry save"
                size="small"
                severity="danger"
                outlined
                :disabled="draft.saving"
                @click="requestSave"
              />
            </div>
          </div>
        </Message>

        <Message
          v-if="validationVisible"
          severity="error"
          :closable="false"
          role="alert"
        >
          <div class="u-col u-gap-1">
            <strong>Fix {{ issues.length }} issue{{ issues.length === 1 ? '' : 's' }} before saving</strong>
            <ul style="margin: 0; padding-left: 1.1rem">
              <li v-for="issue in issues" :key="issue.path">
                <button type="button" class="ces-issue" @click="focusIssue(issue)">
                  {{ issue.message }}
                </button>
              </li>
            </ul>
          </div>
        </Message>

        <slot :active-section="currentSection" :validation-visible="validationVisible" />
      </div>
    </div>

    <footer
      class="u-flex u-gap-2"
      style="
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        border-top: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
        padding-top: 0.5rem;
      "
    >
      <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
        <span
          class="u-flex u-gap-1"
          style="align-items: center; font-size: 0.875rem"
          role="status"
          aria-live="polite"
        >
          <span
            v-if="status.state === 'dirty'"
            class="dirty-dot"
            aria-hidden="true"
          />
          <span :class="status.state === 'error' ? '' : 'u-muted'">{{ status.label }}</span>
        </span>

        <Button
          v-for="command in secondaryCommands"
          :key="command.id"
          :label="command.label"
          size="small"
          severity="secondary"
          outlined
          :disabled="command.disabled || commandBusy || draft.saving"
          :title="command.reason"
          @click="command.onClick"
        />

        <Button
          v-if="destructive"
          :label="destructive.label"
          size="small"
          severity="danger"
          outlined
          :disabled="destructive.disabled || commandBusy"
          :title="destructive.disabledReason"
          @click="deleteOpen = true"
        />
      </div>

      <div v-if="!hideSave" class="u-flex u-gap-2" style="align-items: center">
        <Button
          v-if="canCancel"
          label="Cancel"
          size="small"
          severity="secondary"
          text
          :disabled="draft.saving"
          @click="requestCancel"
        />
        <Button
          :label="saveLabel"
          size="small"
          :loading="draft.saving"
          :disabled="saveDisabled || draft.saving"
          :title="saveDisabled && !draft.saving ? 'No unsaved changes' : 'Save (Ctrl/Cmd+S)'"
          @click="requestSave"
        />
      </div>
    </footer>

    <Dialog
      :visible="cancelGuardOpen"
      modal
      header="Unsaved changes"
      :style="{ width: 'min(30rem, 92vw)' }"
      @update:visible="(value: boolean) => { if (!value) onCancelStay(); }"
    >
      <p style="margin: 0">
        Save your changes before leaving this editor, discard them, or stay here.
      </p>
      <template #footer>
        <div class="u-flex u-gap-2" style="justify-content: flex-end; flex-wrap: wrap">
          <Button label="Stay" severity="secondary" text @click="onCancelStay" />
          <Button label="Discard" severity="danger" outlined @click="onCancelDiscard" />
          <Button label="Save and close" :loading="draft.saving" @click="onCancelSave" />
        </div>
      </template>
    </Dialog>

    <Dialog
      v-if="destructive"
      :visible="deleteOpen"
      modal
      :header="destructive.confirmTitle"
      :style="{ width: 'min(32rem, 92vw)' }"
      @update:visible="(value: boolean) => { deleteOpen = value; }"
    >
      <div class="u-col u-gap-2">
        <p style="margin: 0">{{ destructive.confirmMessage }}</p>
        <p v-if="destructive.note" class="u-muted" style="margin: 0">{{ destructive.note }}</p>
      </div>
      <template #footer>
        <div class="u-flex u-gap-2" style="justify-content: flex-end; flex-wrap: wrap">
          <Button label="Cancel" severity="secondary" text @click="deleteOpen = false" />
          <Button
            :label="destructive.label"
            severity="danger"
            :loading="commandBusy"
            @click="confirmDelete"
          />
        </div>
      </template>
    </Dialog>
  </div>
</template>

<style scoped>
.ces {
  min-height: 0;
  height: 100%;
  outline: none;
}
.ces-nav {
  text-align: left;
  padding: 0.4rem 0.6rem;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font: inherit;
}
.ces-nav:hover {
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.1));
}
.ces-nav--active {
  background: var(--p-highlight-background, rgba(127, 127, 127, 0.16));
  border-color: var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  font-weight: 600;
}
.ces-issue {
  background: transparent;
  border: none;
  padding: 0;
  color: inherit;
  text-decoration: underline;
  cursor: pointer;
  font: inherit;
  text-align: left;
}
</style>
