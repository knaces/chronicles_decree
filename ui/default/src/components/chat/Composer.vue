<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import { Button, Dialog, Menu, Select, Textarea, useConfirm, useToast } from 'openvue';
import {
  AngleDownIcon,
  ArrowUpIcon,
  BanIcon,
  StarFillIcon,
  StarIcon,
  TimesIcon,
  WindowMaximizeIcon,
} from '@/design';
import {
  useChatStore,
  useCollectionsStore,
  useSettingsStore,
  useUiStateStore,
  buildSendPayload,
} from '@/stores';
import type { JsonObject } from '@/contracts/common';
import type { QuickReply } from '@/contracts/wire.generated';
import { openOverlay } from '@/surfaces';
import { chatConnections } from '@/components/collections/collection-helpers';
import SlashMenu from './SlashMenu.vue';
import TokenMeter from './TokenMeter.vue';
import PayloadPreviewDialog from './PayloadPreviewDialog.vue';
import {
  IMAGE_MODES,
  SERVER_ONLY_COMMANDS,
  SLASH_COMMANDS,
  applySlashInsertion,
  buildSlashItems,
  describeCommandResult,
  findCommandDef,
  findSlashContext,
  insertAtCaret,
  parseImageArgs,
  parseSlashInput,
  rollDice,
  type ImageMode,
  type ParsedSlash,
  type SlashMenuItem,
} from './commands';

const props = defineProps<{
  selectionMode: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:selectionMode', value: boolean): void;
  (e: 'open-search', query: string): void;
}>();

const chat = useChatStore();
const settings = useSettingsStore();
const uiState = useUiStateStore();
const collections = useCollectionsStore();
const router = useRouter();
const toast = useToast();
const confirm = useConfirm();

// --- Element refs + caret ---------------------------------------------------

const textareaRef = ref<{ $el?: HTMLElement } | null>(null);
const overflowMenu = ref<{ toggle: (event: Event) => void } | null>(null);
const caret = ref(0);
const composing = ref(false);

function textareaElement(): HTMLTextAreaElement | null {
  const el = textareaRef.value?.$el;
  if (el && typeof (el as HTMLTextAreaElement).focus === 'function') {
    return el as HTMLTextAreaElement;
  }
  return null;
}

function focusTextarea(): void {
  textareaElement()?.focus();
}

function syncCaret(): void {
  const el = textareaElement();
  if (el && typeof el.selectionStart === 'number') {
    caret.value = el.selectionStart;
  } else {
    caret.value = chat.draftText.length;
  }
}

function applyDraftWithCaret(text: string, caretPosition: number): void {
  chat.setDraft(text);
  caret.value = caretPosition;
  slashDismissed.value = false;
  void nextTick(() => {
    const el = textareaElement();
    el?.focus();
    try {
      el?.setSelectionRange(caretPosition, caretPosition);
    } catch {
      // Some environments do not support selection ranges; ignore.
    }
    syncCaret();
  });
}

// --- Local composer state ---------------------------------------------------

const mode = ref<'chat' | 'image'>('chat');
const imageMode = ref<ImageMode>('scene');
const submitting = ref(false);
const composerError = ref('');
const composerInfo = ref('');

const hasText = computed(() => chat.draftText.trim().length > 0);
const textJobActive = computed(() =>
  chat.textJobs.some((job) => job.state === 'queued' || job.state === 'running'),
);

// --- Draft + restore chip ---------------------------------------------------

function onDraftInput(value: string | null | undefined): void {
  chat.setDraft(value ?? '');
  slashDismissed.value = false;
  composerInfo.value = '';
  if (composerError.value) composerError.value = '';
  void nextTick(syncCaret);
}

function onCompositionStart(): void {
  composing.value = true;
}

function onCompositionEnd(): void {
  composing.value = false;
  void nextTick(syncCaret);
}

const restoreChip = computed(() => chat.attemptRestore);

function restoreReplace(): void {
  const text = composeRestoreText();
  chat.acceptRestore();
  if (text) {
    caret.value = chat.draftText.length;
    void nextTick(() => {
      focusTextarea();
      syncCaret();
    });
  }
}

function composeRestoreText(): string | null {
  return restoreChip.value?.text ?? null;
}

function restoreInsert(): void {
  const text = restoreChip.value?.text;
  if (!text) return;
  const draft = chat.draftText;
  const start = caret.value > 0 && caret.value <= draft.length ? caret.value : draft.length;
  const applied = insertAtCaret(draft, start, start, text);
  chat.dismissRestore();
  applyDraftWithCaret(applied.text, applied.caret);
}

function restoreDismiss(): void {
  chat.dismissRestore();
}

// --- Quick replies ----------------------------------------------------------

const quickReplyList = computed<QuickReply[]>(() => {
  const entities = collections.listFor('quickReplies');
  return entities.map((entity) => ({
    id: String(entity.id ?? ''),
    name: String(entity.name ?? ''),
    shortcut: String(entity.shortcut ?? ''),
    text: String(entity.text ?? ''),
    category: typeof entity.category === 'string' ? entity.category : '',
    position: typeof entity.position === 'number' ? entity.position : 0,
    revision: typeof entity.revision === 'number' ? entity.revision : 0,
    created_at: typeof entity.created_at === 'number' ? entity.created_at : 0,
    updated_at: typeof entity.updated_at === 'number' ? entity.updated_at : 0,
  }));
});

function insertQuickReplyText(text: string, range?: { start: number; end: number }): void {
  const draft = chat.draftText;
  let start: number;
  let end: number;
  if (range) {
    start = range.start;
    end = range.end;
  } else if (caret.value > 0 && caret.value <= draft.length) {
    start = caret.value;
    end = caret.value;
  } else {
    start = draft.length;
    end = draft.length;
  }
  const applied = insertAtCaret(draft, start, end, text);
  applyDraftWithCaret(applied.text, applied.caret);
}

async function sendTextDirect(text: string): Promise<void> {
  if (submitting.value) return;
  const trimmed = text.trim();
  if (!trimmed) return;
  const previous = chat.draftText;
  chat.setDraft(text);
  submitting.value = true;
  composerError.value = '';
  composerInfo.value = '';
  const res = await chat.send();
  submitting.value = false;
  if (!res.ok) {
    if (previous !== text || previous.trim().length === 0) chat.setDraft(previous);
    composerError.value = res.reason ?? res.error?.message ?? 'Send failed';
    void nextTick(focusTextarea);
    return;
  }
  // Preserve the user's prior draft; when it was empty, the store clears the
  // attempt text on acceptance (draft stays equal to the attempt until then).
  if (previous.trim().length > 0 && chat.draftText !== previous) {
    chat.setDraft(previous);
  }
}

function onQuickReplyChip(reply: QuickReply): void {
  if (uiState.prefs.quickReplySend === 'send' && !chat.isGenerating) {
    void sendTextDirect(reply.text);
    return;
  }
  insertQuickReplyText(reply.text);
}

// --- Slash menu -------------------------------------------------------------

const slashDismissed = ref(false);

const slashContext = computed(() =>
  mode.value === 'chat' ? findSlashContext(chat.draftText, caret.value) : null,
);

const slashItems = computed<SlashMenuItem[]>(() => {
  if (!slashContext.value) return [];
  return buildSlashItems(slashContext.value.query, quickReplyList.value);
});

const slashOpen = computed(
  () => !slashDismissed.value && slashContext.value !== null && slashItems.value.length > 0,
);

const slashIndex = ref(0);

watch(slashItems, () => {
  slashIndex.value = 0;
});

watch(
  () => [chat.draftText, caret.value] as const,
  () => {
    slashDismissed.value = false;
    if (slashIndex.value >= slashItems.value.length) slashIndex.value = 0;
  },
);

function moveSlash(delta: -1 | 1): void {
  const total = slashItems.value.length;
  if (total === 0) return;
  slashIndex.value = (slashIndex.value + delta + total) % total;
}

function chooseActiveSlash(): void {
  const item = slashItems.value[slashIndex.value];
  if (item) selectSlashItem(item);
}

function selectSlashItem(item: SlashMenuItem): void {
  const context = slashContext.value;
  if (!context) return;
  if (item.kind === 'command') {
    const def = findCommandDef(item.target);
    if (!def) return;
    const applied = applySlashInsertion(
      chat.draftText,
      context.start,
      context.end,
      `/${def.name} `,
    );
    applyDraftWithCaret(applied.text, applied.caret);
    return;
  }
  const reply = quickReplyList.value.find((candidate) => candidate.id === item.target);
  if (!reply) return;
  if (uiState.prefs.quickReplySend === 'send' && !chat.isGenerating) {
    const applied = applySlashInsertion(chat.draftText, context.start, context.end, '');
    chat.setDraft(applied.text);
    void sendTextDirect(reply.text);
    return;
  }
  const applied = applySlashInsertion(chat.draftText, context.start, context.end, reply.text);
  applyDraftWithCaret(applied.text, applied.caret);
}

// --- Sending / stopping -----------------------------------------------------

const stopDisabled = computed(
  () =>
    submitting.value ||
    !chat.canStop ||
    chat.composerPhase === 'stopping' ||
    chat.composerPhase === 'stop_and_send_pending',
);

const stopAndSendDisabled = computed(
  () =>
    submitting.value ||
    chat.composerPhase === 'stopping' ||
    chat.composerPhase === 'stop_and_send_pending',
);

const stopLabel = computed(() => {
  if (chat.composerPhase === 'stopping') return 'Stopping...';
  if (chat.composerPhase === 'stop_and_send_pending') return 'Queued...';
  return 'Stop';
});

const primaryAction = computed<'send' | 'stop' | 'stop_and_send'>(() => {
  if (chat.isGenerating) {
    if (chat.sendState === 'running_with_text') return 'stop_and_send';
    return 'stop';
  }
  return 'send';
});

const imageCanSend = computed(
  () =>
    hasText.value &&
    !submitting.value &&
    chat.sendState !== 'offline' &&
    chat.sendState !== 'blocked',
);

const primaryLabel = computed(() => {
  if (mode.value === 'image') return 'Generate image';
  if (primaryAction.value === 'send') return 'Send';
  if (primaryAction.value === 'stop') return stopLabel.value;
  if (chat.composerPhase === 'stop_and_send_pending') return 'Queued...';
  if (chat.composerPhase === 'stopping') return 'Stopping...';
  return 'Stop & Send';
});

const primaryDisabled = computed(() => {
  if (mode.value === 'image') return !imageCanSend.value;
  if (primaryAction.value === 'send') return !chat.canSend || submitting.value;
  if (primaryAction.value === 'stop') return stopDisabled.value;
  return stopAndSendDisabled.value;
});

const primaryLoading = computed(() => submitting.value);

const primarySeverity = computed<'secondary' | undefined>(() => {
  if (mode.value === 'image') return undefined;
  if (primaryAction.value === 'send') return undefined;
  if (primaryAction.value === 'stop') return 'secondary';
  return undefined;
});

const statusReason = computed(() => {
  if (
    chat.sendState === 'offline' ||
    chat.sendState === 'blocked' ||
    chat.sendState === 'no_connection' ||
    chat.sendState === 'queued'
  ) {
    return chat.sendDisabledReason;
  }
  if (chat.sendState === 'running_with_text') {
    return 'Generation in progress. Enter adds a new line; Stop & Send queues your message after stopping.';
  }
  return null;
});

const displayedError = computed(() => {
  if (composerError.value) return composerError.value;
  if (chat.error) return chat.error.message;
  return '';
});

const displayedRequestId = computed(() => {
  if (!composerError.value && chat.error?.requestId) return chat.error.requestId;
  return null;
});

function dismissError(): void {
  composerError.value = '';
  if (chat.error) chat.clearError();
}

const showConnectionWarning = computed(
  () => settings.loaded && chat.connectionValidity === 'missing',
);

// Payload preview (debug preference)
const previewVisible = ref(false);
const previewPayload = ref<JsonObject | null>(null);

async function doSend(): Promise<void> {
  if (submitting.value) return;
  submitting.value = true;
  composerError.value = '';
  composerInfo.value = '';
  const res = await chat.send();
  submitting.value = false;
  if (!res.ok) {
    composerError.value = res.reason ?? res.error?.message ?? 'Send failed';
    const err = res.error;
    if (err && (err.code === 'busy' || err.status === 409)) void chat.resyncChat();
    void nextTick(focusTextarea);
  }
}

async function doStopAndSend(): Promise<void> {
  if (submitting.value) return;
  submitting.value = true;
  composerError.value = '';
  composerInfo.value = '';
  const res = await chat.stopAndSend();
  submitting.value = false;
  if (!res.ok) {
    composerError.value = res.reason ?? res.error?.message ?? 'Stop & Send failed';
    void nextTick(focusTextarea);
  }
}

function confirmStopAndSend(): void {
  if (stopAndSendDisabled.value) return;
  if (chat.connectionValidity === 'missing') {
    composerError.value =
      'No valid chat connection is selected. Pick one in settings before sending.';
    return;
  }
  if (!uiState.prefs.confirmStop) {
    void doStopAndSend();
    return;
  }
  confirm.require({
    header: 'Stop & Send',
    message:
      'Stop the current generation and send this message once it settles? The draft stays until the send is accepted.',
    acceptProps: { label: 'Stop & Send' },
    rejectProps: { label: 'Cancel', severity: 'secondary', text: true },
    accept: () => {
      void doStopAndSend();
    },
  });
}

async function onStopClick(): Promise<void> {
  if (stopDisabled.value) return;
  composerError.value = '';
  const res = await chat.stop();
  if (!res.ok) {
    composerError.value = res.reason ?? res.error?.message ?? 'Stop failed';
  }
}

async function sendCurrentText(): Promise<void> {
  if (!hasText.value) return;
  if (chat.isGenerating) {
    confirmStopAndSend();
    return;
  }
  if (!chat.canSend) {
    composerError.value = chat.sendDisabledReason ?? 'Cannot send right now';
    void nextTick(focusTextarea);
    return;
  }
  if (uiState.prefs.debug.payloadPreview) {
    previewPayload.value = {
      type: 'send',
      payload: buildSendPayload(chat.draftText.trim()),
    };
    previewVisible.value = true;
    return;
  }
  await doSend();
}

function onPreviewConfirm(): void {
  previewVisible.value = false;
  const payload = previewPayload.value;
  previewPayload.value = null;
  if (!payload) return;
  void doSend();
}

// --- Image job + dialogs ----------------------------------------------------

const imageModeOptions = IMAGE_MODES.map((value) => ({
  value,
  label: `${value.charAt(0).toUpperCase()}${value.slice(1)}`,
}));

const modeOptions = [
  { value: 'chat', label: 'Chat' },
  { value: 'image', label: 'Image' },
];

async function runImageJob(
  args: { mode: ImageMode; prompt: string },
  originalDraft: string | null,
  surface: 'composer' | 'dialog' = 'composer',
): Promise<boolean> {
  if (submitting.value) return false;
  const prompt = args.prompt.trim();
  if (!prompt) {
    if (surface === 'dialog') imageDialogError.value = 'Enter a prompt for the image.';
    else composerError.value = 'Enter a prompt for the image.';
    return false;
  }
  submitting.value = true;
  if (surface === 'composer') composerError.value = '';
  const res = await chat.generateImage({ mode: args.mode, prompt });
  submitting.value = false;
  if (!res.ok) {
    const message = res.reason ?? res.error?.message ?? 'Image generation failed';
    if (surface === 'dialog') imageDialogError.value = message;
    else composerError.value = message;
    return false;
  }
  if (originalDraft !== null && chat.draftText === originalDraft) {
    chat.setDraft('');
  }
  toast.add({ severity: 'info', summary: 'Image generation queued', life: 2500 });
  return true;
}

const imageDialogVisible = ref(false);
const imageDialogMode = ref<ImageMode>('scene');
const imageDialogPrompt = ref('');
const imageDialogError = ref('');
let imageDialogOriginalDraft: string | null = null;

function openImageDialog(modeArg: ImageMode, prompt: string, originalDraft: string | null): void {
  imageDialogMode.value = modeArg;
  imageDialogPrompt.value = prompt;
  imageDialogError.value = '';
  imageDialogOriginalDraft = originalDraft;
  imageDialogVisible.value = true;
}

async function submitImageDialog(): Promise<void> {
  if (submitting.value) return;
  imageDialogError.value = '';
  const ok = await runImageJob(
    { mode: imageDialogMode.value, prompt: imageDialogPrompt.value },
    imageDialogOriginalDraft,
    'dialog',
  );
  if (ok) {
    imageDialogVisible.value = false;
    imageDialogOriginalDraft = null;
  }
}

function onImageDialogPromptInput(value: string | null | undefined): void {
  imageDialogPrompt.value = value ?? '';
  imageDialogError.value = '';
}

function onImageModeChange(value: string | null | undefined): void {
  if (value === 'scene' || value === 'focus' || value === 'raw' || value === 'edit') {
    imageMode.value = value;
  }
}

function onDialogImageModeChange(value: string | null | undefined): void {
  if (value === 'scene' || value === 'focus' || value === 'raw' || value === 'edit') {
    imageDialogMode.value = value;
  }
}

function onModeChange(value: string | null | undefined): void {
  if (value === 'chat' || value === 'image') {
    mode.value = value;
    slashDismissed.value = false;
    void nextTick(syncCaret);
  }
}

// --- Slash submission -------------------------------------------------------

function clearIfUnchanged(originalDraft: string): void {
  if (chat.draftText === originalDraft) chat.setDraft('');
}

async function handleSlashSubmission(parsed: ParsedSlash): Promise<void> {
  const originalDraft = chat.draftText;
  if (parsed.name === 'lastreply') {
    composerError.value =
      '/lastreply is a server/rule-only command and cannot be run from the composer.';
    void nextTick(focusTextarea);
    return;
  }
  const def = findCommandDef(parsed.name);
  const canonical = def?.name ?? parsed.name;
  switch (canonical) {
    case 'image': {
      const args = parseImageArgs(parsed.args);
      if (!args.prompt) {
        openImageDialog(args.mode, '', originalDraft);
        return;
      }
      const ok = await runImageJob(
        { mode: args.mode, prompt: args.prompt },
        originalDraft,
        'composer',
      );
      if (!ok) void nextTick(focusTextarea);
      return;
    }
    case 'party': {
      if (submitting.value) return;
      submitting.value = true;
      composerError.value = '';
      const res = await chat.generateParty();
      submitting.value = false;
      if (res.ok) {
        clearIfUnchanged(originalDraft);
        toast.add({ severity: 'info', summary: 'Party generation queued', life: 2500 });
      } else {
        composerError.value = res.reason ?? res.error?.message ?? 'Party generation failed';
        void nextTick(focusTextarea);
      }
      return;
    }
    case 'search': {
      clearIfUnchanged(originalDraft);
      emit('open-search', parsed.args);
      return;
    }
    case 'roll': {
      const outcome = rollDice(parsed.args);
      if (!outcome.ok) {
        composerError.value = outcome.error;
        void nextTick(focusTextarea);
        return;
      }
      applyDraftWithCaret(outcome.text, outcome.text.length);
      composerInfo.value = `Roll resolved to ${outcome.text}. Press Enter to send.`;
      return;
    }
    case 'db':
    default: {
      if (submitting.value) return;
      submitting.value = true;
      composerError.value = '';
      const commandText = parsed.args ? `/${canonical} ${parsed.args}` : `/${canonical}`;
      const res = await chat.runCommand(commandText);
      submitting.value = false;
      if (!res) {
        composerError.value = chat.commandError?.message ?? 'Command failed';
        void nextTick(focusTextarea);
        return;
      }
      const described = describeCommandResult(res);
      if (!described.ok) {
        composerError.value = described.text;
        void nextTick(focusTextarea);
        return;
      }
      clearIfUnchanged(originalDraft);
      composerInfo.value = described.text;
      const summary = described.text.replace(/\s+/g, ' ').trim();
      toast.add({
        severity: 'info',
        summary: `/${canonical}`,
        detail: summary.length > 140 ? `${summary.slice(0, 137)}...` : summary,
        life: 4000,
      });
      return;
    }
  }
}

async function submitDraft(): Promise<void> {
  if (submitting.value) return;
  if (mode.value === 'image') {
    if (!hasText.value) return;
    const original = chat.draftText;
    await runImageJob(
      { mode: imageMode.value, prompt: original },
      original,
      'composer',
    );
    return;
  }
  const parsed = parseSlashInput(chat.draftText);
  if (parsed) {
    await handleSlashSubmission(parsed);
    return;
  }
  await sendCurrentText();
}

async function forceSend(): Promise<void> {
  if (submitting.value) return;
  if (chat.isGenerating) {
    if (!hasText.value) return;
    await doStopAndSend();
    return;
  }
  if (mode.value === 'chat' && parseSlashInput(chat.draftText)) {
    await submitDraft();
    return;
  }
  await submitDraft();
}

function onPrimaryClick(): void {
  if (primaryDisabled.value) return;
  if (mode.value === 'image') {
    void submitDraft();
    return;
  }
  if (primaryAction.value === 'send') {
    void submitDraft();
    return;
  }
  if (primaryAction.value === 'stop') {
    void onStopClick();
    return;
  }
  confirmStopAndSend();
}

const showPlainStop = computed(
  () => primaryAction.value === 'stop_and_send' && chat.composerPhase === 'running',
);

// --- Textarea keyboard ------------------------------------------------------

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing || composing.value) return;
  if (slashOpen.value) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveSlash(1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveSlash(-1);
      return;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      chooseActiveSlash();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      slashDismissed.value = true;
      return;
    }
  }
  if (event.key === 'Escape') {
    if (composerInfo.value) composerInfo.value = '';
    return;
  }
  if (event.key !== 'Enter') return;
  if (event.shiftKey) return;
  if (event.ctrlKey || event.metaKey) {
    event.preventDefault();
    void forceSend();
    return;
  }
  if (chat.isGenerating) return; // Enter inserts a newline while generating.
  event.preventDefault();
  void submitDraft();
}

// --- Connection / settings / overlays / overflow ----------------------------

const connectionOptions = computed(() =>
  chatConnections(settings.connections).map((connection) => {
    const model = connection.model || 'no model';
    const ctx = connection.context_size ? ` (${connection.context_size} ctx)` : '';
    const disabled = connection.enabled === false ? ' [disabled]' : '';
    return {
      value: connection.id,
      label: `${connection.name} - ${model}${ctx}${disabled}`,
    };
  }),
);

const connectionLocked = computed(() => textJobActive.value);

async function onConnectionSelect(value: string | null | undefined): Promise<void> {
  if (!value || value === chat.selectedConnectionId) return;
  const ok = await chat.setConnection(value);
  if (!ok) {
    toast.add({
      severity: 'error',
      summary: 'Could not change connection',
      detail: chat.error?.message ?? 'Unknown error',
      life: 4000,
    });
  }
}

const hasStarred = computed(() => chat.starred.some((note) => note.enabled !== false));

function openStarred(): void {
  openOverlay('starred', {
    surfaceId: 'starred',
    chatId: chat.activeChatId ?? undefined,
  });
}

function openChatSettings(): void {
  openOverlay('chat-settings', {
    surfaceId: 'chat-settings',
    chatId: chat.activeChatId ?? undefined,
  });
}

const helpVisible = ref(false);

interface OverflowItem {
  label?: string;
  separator?: boolean;
  command?: () => void;
}

const overflowItems = computed<OverflowItem[]>(() => {
  const confirmStop = uiState.prefs.confirmStop;
  const payloadPreview = uiState.prefs.debug.payloadPreview;
  return [
    {
      label: 'Manage quick replies',
      command: () => {
        void router.push('/settings/quick-replies');
      },
    },
    { separator: true },
    {
      label: `Confirm Stop & Send: ${confirmStop ? 'On' : 'Off'}`,
      command: () => {
        void uiState.setPref('confirmStop', !confirmStop);
      },
    },
    {
      label: `Select posts: ${props.selectionMode ? 'On' : 'Off'}`,
      command: () => {
        emit('update:selectionMode', !props.selectionMode);
      },
    },
    {
      label: `Payload preview: ${payloadPreview ? 'On' : 'Off'}`,
      command: () => {
        void uiState.setPref('debug', {
          ...uiState.prefs.debug,
          payloadPreview: !payloadPreview,
        });
      },
    },
    { separator: true },
    {
      label: 'Commands help',
      command: () => {
        helpVisible.value = true;
      },
    },
  ];
});

function openOverflow(event: Event): void {
  overflowMenu.value?.toggle(event);
}

function onCommandsHelpKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    helpVisible.value = false;
  }
}

function onSlashHover(index: number): void {
  slashIndex.value = index;
}

function onHelpVisible(value: boolean): void {
  helpVisible.value = value;
}

function onImageDialogVisible(value: boolean): void {
  imageDialogVisible.value = value;
}

function closeHelpDialog(): void {
  helpVisible.value = false;
}

function closeImageDialog(): void {
  if (submitting.value) return;
  imageDialogVisible.value = false;
}

onMounted(() => {
  void settings.ensureLoaded();
  void collections.ensureLoaded('quickReplies');
  caret.value = chat.draftText.length;
});
</script>

<template>
  <section class="composer u-col u-gap-2" aria-label="Message composer">
    <!-- Restore chip for a pre-seal failure attempt -->
    <div v-if="restoreChip" class="restore-chip u-flex u-gap-2" role="status">
      <span class="u-grow restore-chip__text">
        Unsent message available:
        <span class="u-muted u-truncate restore-chip__preview">{{ restoreChip.text }}</span>
      </span>
      <div class="u-flex u-gap-1 restore-chip__actions">
        <Button
          v-if="hasText"
          size="small"
          text
          label="Insert"
          @click="restoreInsert"
        />
        <Button
          size="small"
          text
          :label="hasText ? 'Replace' : 'Restore'"
          @click="restoreReplace"
        />
        <Button
          size="small"
          text
          rounded
          aria-label="Dismiss restore suggestion"
          v-tooltip.top="'Dismiss'"
          @click="restoreDismiss"
        >
          <TimesIcon width="14" height="14" aria-hidden="true" />
        </Button>
      </div>
    </div>

    <!-- Quick reply chips -->
    <div
      v-if="quickReplyList.length > 0"
      class="quick-replies u-flex u-gap-2"
      role="group"
      aria-label="Quick replies"
    >
      <Button
        v-for="reply in quickReplyList"
        :key="reply.id"
        size="small"
        rounded
        outlined
        severity="secondary"
        :label="reply.name"
        :aria-label="`Quick reply ${reply.name} (/${reply.shortcut})`"
        v-tooltip.top="`/${reply.shortcut}: ${uiState.prefs.quickReplySend === 'send' ? 'send' : 'insert'}`"
        @click="onQuickReplyChip(reply)"
      />
    </div>

    <div class="composer__input-wrap">
      <SlashMenu
        v-if="slashOpen"
        :items="slashItems"
        :active-index="slashIndex"
        list-id="composer-slash-menu"
        @select="selectSlashItem"
        @hover="onSlashHover"
      />
      <Textarea
        ref="textareaRef"
        :model-value="chat.draftText"
        auto-resize
        rows="1"
        fluid
        class="composer__textarea"
        :placeholder="mode === 'image' ? 'Describe the image to generate...' : 'Write a message... (/ for commands)'"
        aria-label="Message text"
        :aria-controls="slashOpen ? 'composer-slash-menu' : undefined"
        :aria-expanded="slashOpen"
        aria-autocomplete="list"
        @update:model-value="onDraftInput"
        @keydown="onKeydown"
        @keyup="syncCaret"
        @click="syncCaret"
        @focus="syncCaret"
        @compositionstart="onCompositionStart"
        @compositionend="onCompositionEnd"
      />
    </div>

    <div v-if="displayedError" class="composer__error u-flex u-gap-2" role="alert">
      <span class="u-grow">
        {{ displayedError }}
        <template v-if="displayedRequestId"> (request {{ displayedRequestId }})</template>
      </span>
      <Button
        size="small"
        text
        rounded
        aria-label="Dismiss error"
        @click="dismissError"
      >
        <TimesIcon width="14" height="14" aria-hidden="true" />
      </Button>
    </div>

    <div v-if="composerInfo" class="composer__info" role="status">
      {{ composerInfo }}
    </div>

    <div v-if="showConnectionWarning" class="composer__warning u-flex u-gap-2" role="alert">
      <span>
        No valid chat connection is selected. Sending is blocked until you pick one.
      </span>
      <RouterLink to="/settings/connections" class="composer__link">
        Open connection settings
      </RouterLink>
    </div>

    <div v-if="statusReason" class="composer__reason u-muted" role="status">
      {{ statusReason }}
    </div>

    <div class="composer__row u-flex u-gap-2">
      <div class="u-flex u-gap-2 composer__selects">
        <Select
          :model-value="chat.selectedConnectionId"
          :options="connectionOptions"
          option-label="label"
          option-value="value"
          placeholder="Connection"
          size="small"
          :disabled="connectionLocked"
          aria-label="Chat connection"
          v-tooltip.top="connectionLocked ? 'Connection is locked while a text generation is active' : 'Chat connection'"
          @update:model-value="onConnectionSelect"
        />
        <Select
          :model-value="mode"
          :options="modeOptions"
          option-label="label"
          option-value="value"
          size="small"
          aria-label="Composer mode"
          @update:model-value="onModeChange"
        />
        <Select
          v-if="mode === 'image'"
          :model-value="imageMode"
          :options="imageModeOptions"
          option-label="label"
          option-value="value"
          size="small"
          aria-label="Image mode"
          @update:model-value="onImageModeChange"
        />
      </div>

      <TokenMeter :text="chat.draftText" :connection-id="chat.selectedConnectionId" />

      <span class="u-grow" />

      <div class="u-flex u-gap-1 composer__tools">
        <Button
          size="small"
          text
          :aria-label="hasStarred ? 'Open starred notes (active notes)' : 'Open starred notes'"
          v-tooltip.top="'Starred notes'"
          @click="openStarred"
        >
          <StarFillIcon v-if="hasStarred" width="14" height="14" aria-hidden="true" />
          <StarIcon v-else width="14" height="14" aria-hidden="true" />
          <span>Starred</span>
        </Button>

        <Button
          size="small"
          text
          aria-label="Open chat settings"
          v-tooltip.top="'Chat settings'"
          @click="openChatSettings"
        >
          <WindowMaximizeIcon width="14" height="14" aria-hidden="true" />
          <span>Chat settings</span>
        </Button>

        <Button
          size="small"
          text
          rounded
          aria-label="More composer actions"
          aria-haspopup="menu"
          v-tooltip.top="'More actions'"
          @click="openOverflow"
        >
          <AngleDownIcon width="14" height="14" aria-hidden="true" />
        </Button>
        <Menu ref="overflowMenu" :model="overflowItems" popup />

        <Button
          v-if="showPlainStop"
          size="small"
          severity="secondary"
          outlined
          :disabled="stopDisabled"
          label="Stop"
          aria-label="Stop generation without sending"
          @click="onStopClick"
        />

        <Button
          class="composer__primary"
          :label="primaryLabel"
          :severity="primarySeverity"
          :loading="primaryLoading"
          :disabled="primaryDisabled"
          :aria-label="primaryLabel"
          @click="onPrimaryClick"
        >
          <template v-if="!primaryLoading" #icon>
            <BanIcon v-if="primaryAction !== 'send' && mode !== 'image'" width="14" height="14" aria-hidden="true" />
            <ArrowUpIcon v-else width="14" height="14" aria-hidden="true" />
          </template>
        </Button>
      </div>
    </div>

    <p class="u-muted composer__hint">
      Enter sends, Shift+Enter adds a line, Ctrl+Enter forces send, / opens commands and quick replies.
    </p>

    <!-- Commands help dialog -->
    <Dialog
      :visible="helpVisible"
      header="Composer commands and keys"
      :modal="true"
      :draggable="false"
      :style="{ width: 'min(34rem, 94vw)' }"
      @update:visible="onHelpVisible"
      @keydown="onCommandsHelpKeydown"
    >
      <div class="u-col u-gap-2 composer-help">
        <h3 class="composer-help__heading">Commands</h3>
        <ul class="composer-help__list">
          <li v-for="cmd in SLASH_COMMANDS" :key="cmd.name">
            <code>{{ cmd.usage }}</code> &mdash; {{ cmd.summary }}
          </li>
        </ul>
        <h3 class="composer-help__heading">Server / rule-only commands</h3>
        <ul class="composer-help__list">
          <li v-for="cmd in SERVER_ONLY_COMMANDS" :key="cmd.name">
            <code>/{{ cmd.name }}</code> &mdash; {{ cmd.note }}
          </li>
        </ul>
        <h3 class="composer-help__heading">Keyboard</h3>
        <ul class="composer-help__list">
          <li><kbd>Enter</kbd>: send or run a command (adds a new line while generating)</li>
          <li><kbd>Shift+Enter</kbd>: insert a new line</li>
          <li><kbd>Ctrl+Enter</kbd>: force send (Stop &amp; Send while generating)</li>
          <li><kbd>/</kbd>: open the command and quick-reply menu at the caret</li>
          <li><kbd>Esc</kbd>: close the menu or dialog</li>
        </ul>
        <p class="u-muted composer-help__note">
          Quick replies insert at the caret or send directly according to your preference.
          <code>/roll</code> resolves on the client and replaces the command with the result text in
          the composer before sending. <code>/image</code> supports scene, focus, raw, and edit modes.
        </p>
      </div>
      <template #footer>
        <div class="u-flex composer__dialog-footer">
          <Button label="Close" text @click="closeHelpDialog" />
        </div>
      </template>
    </Dialog>

    <!-- Image command dialog -->
    <Dialog
      :visible="imageDialogVisible"
      header="Generate image"
      :modal="true"
      :draggable="false"
      :style="{ width: 'min(30rem, 94vw)' }"
      @update:visible="onImageDialogVisible"
    >
      <div class="u-col u-gap-2">
        <div class="u-col u-gap-1">
          <label class="u-muted composer__label" for="image-dialog-mode">Mode</label>
          <Select
            input-id="image-dialog-mode"
            :model-value="imageDialogMode"
            :options="imageModeOptions"
            option-label="label"
            option-value="value"
            fluid
            :disabled="submitting"
            @update:model-value="onDialogImageModeChange"
          />
        </div>
        <div class="u-col u-gap-1">
          <label class="u-muted composer__label" for="image-dialog-prompt">Prompt</label>
          <Textarea
            id="image-dialog-prompt"
            :model-value="imageDialogPrompt"
            auto-resize
            rows="3"
            fluid
            placeholder="Describe the image..."
            :disabled="submitting"
            @update:model-value="onImageDialogPromptInput"
          />
        </div>
        <p v-if="imageDialogError" class="composer__error-text" role="alert">
          {{ imageDialogError }}
        </p>
      </div>
      <template #footer>
        <div class="u-flex u-gap-2 composer__dialog-footer">
          <Button
            label="Cancel"
            text
            severity="secondary"
            :disabled="submitting"
            @click="closeImageDialog"
          />
          <Button
            label="Generate"
            :loading="submitting"
            :disabled="submitting || !imageDialogPrompt.trim()"
            @click="submitImageDialog"
          />
        </div>
      </template>
    </Dialog>

    <PayloadPreviewDialog
      v-model:visible="previewVisible"
      :payload="previewPayload"
      :sending="submitting"
      @confirm="onPreviewConfirm"
    />
  </section>
</template>

<style scoped>
.composer {
  position: relative;
  padding: 0.5rem 0.75rem 0.65rem;
  border-top: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  background: var(--p-content-background, transparent);
}
.composer__input-wrap {
  position: relative;
}
.composer__textarea {
  min-height: 2.5rem;
}
.composer__row {
  align-items: center;
  flex-wrap: wrap;
}
.composer__selects {
  align-items: center;
  flex-wrap: wrap;
}
.composer__tools {
  align-items: center;
  flex-wrap: wrap;
}
.composer__primary {
  min-width: 8rem;
  justify-content: center;
}
.composer__error {
  align-items: flex-start;
  padding: 0.4rem 0.55rem;
  border-radius: 6px;
  border: 1px solid var(--p-message-error-border-color, rgba(220, 38, 38, 0.4));
  background: var(--p-message-error-background, rgba(220, 38, 38, 0.08));
  color: var(--p-message-error-color, #991b1b);
  font-size: 0.85rem;
}
.composer__error-text {
  margin: 0;
  color: var(--p-message-error-color, #b91c1c);
  font-size: 0.85rem;
}
.composer__info {
  padding: 0.4rem 0.55rem;
  border-radius: 6px;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.05));
  font-size: 0.82rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.composer__warning {
  align-items: center;
  flex-wrap: wrap;
  padding: 0.4rem 0.55rem;
  border-radius: 6px;
  border: 1px solid var(--p-message-warn-border-color, rgba(202, 138, 4, 0.45));
  background: var(--p-message-warn-background, rgba(234, 179, 8, 0.12));
  font-size: 0.82rem;
}
.composer__link {
  color: var(--p-primary-color, #3b82f6);
  text-decoration: underline;
}
.composer__reason {
  font-size: 0.78rem;
}
.composer__hint {
  margin: 0;
  font-size: 0.72rem;
}
.composer__label {
  font-size: 0.8rem;
}
.composer__dialog-footer {
  justify-content: flex-end;
  width: 100%;
}
.restore-chip {
  align-items: center;
  padding: 0.4rem 0.55rem;
  border-radius: 6px;
  border: 1px solid var(--p-message-warn-border-color, rgba(202, 138, 4, 0.45));
  background: var(--p-message-warn-background, rgba(234, 179, 8, 0.12));
  font-size: 0.82rem;
  flex-wrap: wrap;
}
.restore-chip__text {
  min-width: 0;
}
.restore-chip__preview {
  display: inline-block;
  max-width: 22rem;
  vertical-align: bottom;
}
.restore-chip__actions {
  align-items: center;
  flex: none;
}
.quick-replies {
  flex-wrap: wrap;
  align-items: center;
}
.composer-help__heading {
  margin: 0.25rem 0 0;
  font-size: 0.9rem;
}
.composer-help__list {
  margin: 0;
  padding-left: 1.2rem;
  font-size: 0.85rem;
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}
.composer-help__note {
  margin: 0;
  font-size: 0.8rem;
}
</style>
