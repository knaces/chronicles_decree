<script setup lang="ts">
// Chat composer surface: vendor UChatPrompt form/footer shell wrapping our own
// IME-safe UTextarea. Canonical geometry: optional quick-reply chips above the
// shell (they overflow into the menu when narrow), full-width autosizing
// textarea, then one footer row (overflow menu, commands trigger, Connection
// Select, draft token count, optional secondary Stop, primary action). Slash caret menu + trigger
// palette from one buildSlashItems source, draft restore chip above the prompt,
// and commands help / image job dialogs.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useElementSize, useMediaQuery } from '@vueuse/core';
import UAlert from '@nuxt/ui/components/Alert.vue';
import { useToast } from '@nuxt/ui/composables/useToast';
import UButton from '@nuxt/ui/components/Button.vue';
import UChatPrompt from '@nuxt/ui/components/ChatPrompt.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import type { TopBarMenuItem } from '@/components/container/types';
import {
  detectPlatform,
  formatKeyCombo,
  shortcutBlocked,
  shortcutKeys,
} from '@/app/hotkeys';
import { useDictation } from '@/composables/use-dictation';
import { useDisposed } from '@/composables/use-disposed';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { copyToClipboard } from '@/components/context/context-helpers';
import { icons } from '@/design/icons';
import { errorReason } from '@/shared/errors';
import type { UiError } from '@/stores/types';
import { entityDisplayName } from '@/shared/entities';
import { scopeFitsStyle } from '@/shared/instruction-scope';
import {
  useChatStore,
  useCollectionsStore,
  useMessageDraftStore,
  useSettingsStore,
  useAutoReadStore,
  useMusicStore,
  useSpeechStore,
  useUiStateStore,
} from '@/stores';
import CommandsHelpDialog from './CommandsHelpDialog.vue';
import ConnectionPicker from './ConnectionPicker.vue';
import DraftNotice from './DraftNotice.vue';
import PartyPauseButton from './PartyPauseButton.vue';
import PartyPausedTag from './PartyPausedTag.vue';
import PartyRunBar from './PartyRunBar.vue';
import ImageJobDialog from './ImageJobDialog.vue';
import MusicButton from './MusicButton.vue';
import SlashMenu from './SlashMenu.vue';
import TokenCount from '@/components/tokens/TokenCount.vue';
import {
  applySlashInsertion,
  buildSlashItems,
  declaredCommands,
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
  type SlashQuickReply,
} from './commands';

const props = withDefaults(defineProps<{ selectionMode?: boolean }>(), {
  selectionMode: false,
});

const emit = defineEmits<{
  'update:selectionMode': [value: boolean];
  'open-search': [query: string];
}>();

const WIDE_PLACEHOLDER = 'Write a message... (/ for commands)';
// Vendor UTextarea autoresize grows `rows` when the placeholder wraps, so the
// narrow placeholder stays short enough for one line at 320px.
const NARROW_PLACEHOLDER = 'Write a message...';
const NO_CONNECTION_SEND_ERROR =
  'No valid chat connection is selected. Pick a connection or configure the Normal chat role.';
const STOP_AND_SEND_CONFIRM_MESSAGE =
  'Stop the current generation and send this message once it settles? The draft stays until the send is accepted.';
const IMAGE_DIALOG_PROMPT_ERROR = 'Enter a prompt for the image.';

// Tailwind `md` breakpoint (matches the chat narrow breakpoint): below it the
// inline quick actions overflow into the composer overflow menu.
const COMPOSER_NARROW_MEDIA_QUERY = '(max-width: 767px)';
/** Below this the connection's name no longer fits beside the buttons of a wide window. */
const COMPOSER_TIGHT_PX = 400;

// One source for every primary action label; the hidden sizer buttons render
// the same labels so the fixed-width cluster always covers the longest.
const PRIMARY_LABELS = {
  send: 'Send',
  stop: 'Stop',
  stopping: 'Stopping...',
  queued: 'Queued...',
  stopAndSend: 'Stop & Send',
} as const;

const chat = useChatStore();
const settings = useSettingsStore();
const uiState = useUiStateStore();
const speech = useSpeechStore();
const music = useMusicStore();
useAutoReadStore(); // lives where the messages show
const messageDraft = useMessageDraftStore();
const collections = useCollectionsStore();
const router = useRouter();
const guard = useDisposed();

const platform = detectPlatform();
const sendKeys = shortcutKeys('composer.send');
const newlineKeys = shortcutKeys('composer.newline');
const forceSendKeys = shortcutKeys('composer.forceSend');
const escapeKeys = shortcutKeys('composer.escape');
const hintId = useId();
const HINT_TEXT = `${formatKeyCombo(sendKeys, platform)} sends, ${formatKeyCombo(
  newlineKeys,
  platform,
)} adds a line, ${formatKeyCombo(forceSendKeys, platform)} forces send, / opens commands and quick replies.`;

// --- Element refs + caret ---------------------------------------------------

interface TextareaExposed {
  textareaRef?: HTMLTextAreaElement | null | { value?: HTMLTextAreaElement | null };
  autoResize?: () => void;
}

const textareaRef = ref<TextareaExposed | null>(null);
const textareaAnchor = ref<HTMLDivElement | null>(null);
// The text box counts its lines when it appears and on typing. Another width
// breaks the lines elsewhere, and right after loading it can be very narrow.
const { width: textWidth } = useElementSize(textareaAnchor);
watch(textWidth, () => textareaRef.value?.autoResize?.(), { flush: 'post' });
const narrowViewport = useMediaQuery(COMPOSER_NARROW_MEDIA_QUERY);
/** On a phone, or squeezed between side panels. */
const isNarrow = computed(
  () => narrowViewport.value || (textWidth.value > 0 && textWidth.value < COMPOSER_TIGHT_PX),
);
const placeholder = computed(() =>
  isNarrow.value ? NARROW_PLACEHOLDER : WIDE_PLACEHOLDER,
);
const commandsAnchor = ref<HTMLSpanElement | null>(null);
const caret = ref(0);
const selectionEnd = ref(0);
const composing = ref(false);

function textareaElement(): HTMLTextAreaElement | null {
  const exposed = textareaRef.value?.textareaRef;
  const candidate = exposed as { focus?: unknown; value?: unknown } | null | undefined;
  if (candidate && typeof candidate.focus === 'function') {
    return candidate as unknown as HTMLTextAreaElement;
  }
  if (
    candidate &&
    typeof candidate.value === 'object' &&
    candidate.value !== null &&
    typeof (candidate.value as { focus?: unknown }).focus === 'function'
  ) {
    return candidate.value as HTMLTextAreaElement;
  }
  return textareaAnchor.value?.querySelector('textarea') ?? null;
}

function focusTextarea(): void {
  try {
    textareaElement()?.focus();
  } catch {
    // Focus can fail in detached/headless environments; ignore.
  }
}

function clampIndex(value: number, text: string): number {
  if (!Number.isFinite(value)) return text.length;
  return Math.min(Math.max(0, Math.trunc(value)), text.length);
}

function syncCaret(): void {
  const el = textareaElement();
  if (el && typeof el.selectionStart === 'number') {
    caret.value = el.selectionStart;
    selectionEnd.value =
      typeof el.selectionEnd === 'number' ? el.selectionEnd : el.selectionStart;
  } else {
    caret.value = chat.draftText.length;
    selectionEnd.value = chat.draftText.length;
  }
}

function draftCaretStart(): number {
  return clampIndex(caret.value, chat.draftText);
}

function draftCaretEnd(): number {
  const start = draftCaretStart();
  const end = clampIndex(selectionEnd.value, chat.draftText);
  return end >= start ? end : start;
}

function selectRangeAt(position: number): void {
  const el = textareaElement();
  if (!el) return;
  try {
    el.setSelectionRange(position, position);
  } catch {
    // Some environments do not support selection ranges; ignore.
  }
}

function applyDraftWithCaret(text: string, caretPosition: number): void {
  chat.setDraft(text);
  caret.value = caretPosition;
  selectionEnd.value = caretPosition;
  slashDismissed.value = false;
  void nextTick(() => {
    focusTextarea();
    selectRangeAt(caretPosition);
    syncCaret();
  });
}

// --- Local composer state ---------------------------------------------------

const submitting = ref(false);
// A command that ends after its chat was left must not touch the next one's box.
let commandScope = 0;
onBeforeUnmount(() => {
  commandScope++;
});
const composerError = ref('');
const composerErrorRequestId = ref<string | null>(null);
/** About the text in the box, such as a roll that was filled in. */
const composerInfo = ref('');
const toast = useToast();

/** What a command did. In a toast, so the chat keeps its place. */
function announce(title: string): void {
  toast.add({ title, color: 'info' });
}

const outcome = useOutcomeToasts();
let dropFailure: (() => void) | null = null;

/** Why a command did not work, until it is closed or the next send: the text it is about stays in the box. */
function commandFailed(message: string, error?: UiError | null): void {
  dropFailedToast();
  dropFailure = outcome.failed(
    message,
    // The id only helps where the server itself went wrong.
    errorReason(error) ||
      (error?.requestId && (error.status ?? 0) >= 500 ? `Request ID: ${error.requestId}` : undefined),
  );
}

function openChatName(): string {
  return chat.chat?.name || 'Another chat';
}

/** A command that ended after its chat was left: only a failure is told, and which chat it was. */
function endedElsewhere(chatName: string, failure: string | null): void {
  if (failure) outcome.failed(`${chatName}: ${failure}`);
}

function dropFailedToast(): void {
  dropFailure?.();
  dropFailure = null;
}
const hasText = computed(() => chat.draftText.trim().length > 0);

function showComposerError(message: string, requestId?: string | null): void {
  composerError.value = message;
  composerErrorRequestId.value =
    typeof requestId === 'string' && requestId.length > 0 ? requestId : null;
}

function clearComposerError(): void {
  composerError.value = '';
  composerErrorRequestId.value = null;
}

// --- Draft input + composition ---------------------------------------------

function onDraftInput(value: string | number | null | undefined): void {
  chat.setDraft(value === null || value === undefined ? '' : String(value));
  slashDismissed.value = false;
  composerInfo.value = '';
  if (composerError.value || composerErrorRequestId.value) clearComposerError();
  void nextTick(syncCaret);
}

function onCompositionStart(): void {
  composing.value = true;
}

function onCompositionEnd(): void {
  composing.value = false;
  void nextTick(syncCaret);
}

// --- Dictation ---------------------------------------------------------------

const DICTATION_NOTE = 'Your browser may send the sound to an online service.';
const dictation = useDictation(addDictated);
const dictating = dictation.listening;
const dictationError = dictation.error;

/** Text for this place in the draft, kept apart from the words around it. */
function spaced(draft: string, start: number, end: number, text: string): string {
  const before = start > 0 && !/\s/.test(draft[start - 1]!) ? ' ' : '';
  const after = end < draft.length && !/\s/.test(draft[end]!) ? ' ' : '';
  return `${before}${text}${after}`;
}

/** Recognized text joins the draft at the caret; sending stays with the user. */
function addDictated(text: string): void {
  const draft = chat.draftText;
  const at = draftCaretEnd();
  const applied = insertAtCaret(draft, at, at, spaced(draft, at, at, text));
  chat.setDraft(applied.text);
  caret.value = applied.caret;
  selectionEnd.value = applied.caret;
  // The focus stays where it is.
  void nextTick(() => {
    selectRangeAt(applied.caret);
    syncCaret();
  });
}

function toggleDictation(): void {
  if (dictating.value) {
    dictation.finish();
    return;
  }
  // The microphone would hear it.
  speech.stop();
  dictation.start();
}

watch(
  () => speech.current !== null,
  (reading) => {
    if (reading) dictation.finish();
  },
);

// --- Draft my next message ----------------------------------------------------

const DRAFT_LABEL = 'Draft my next message';
const draftTooltip = computed(() => {
  if (messageDraft.writing) return 'Stop drafting';
  if (messageDraft.blockedReason) return `${DRAFT_LABEL}. ${messageDraft.blockedReason}`;
  return hasText.value ? `${DRAFT_LABEL} from what you typed` : DRAFT_LABEL;
});

function toggleDraft(): void {
  if (messageDraft.writing) {
    messageDraft.stop();
    return;
  }
  // What is not recognized yet would count as typed meanwhile.
  dictation.cancel();
  messageDraft.start();
}

// --- Draft restore chip -----------------------------------------------------

const restoreChip = computed(() => chat.attemptRestore);

function restoreReplace(): void {
  const text = restoreChip.value?.text;
  if (!text) return;
  chat.acceptRestore();
  caret.value = chat.draftText.length;
  selectionEnd.value = caret.value;
  void nextTick(() => {
    focusTextarea();
    selectRangeAt(caret.value);
    syncCaret();
  });
}

function restoreInsert(): void {
  const text = restoreChip.value?.text;
  if (!text) return;
  const draft = chat.draftText;
  const start = draftCaretStart();
  const applied = insertAtCaret(draft, start, start, text);
  chat.dismissRestore();
  applyDraftWithCaret(applied.text, applied.caret);
}

function restoreDismiss(): void {
  chat.dismissRestore();
}

// --- Quick replies ----------------------------------------------------------

const quickReplyList = computed<SlashQuickReply[]>(() =>
  (collections.quickReplies ?? [])
    .filter((reply) => scopeFitsStyle(reply.scope, chat.isPartyChat ? 'party' : 'story'))
    .map((reply) => ({
    id: String(reply.id ?? ''),
    name: entityDisplayName(reply),
    shortcut: String(reply.shortcut ?? ''),
    text: String(reply.text ?? ''),
    category: typeof reply.category === 'string' ? reply.category : '',
    position: typeof reply.position === 'number' ? reply.position : 0,
  })),
);

function quickReplyName(reply: SlashQuickReply): string {
  return reply.name || reply.shortcut || 'Quick reply';
}

function quickReplyModeLabel(): string {
  return uiState.prefs.quickReplySend === 'send' ? 'Sends' : 'Adds';
}

/** Short names need the whole text beside them. */
function quickReplyTooltip(reply: SlashQuickReply): string {
  const shortcut = reply.shortcut ? ` (/${reply.shortcut.replace(/^\//, '')})` : '';
  return `${quickReplyModeLabel()}${shortcut}: ${reply.text}`;
}

function quickReplyAriaLabel(reply: SlashQuickReply): string {
  const name = quickReplyName(reply);
  return reply.shortcut ? `Quick reply ${name} (/${reply.shortcut})` : `Quick reply ${name}`;
}

const showInlineQuickReplies = computed(
  () => quickReplyList.value.length > 0 && !isNarrow.value,
);

function insertQuickReplyText(text: string, range?: { start: number; end: number }): void {
  const draft = chat.draftText;
  const start = range ? range.start : draftCaretStart();
  const end = range ? range.end : draftCaretEnd();
  const applied = insertAtCaret(draft, start, end, spaced(draft, start, end, text));
  applyDraftWithCaret(applied.text, applied.caret);
}

function humanSendError(reason?: string, errorMessage?: string, fallback = 'Send failed'): string {
  if (
    chat.sendState === 'no_connection' &&
    (!reason || reason === chat.sendDisabledReason)
  ) {
    return NO_CONNECTION_SEND_ERROR;
  }
  return reason ?? errorMessage ?? fallback;
}

async function sendTextDirect(text: string): Promise<void> {
  if (submitting.value) return;
  const trimmed = text.trim();
  if (!trimmed) return;
  submitting.value = true;
  clearComposerError();
  composerInfo.value = '';
  const res = await chat.send(text);
  submitting.value = false;
  if (!res.ok) {
    showComposerError(humanSendError(res.reason, res.error?.message), res.error?.requestId);
    const err = res.error;
    if (err && (err.code === 'busy' || err.status === 409)) void chat.resyncChat();
    void nextTick(focusTextarea);
    return;
  }
}

/** The message a quick reply completed, until something else is typed. */
let quickDraft = '';
watch(
  () => chat.draftText,
  (text) => {
    if (text !== '' && text.trimEnd() !== quickDraft) quickDraft = '';
  },
  { flush: 'sync' },
);

/**
 * Sends a quick reply after what is already typed, as one message. A command,
 * on either side, stays by itself.
 */
function sendQuickReply(text: string): void {
  if (submitting.value) return;
  const typed = chat.draftText.trimEnd();
  if (!typed.trim() || text.startsWith('/') || parseSlashInput(typed)) {
    void sendTextDirect(text);
    return;
  }
  // After a failed send the text is there already.
  if (typed !== quickDraft) quickDraft = `${typed} ${text}`;
  chat.setDraft(quickDraft);
  void submitDraft();
}

function onQuickReplyChip(reply: SlashQuickReply): void {
  if (uiState.prefs.quickReplySend === 'send' && !chat.isGenerating) {
    sendQuickReply(reply.text);
    return;
  }
  insertQuickReplyText(reply.text);
}

// --- Slash menu (caret) + commands trigger palette --------------------------

const slashDismissed = ref(false);
const slashIndex = ref(0);

const slashContext = computed(() =>
  findSlashContext(chat.draftText, draftCaretStart()),
);

const slashItems = computed<SlashMenuItem[]>(() => {
  if (!slashContext.value) return [];
  return offeredItems(slashContext.value.query);
});

function offeredItems(query: string): SlashMenuItem[] {
  const items = buildSlashItems(query, quickReplyList.value, cardCommands.value);
  // One at a time writes in a party chat; Reply now in the party panel asks for one.
  return chat.isPartyChat ? items.filter((item) => item.id !== 'command:party') : items;
}

// Card commands come with the chat's extension definitions; read them when a
// slash is typed, so a changed card shows up.
const cardCommands = computed(() => declaredCommands(chat.extensionDefinitions ?? []));
watch(
  () => (slashContext.value ? chat.activeChatId : null),
  (chatId) => {
    if (chatId) void chat.loadExtensions?.(chatId);
  },
  { immediate: true },
);

const slashOpen = computed(
  () => !slashDismissed.value && slashContext.value !== null && slashItems.value.length > 0,
);

watch(slashItems, () => {
  slashIndex.value = 0;
});

watch(
  () => [chat.draftText, caret.value, selectionEnd.value] as const,
  () => {
    slashDismissed.value = false;
    if (slashIndex.value >= slashItems.value.length) slashIndex.value = 0;
  },
);

watch(
  () => chat.draftText,
  () => {
    void nextTick(syncCaret);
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

function onSlashHover(index: number): void {
  slashIndex.value = index;
}

function onCaretMenuOpen(open: boolean): void {
  if (!open) slashDismissed.value = true;
}

function selectSlashItem(item: SlashMenuItem): void {
  const context = slashContext.value;
  if (!context) return;
  if (item.kind === 'command') {
    const applied = applySlashInsertion(
      chat.draftText,
      context.start,
      context.end,
      `${item.label} `,
    );
    applyDraftWithCaret(applied.text, applied.caret);
    return;
  }
  const reply = quickReplyList.value.find((candidate) => candidate.id === item.target);
  if (!reply) return;
  if (uiState.prefs.quickReplySend === 'send' && !chat.isGenerating) {
    const applied = applySlashInsertion(chat.draftText, context.start, context.end, '');
    chat.setDraft(applied.text);
    caret.value = applied.caret;
    selectionEnd.value = applied.caret;
    sendQuickReply(reply.text);
    return;
  }
  const applied = applySlashInsertion(chat.draftText, context.start, context.end, reply.text);
  applyDraftWithCaret(applied.text, applied.caret);
}

const commandsPaletteOpen = ref(false);
const paletteIndex = ref(0);
const paletteItems = computed<SlashMenuItem[]>(() => offeredItems(''));

function openCommandsPalette(): void {
  paletteIndex.value = 0;
  commandsPaletteOpen.value = true;
}

function onPaletteOpen(open: boolean): void {
  commandsPaletteOpen.value = open;
}

function onPaletteHover(index: number): void {
  paletteIndex.value = index;
}

function selectPaletteItem(item: SlashMenuItem): void {
  commandsPaletteOpen.value = false;
  if (item.kind === 'command') {
    const draft = chat.draftText;
    const start = draftCaretStart();
    const end = draftCaretEnd();
    const applied = applySlashInsertion(draft, start, end, `${item.label} `);
    applyDraftWithCaret(applied.text, applied.caret);
    return;
  }
  const reply = quickReplyList.value.find((candidate) => candidate.id === item.target);
  if (!reply) return;
  if (uiState.prefs.quickReplySend === 'send' && !chat.isGenerating) {
    sendQuickReply(reply.text);
    return;
  }
  insertQuickReplyText(reply.text);
}

// --- Send / stop / Stop & Send ---------------------------------------------

/** The running reply keeps the message back; in a party chat it just waits its turn. */
const heldByReply = computed(() => chat.isGenerating && !chat.canSend);

/** A command acts by itself: nothing has to stop for it. */
const commandWhileRunning = computed(
  () => heldByReply.value && chat.sendState === 'running_with_text' && parseSlashInput(chat.draftText) !== null,
);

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
  if (chat.composerPhase === 'stopping') return PRIMARY_LABELS.stopping;
  if (chat.composerPhase === 'stop_and_send_pending') return PRIMARY_LABELS.queued;
  return PRIMARY_LABELS.stop;
});

// Send/Stop/Stop & Send machine mapped to the canonical send states:
// idle/empty Send disabled; idle/text Send; running/empty Stop; running/text
// Stop & Send (+ plain Stop); queued/offline/blocked Send disabled + Stop slot.
const primaryAction = computed<'send' | 'stop' | 'stop_and_send'>(() => {
  if (heldByReply.value) {
    if (commandWhileRunning.value) return 'send';
    if (chat.sendState === 'running_with_text') return 'stop_and_send';
    if (
      chat.sendState === 'queued' ||
      chat.sendState === 'offline' ||
      chat.sendState === 'blocked' ||
      chat.sendState === 'no_connection'
    ) {
      return 'send';
    }
    return 'stop';
  }
  return 'send';
});

const primaryLabel = computed(() => {
  if (primaryAction.value === 'send') return PRIMARY_LABELS.send;
  if (primaryAction.value === 'stop') return stopLabel.value;
  if (chat.composerPhase === 'stop_and_send_pending') return PRIMARY_LABELS.queued;
  if (chat.composerPhase === 'stopping') return PRIMARY_LABELS.stopping;
  return PRIMARY_LABELS.stopAndSend;
});

const primaryDisabled = computed(() => {
  if (primaryAction.value === 'send') {
    return (!chat.canSend && !commandWhileRunning.value) || submitting.value;
  }
  if (primaryAction.value === 'stop') return stopDisabled.value;
  return stopAndSendDisabled.value;
});

const primaryLoading = computed(() => submitting.value);

// Stop appears as a secondary action beside the visible primary button when:
// running with text, and queued/offline/blocked states while a job is active.
const showSecondaryStop = computed(() => {
  if (!chat.canStop) return false;
  if (chat.composerPhase === 'stopping' || chat.composerPhase === 'stop_and_send_pending') {
    return false;
  }
  if (primaryAction.value === 'stop_and_send') return true;
  if (primaryAction.value === 'send') return chat.isGenerating;
  return false;
});

// Says why the wait is long while the server backs off from the provider.
const providerWait = computed(() => {
  const throttled = (chat.liveDocs ?? []).find((live) => live.throttled)?.throttled;
  if (!throttled) return null;
  const cause = throttled.network
    ? 'Could not reach the provider.'
    : 'The provider is busy or rate limiting.';
  const wait = throttled.retryAfter > 0 ? ` in about ${throttled.retryAfter}s` : '';
  return `${cause} Trying again${wait} (attempt ${throttled.attempt}). Stop cancels.`;
});

const statusReason = computed(() => {
  if (providerWait.value) return providerWait.value;
  if (
    chat.sendState === 'offline' ||
    chat.sendState === 'blocked' ||
    chat.sendState === 'queued'
  ) {
    return chat.sendDisabledReason;
  }
  if (chat.sendState === 'running_with_text' && !commandWhileRunning.value) {
    return 'Generation in progress. Enter adds a new line; Stop & Send queues your message after stopping.';
  }
  // no_connection guidance (with the Connections link) is owned by ConnectionPicker.
  return null;
});

const displayedError = computed(() => composerError.value);

const displayedRequestId = computed(() => {
  if (!composerError.value) return null;
  return composerErrorRequestId.value;
});

const requestIdCopied = ref(false);

function dismissError(): void {
  clearComposerError();
}

async function copyRequestId(): Promise<void> {
  const id = displayedRequestId.value;
  if (!id) return;
  requestIdCopied.value = await copyToClipboard(id);
  if (guard.disposed || !requestIdCopied.value) return;
  guard.setTimeout('copied', () => (requestIdCopied.value = false), 1500);
}

async function doSend(): Promise<void> {
  if (submitting.value) return;
  submitting.value = true;
  clearComposerError();
  composerInfo.value = '';
  const res = await chat.send();
  submitting.value = false;
  if (!res.ok) {
    showComposerError(humanSendError(res.reason, res.error?.message), res.error?.requestId);
    const err = res.error;
    if (err && (err.code === 'busy' || err.status === 409)) void chat.resyncChat();
    void nextTick(focusTextarea);
  }
}

async function doStopAndSend(): Promise<void> {
  if (submitting.value || stopAndSendDisabled.value) return;
  if (!hasValidConnection()) return;
  dictation.cancel();
  submitting.value = true;
  clearComposerError();
  composerInfo.value = '';
  const res = await chat.stopAndSend();
  submitting.value = false;
  if (!res.ok) {
    showComposerError(
      humanSendError(res.reason, res.error?.message, 'Stop & Send failed'),
      res.error?.requestId,
    );
    const err = res.error;
    if (err && (err.code === 'busy' || err.status === 409)) void chat.resyncChat();
    void nextTick(focusTextarea);
  }
}

function hasValidConnection(): boolean {
  if (chat.connectionValidity === 'missing' || chat.connectionValidity === 'invalid') {
    showComposerError(NO_CONNECTION_SEND_ERROR);
    void nextTick(focusTextarea);
    return false;
  }
  return true;
}

const confirmStopOpen = ref(false);

function onConfirmStopOpen(open: boolean): void {
  confirmStopOpen.value = open;
}

function onConfirmStopConfirm(): void {
  confirmStopOpen.value = false;
  void doStopAndSend();
}

function confirmStopAndSend(): void {
  if (stopAndSendDisabled.value) return;
  if (!hasValidConnection()) return;
  if (!uiState.prefs.confirmStop) {
    void doStopAndSend();
    return;
  }
  confirmStopOpen.value = true;
}

async function onStopClick(): Promise<void> {
  // The reserved plain Stop slot is hidden/inert/disabled when inapplicable;
  // the primary Stop button shares this handler in the running-empty state.
  if (stopDisabled.value || submitting.value) return;
  submitting.value = true;
  clearComposerError();
  try {
    const res = await chat.stop();
    if (!res.ok) {
      showComposerError(res.reason ?? res.error?.message ?? 'Stop failed', res.error?.requestId);
      const err = res.error;
      if (err && (err.code === 'busy' || err.status === 409)) void chat.resyncChat();
    }
  } finally {
    submitting.value = false;
  }
}

async function sendCurrentText(): Promise<void> {
  if (!hasText.value) return;
  if (heldByReply.value) {
    confirmStopAndSend();
    return;
  }
  if (!chat.canSend) {
    showComposerError(
      chat.sendState === 'no_connection'
        ? NO_CONNECTION_SEND_ERROR
        : (chat.sendDisabledReason ?? 'Cannot send right now'),
    );
    void nextTick(focusTextarea);
    return;
  }
  await doSend();
}

// --- Slash submission -------------------------------------------------------

function truncateInfo(text: string, max = 140): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
}

function clearIfUnchanged(originalDraft: string | null): void {
  if (originalDraft !== null && chat.draftText === originalDraft) chat.setDraft('');
}

const imageDialogOpen = ref(false);
const imageDialogMode = ref<ImageMode>('scene');
const imageDialogPrompt = ref('');
const imageDialogError = ref('');
let imageDialogOriginalDraft: string | null = null;

const imageOwner = computed(() => (chat.activeChatId ? { chat_id: chat.activeChatId } : null));
function openImageDialog(modeArg: ImageMode, promptArg: string, originalDraft: string): void {
  imageDialogMode.value = modeArg;
  imageDialogPrompt.value = promptArg;
  imageDialogError.value = '';
  imageDialogOriginalDraft = originalDraft;
  imageDialogOpen.value = true;
}

function closeImageDialog(): void {
  if (submitting.value) return;
  imageDialogOpen.value = false;
  imageDialogError.value = '';
  imageDialogOriginalDraft = null;
}

function onImageDialogOpen(open: boolean): void {
  if (open) {
    imageDialogOpen.value = true;
    return;
  }
  closeImageDialog();
}

async function runImageJob(
  args: { mode: ImageMode; prompt: string; withoutAvatars?: string[] },
  originalDraft: string | null,
  surface: 'composer' | 'dialog',
): Promise<boolean> {
  if (submitting.value) return false;
  const prompt = args.prompt.trim();
  if (!prompt) {
    if (surface === 'dialog') imageDialogError.value = IMAGE_DIALOG_PROMPT_ERROR;
    else commandFailed(IMAGE_DIALOG_PROMPT_ERROR);
    return false;
  }
  submitting.value = true;
  if (surface === 'dialog') imageDialogError.value = '';
  else clearComposerError();
  const scope = commandScope;
  const chatName = openChatName();
  const res = await chat.generateImage({
    mode: args.mode,
    prompt,
    ...(args.withoutAvatars?.length ? { without_avatars: args.withoutAvatars } : {}),
  });
  if (scope !== commandScope) {
    endedElsewhere(chatName, res.ok ? null : res.reason ?? res.error?.message ?? 'Image generation failed');
    return false;
  }
  submitting.value = false;
  if (!res.ok) {
    const message = res.reason ?? res.error?.message ?? 'Image generation failed';
    if (surface === 'dialog') imageDialogError.value = message;
    else commandFailed(message, res.error);
    if (surface === 'composer') void nextTick(focusTextarea);
    return false;
  }
  if (originalDraft !== null && chat.draftText === originalDraft) {
    chat.setDraft('');
  }
  announce('Image generation queued');
  return true;
}

async function onImageDialogSubmit(payload: { mode: ImageMode; prompt: string; withoutAvatars: string[] }): Promise<void> {
  const ok = await runImageJob(payload, imageDialogOriginalDraft, 'dialog');
  if (!ok) return;
  imageDialogOpen.value = false;
  imageDialogError.value = '';
  imageDialogOriginalDraft = null;
}

/** Runs a command; `originalDraft` is the typed text it came from, if any. */
async function handleSlashSubmission(
  parsed: ParsedSlash,
  originalDraft: string | null = chat.draftText,
): Promise<void> {
  const scope = commandScope;
  const chatName = openChatName();
  if (parsed.name === 'lastreply') {
    commandFailed(
      '/lastreply is a server/rule-only command and cannot be run from the composer.',
    );
    void nextTick(focusTextarea);
    return;
  }
  const def = findCommandDef(parsed.name);
  const canonical = def?.name ?? parsed.name;
  switch (canonical) {
    case 'image': {
      const args = parseImageArgs(parsed.args);
      if (!args.prompt) {
        openImageDialog(args.mode, '', originalDraft ?? '');
        return;
      }
      await runImageJob(
        { mode: args.mode, prompt: args.prompt },
        originalDraft,
        'composer',
      );
      return;
    }
    case 'party': {
      if (submitting.value) return;
      submitting.value = true;
      clearComposerError();
      composerInfo.value = '';
      const res = await chat.generateParty();
      if (scope !== commandScope) {
        endedElsewhere(chatName, res.ok ? null : res.reason ?? res.error?.message ?? 'Party generation failed');
        return;
      }
      submitting.value = false;
      if (res.ok) {
        clearIfUnchanged(originalDraft);
        announce('Party generation queued');
      } else {
        commandFailed(
          res.reason ?? res.error?.message ?? 'Party generation failed',
          res.error,
        );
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
        commandFailed(outcome.error);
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
      clearComposerError();
      composerInfo.value = '';
      const commandText = parsed.args ? `/${canonical} ${parsed.args}` : `/${canonical}`;
      const res = await chat.runCommand(commandText);
      if (scope !== commandScope) {
        const described = res && res.kind !== 'error' ? describeCommandResult(res) : null;
        endedElsewhere(
          chatName,
          described?.ok ? null : described?.text ?? res?.message ?? chat.commandError?.message ?? 'Command failed',
        );
        return;
      }
      submitting.value = false;
      if (!res) {
        commandFailed(
          chat.commandError?.message ?? 'Command failed',
          chat.commandError,
        );
        void nextTick(focusTextarea);
        return;
      }
      if (res.kind === 'error') {
        commandFailed(
          res.message ?? chat.commandError?.message ?? 'Command failed',
          chat.commandError,
        );
        void nextTick(focusTextarea);
        return;
      }
      const described = describeCommandResult(res);
      if (!described.ok) {
        commandFailed(described.text);
        void nextTick(focusTextarea);
        return;
      }
      clearIfUnchanged(originalDraft);
      if ((canonical === 'background' || canonical === 'scene') && !uiState.prefs.appearance.backgrounds) {
        announce(`${described.text}. Pictures behind the messages are off: turn them on in Settings > Appearance > Pictures.`);
      } else if (res.kind !== 'row_change') {
        // A changed row shows the change itself.
        announce(truncateInfo(described.text));
      }
      return;
    }
  }
}

async function submitDraft(): Promise<void> {
  if (submitting.value) return;
  // What is not recognized yet would land in the next message.
  dictation.cancel();
  clearComposerError();
  dropFailedToast();
  composerInfo.value = '';
  const parsed = parseSlashInput(chat.draftText);
  if (parsed) {
    await handleSlashSubmission(parsed);
    return;
  }
  await sendCurrentText();
}

async function forceSend(): Promise<void> {
  if (submitting.value) return;
  if (heldByReply.value && !commandWhileRunning.value) {
    if (
      hasText.value &&
      chat.sendState === 'running_with_text' &&
      !stopAndSendDisabled.value
    ) {
      await doStopAndSend();
    }
    return;
  }
  await submitDraft();
}

function onPrimaryClick(): void {
  if (primaryDisabled.value) return;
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

// --- Textarea keyboard ------------------------------------------------------

function onKeydown(event: KeyboardEvent): void {
  if (shortcutBlocked(event)) {
    if (
      slashOpen.value &&
      !event.defaultPrevented &&
      (event.key === 'Escape' || event.key === 'Esc')
    ) {
      // Shield the caret popover's vendor dismiss layer from IME Escape.
      event.stopPropagation();
    }
    return;
  }
  if (composing.value) {
    if (slashOpen.value && (event.key === 'Escape' || event.key === 'Esc')) {
      event.stopPropagation();
    }
    return;
  }
  if (slashOpen.value) {
    if (!shortcutBlocked(event, 'ArrowDown')) {
      event.preventDefault();
      moveSlash(1);
      return;
    }
    if (!shortcutBlocked(event, 'ArrowUp')) {
      event.preventDefault();
      moveSlash(-1);
      return;
    }
    if (!shortcutBlocked(event, 'Enter')) {
      event.preventDefault();
      chooseActiveSlash();
      return;
    }
    if (!shortcutBlocked(event, 'Tab')) {
      event.preventDefault();
      chooseActiveSlash();
      return;
    }
    if (!shortcutBlocked(event, escapeKeys, { platform })) {
      event.preventDefault();
      event.stopPropagation();
      slashDismissed.value = true;
      return;
    }
    if (event.key === 'Escape' || event.key === 'Esc') {
      // Modified Escape stays native but must not dismiss the vendor popover.
      event.stopPropagation();
      return;
    }
  }
  if (!shortcutBlocked(event, escapeKeys, { platform })) {
    if (commandsPaletteOpen.value) commandsPaletteOpen.value = false;
    if (composerInfo.value) composerInfo.value = '';
    if (composerError.value) dismissError();
    return;
  }
  if (!shortcutBlocked(event, newlineKeys, { platform })) return;
  if (!shortcutBlocked(event, forceSendKeys, { platform })) {
    event.preventDefault();
    void forceSend();
    return;
  }
  if (!shortcutBlocked(event, sendKeys, { platform })) {
    if (heldByReply.value) return; // Enter inserts a newline while generating.
    event.preventDefault();
    void submitDraft();
  }
}

// --- Overflow + help --------------------------------------------------------

const helpOpen = ref(false);

/** The player opens once the menu is gone, which would take the focus from it. */
let openMusic = false;
function onOverflowClosed(event: Event): void {
  if (!openMusic) return;
  openMusic = false;
  event.preventDefault();
  music.open = true;
}

const overflowItems = computed<TopBarMenuItem[]>(() => {
  const confirmStop = uiState.prefs.confirmStop;
  const items: TopBarMenuItem[] = [
    {
      label: 'Manage quick replies',
      icon: icons.list,
      onSelect: () => {
        void router.push('/library/quick-replies');
      },
    },
  ];
  if (isNarrow.value && quickReplyList.value.length > 0) {
    items.push(
      { type: 'separator' },
      { type: 'label', label: 'Quick replies' },
      ...quickReplyList.value.map((reply) => ({
        label: quickReplyName(reply),
        icon: icons.messageSquare,
        onSelect: () => {
          onQuickReplyChip(reply);
        },
      })),
    );
  }
  if (uiState.prefs.appearance.backgrounds) {
    items.push({
      label: 'New background of this scene',
      icon: icons.image,
      onSelect: () => {
        void handleSlashSubmission({ raw: '/scene new', name: 'scene', args: 'new' }, null);
      },
    });
  }
  if (isNarrow.value || music.mode === 'off') {
    items.push({
      label: 'Music',
      icon: icons.music,
      onSelect: () => {
        openMusic = true;
      },
    });
  }
  // A narrow control row has no room for its button.
  if (isNarrow.value) {
    items.unshift({
      label: DRAFT_LABEL,
      icon: icons.draftMessage,
      disabled: messageDraft.writing || messageDraft.blockedReason !== null,
      onSelect: toggleDraft,
    });
  }
  items.push(
    { type: 'separator' },
    {
      label: `Confirm Stop & Send: ${confirmStop ? 'On' : 'Off'}`,
      onSelect: () => {
        void uiState.setPref('confirmStop', !confirmStop);
      },
    },
    ...(speech.available
      ? [
          {
            label: `Read new replies aloud: ${speech.auto ? 'On' : 'Off'}`,
            onSelect: () => {
              void chat.updateSettings({ 'speech.auto': !speech.auto });
            },
          },
        ]
      : []),
    {
      label: `Select posts: ${props.selectionMode ? 'On' : 'Off'}`,
      onSelect: () => {
        emit('update:selectionMode', !props.selectionMode);
      },
    },
    { type: 'separator' },
    {
      label: 'Commands help',
      icon: icons.circleHelp,
      onSelect: () => {
        helpOpen.value = true;
      },
    },
  );
  return items;
});

function onHelpOpen(open: boolean): void {
  helpOpen.value = open;
}

// --- Chat switch reset ------------------------------------------------------

watch(
  () => chat.activeChatId,
  () => {
    commandScope++;
    submitting.value = false;
    slashDismissed.value = false;
    commandsPaletteOpen.value = false;
    dictation.cancel();
    clearComposerError();
    composerInfo.value = '';
    confirmStopOpen.value = false;
    imageDialogOpen.value = false;
    imageDialogError.value = '';
    imageDialogOriginalDraft = null;
    caret.value = chat.draftText.length;
    selectionEnd.value = chat.draftText.length;
    void nextTick(() => {
      selectRangeAt(caret.value);
      syncCaret();
    });
  },
);

onMounted(() => {
  void collections.ensureLoaded('quickReplies');
  void settings.ensureLoaded();
  caret.value = chat.draftText.length;
  selectionEnd.value = chat.draftText.length;
  focusTextarea();
  void nextTick(() => {
    if (chat.draftText.length > 0) selectRangeAt(chat.draftText.length);
    syncCaret();
  });
});
</script>

<template>
  <section
    class="chat-column @container/composer flex min-w-0 flex-col gap-2 bg-default pb-3 pt-1"
    aria-label="Message composer"
    data-chat-composer
  >
    <!-- Restore chip for a pre-seal failure attempt -->
    <UAlert
      v-if="restoreChip"
      color="warning"
      variant="subtle"
      orientation="horizontal"
      role="status"
      data-restore-chip
    >
      <template #title>Unsent message available</template>
      <template #description>
        <span class="block truncate">{{ restoreChip.text }}</span>
      </template>
      <template #actions>
        <div class="flex flex-wrap items-center gap-1">
          <UButton
            v-if="hasText"
            type="button"
            label="Insert"
            size="xs"
            color="neutral"
            variant="ghost"
            class="touch-target touch-square"
            data-restore-insert
            @click="restoreInsert"
          />
          <UButton
            type="button"
            :label="hasText ? 'Replace' : 'Restore'"
            size="xs"
            color="neutral"
            variant="ghost"
            class="touch-target touch-square"
            data-restore-replace
            @click="restoreReplace"
          />
          <UButton
            type="button"
            :icon="icons.close"
            size="xs"
            color="neutral"
            variant="ghost"
            square
            class="touch-target touch-square"
            aria-label="Dismiss restore suggestion"
            title="Dismiss restore suggestion"
            data-restore-dismiss
            @click="restoreDismiss"
          />
        </div>
      </template>
    </UAlert>

    <PartyRunBar v-if="chat.isPartyChat" />

    <DraftNotice />

    <div
      v-if="showInlineQuickReplies"
      class="flex min-w-0 flex-wrap items-center gap-1.5"
      role="group"
      aria-label="Quick replies"
      data-quick-replies
    >
      <UTooltip
        v-for="reply in quickReplyList"
        :key="reply.id"
        :text="quickReplyTooltip(reply)"
        :content="{ side: 'top' }"
        :ui="{ content: 'h-auto max-w-80 py-1', text: 'whitespace-normal' }"
      >
        <UButton
          type="button"
          :label="quickReplyName(reply)"
          size="xs"
          color="neutral"
          variant="outline"
          class="touch-target rounded-full"
          :aria-label="quickReplyAriaLabel(reply)"
          :data-quick-reply="reply.id"
          @click="onQuickReplyChip(reply)"
        />
      </UTooltip>
    </div>

    <!-- UChatPrompt presentation shell (form + footer); custom body owns
         IME/slash-aware Enter handling, vendor Enter/queue/status are disabled. -->
    <UChatPrompt class="w-full" :placeholder="placeholder" :submit-on-enter="false">
      <template #body="{ placeholder: bodyPlaceholder }">
        <PartyPausedTag v-if="chat.isPartyChat" />
        <div
          data-composer-prompt-row
          class="flex w-full min-w-0"
        >
          <div ref="textareaAnchor" class="min-w-0 flex-1">
            <UTextarea
              ref="textareaRef"
              :model-value="chat.draftText"
              :placeholder="bodyPlaceholder"
              :rows="1"
              :maxrows="isNarrow ? 5 : 10"
              autoresize
              fixed
              variant="none"
              :ui="{ root: 'w-full min-w-0', base: 'rounded-none px-1 py-1 text-chat font-chat' }"
              aria-label="Message text"
              :aria-describedby="hintId"
              :aria-controls="slashOpen ? 'composer-slash-menu' : undefined"
              :aria-expanded="slashOpen ? 'true' : 'false'"
              aria-autocomplete="list"
              data-composer-textarea
              @update:model-value="onDraftInput"
              @keydown="onKeydown"
              @keyup="syncCaret"
              @click="syncCaret"
              @select="syncCaret"
              @focus="syncCaret"
              @compositionstart="onCompositionStart"
              @compositionend="onCompositionEnd"
            />
          </div>
        </div>
      </template>

      <template #footer>
        <div
          data-composer-footer-row
          class="flex w-full min-w-0 items-center gap-1 @max-[16rem]/composer:flex-wrap"
        >
          <UDropdownMenu :items="overflowItems" :content="{ align: 'start', onCloseAutoFocus: onOverflowClosed }">
            <UButton
              type="button"
              :icon="icons.ellipsis"
              color="neutral"
              variant="ghost"
              size="sm"
              square
              class="touch-target touch-square"
              aria-label="More composer actions"
              title="More composer actions"
              aria-haspopup="menu"
              data-composer-overflow
            />
          </UDropdownMenu>

          <span ref="commandsAnchor" class="inline-flex">
            <UButton
              type="button"
              :icon="icons.command"
              color="neutral"
              variant="ghost"
              size="sm"
              square
              class="touch-target touch-square"
              aria-label="Commands and quick replies"
              title="Commands and quick replies"
              :aria-expanded="commandsPaletteOpen ? 'true' : 'false'"
              :aria-controls="commandsPaletteOpen ? 'composer-commands-palette' : undefined"
              data-composer-commands
              @click="openCommandsPalette"
            />
          </span>

          <!-- Where the buttons alone fill a row, the connection has one of its own. -->
          <ConnectionPicker compact class="@max-[16rem]/composer:order-first @max-[16rem]/composer:basis-full" />

          <span class="min-w-0 flex-1" aria-hidden="true" />

          <MusicButton :compact="isNarrow" />

          <UTooltip v-if="speech.current" text="Stop reading aloud">
            <UButton
              type="button"
              :icon="icons.stopReading"
              color="primary"
              variant="ghost"
              size="sm"
              square
              class="touch-target touch-square"
              aria-label="Stop reading aloud"
              data-composer-stop-reading
              @click="speech.stop()"
            />
          </UTooltip>

          <UTooltip v-if="!isNarrow || messageDraft.writing" :text="draftTooltip">
            <UButton
              type="button"
              :icon="messageDraft.writing ? icons.stop : icons.draftMessage"
              :color="messageDraft.writing ? 'primary' : 'neutral'"
              variant="ghost"
              size="sm"
              square
              class="touch-target touch-square"
              :class="messageDraft.writing ? 'animate-pulse' : ''"
              :aria-label="messageDraft.writing ? 'Stop drafting' : DRAFT_LABEL"
              :disabled="!messageDraft.writing && messageDraft.blockedReason !== null"
              data-composer-draft
              @click="toggleDraft"
            />
          </UTooltip>

          <UTooltip
            v-if="dictation.supported"
            :text="dictating ? 'Stop dictating' : `Dictate. ${DICTATION_NOTE}`"
          >
            <UButton
              type="button"
              :icon="icons.dictate"
              :color="dictating ? 'primary' : 'neutral'"
              variant="ghost"
              size="sm"
              square
              class="touch-target touch-square"
              :class="dictating ? 'animate-pulse' : ''"
              :aria-label="dictating ? 'Stop dictating' : 'Dictate'"
              :aria-pressed="dictating"
              data-composer-dictate
              @click="toggleDictation"
            />
          </UTooltip>

          <span v-if="!isNarrow || !chat.isPartyChat" class="inline-flex shrink-0 items-center" data-composer-token>
            <TokenCount
              compact
              :text="chat.draftText"
              :connection-id="chat.selectedConnectionId"
            />
          </span>

          <div class="flex shrink-0 items-center gap-1.5" data-composer-actions>
            <PartyPauseButton v-if="chat.isPartyChat" :compact="isNarrow" />
            <UButton
              v-if="showSecondaryStop"
              type="button"
              data-composer-stop
              label="Stop"
              aria-label="Stop generation without sending"
              size="sm"
              color="neutral"
              variant="outline"
              class="touch-target touch-square justify-center whitespace-nowrap"
              :disabled="stopDisabled"
              @click="onStopClick"
            />
            <span :title="HINT_TEXT">
              <UButton
                type="button"
                data-composer-primary
                :label="primaryLabel"
                :icon="primaryAction === 'send' ? icons.send : icons.stop"
                :color="primaryAction === 'stop' ? 'neutral' : 'primary'"
                :variant="primaryAction === 'stop' ? 'outline' : 'solid'"
                :loading="primaryLoading"
                :disabled="primaryDisabled"
                size="sm"
                class="touch-target touch-square justify-center whitespace-nowrap"
                @click="onPrimaryClick"
              />
            </span>
          </div>
        </div>
      </template>
    </UChatPrompt>

    <div class="flex min-w-0 flex-col gap-1.5 empty:hidden">
      <UAlert
        v-if="displayedError"
        color="error"
        variant="subtle"
        :icon="icons.alertCircle"
        role="alert"
        data-composer-error
      >
        <template #title>{{ displayedError }}</template>
        <template v-if="displayedRequestId" #description>
          Request ID: {{ displayedRequestId }}
        </template>
        <template #actions>
          <div class="flex items-center gap-1">
            <UButton
              v-if="displayedRequestId"
              type="button"
              :icon="requestIdCopied ? icons.check : icons.copy"
              size="xs"
              color="neutral"
              variant="ghost"
              square
              class="touch-target touch-square"
              :aria-label="requestIdCopied ? 'Request ID copied' : 'Copy request ID'"
              :title="requestIdCopied ? 'Request ID copied' : 'Copy request ID'"
              @click="copyRequestId"
            />
            <UButton
              type="button"
              :icon="icons.close"
              size="xs"
              color="neutral"
              variant="ghost"
              square
              class="touch-target touch-square"
              aria-label="Dismiss error"
              title="Dismiss error"
              data-composer-error-dismiss
              @click="dismissError"
            />
          </div>
        </template>
      </UAlert>

      <UAlert
        v-if="composerInfo"
        color="info"
        variant="subtle"
        :title="composerInfo"
        role="status"
        data-composer-info
      />

      <p
        v-if="dictating || dictationError"
        class="text-meta"
        :class="dictationError ? 'text-error' : 'text-muted'"
        role="status"
        data-composer-dictation
      >
        {{ dictationError || `Listening. ${DICTATION_NOTE}` }}
      </p>

      <p
        v-if="statusReason"
        class="text-meta text-muted"
        role="status"
        data-composer-status
      >
        {{ statusReason }}
      </p>

      <p :id="hintId" class="sr-only" data-composer-hint>
        {{ HINT_TEXT }}
      </p>
    </div>

    <!-- Caret slash menu (anchored to the textarea; keyboard owned by textarea) -->
    <SlashMenu
      :open="slashOpen"
      :items="slashItems"
      :active-index="slashIndex"
      :reference="textareaAnchor"
      list-id="composer-slash-menu"
      side="top"
      align="start"
      :auto-focus="false"
      @select="selectSlashItem"
      @hover="onSlashHover"
      @update:open="onCaretMenuOpen"
    />

    <!-- Commands trigger palette (same item source as the caret menu) -->
    <SlashMenu
      :open="commandsPaletteOpen"
      :items="paletteItems"
      :active-index="paletteIndex"
      :reference="commandsAnchor"
      list-id="composer-commands-palette"
      side="bottom"
      align="start"
      :auto-focus="true"
      @select="selectPaletteItem"
      @hover="onPaletteHover"
      @update:open="onPaletteOpen"
    />

    <ConfirmDialog
      :open="confirmStopOpen"
      title="Stop & Send"
      :message="STOP_AND_SEND_CONFIRM_MESSAGE"
      confirm-label="Stop & Send"
      :busy="submitting"
      @update:open="onConfirmStopOpen"
      @confirm="onConfirmStopConfirm"
    />

    <CommandsHelpDialog :open="helpOpen" @update:open="onHelpOpen" />

    <ImageJobDialog
      :open="imageDialogOpen"
      :mode="imageDialogMode"
      :prompt="imageDialogPrompt"
      :owner="imageOwner"
      :busy="submitting"
      :error="imageDialogError"
      @update:open="onImageDialogOpen"
      @submit="onImageDialogSubmit"
    />
  </section>
</template>
