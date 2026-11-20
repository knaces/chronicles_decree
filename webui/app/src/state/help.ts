/**
 * One source of help copy for the shared `<help-tip>` affordance. Keep these
 * strings short and behavior-accurate; screens import `HELP` instead of
 * writing their own `title` text so terminology cannot drift.
 */
export const HELP = {
  // State notes (chat-state-panel).
  modelWritable:
    "When on, the model may rewrite this note from its <state> reply block. Only enabled, writable notes are updated; unknown, empty or over-long updates are ignored.",
  notePlacement:
    "static joins the cached prefix; volatile renders near the reply every turn; transient re-rolls each turn. Keep volatile/transient notes brief.",
  stateWritableList:
    "The reply format is <state> followed by ## Name and the new text. The block is stripped from the visible reply, so it never shows in chat.",

  // Lorebook entries (lorebook-entry-editor, lists).
  enabledGate:
    "Master on/off switch: a disabled entry never triggers, whatever its turn, keyword or probability methods say.",
  transient:
    "Re-evaluated every turn and rendered late in the prompt, not baked into the cached prefix. Probability-fired references are always transient.",
  ignoreBudget:
    "Lets this entry bypass the lorebook token ceiling. Use sparingly: it can crowd out history and other references.",
  probability:
    "Last trigger path: rolled only when the turn and keyword checks miss. A fired probability reference is transient.",
  references:
    "Baked references are resolved once into the cached prefix. Transient and probability references re-roll every pull and render in the late transient block.",
  scope:
    "Chooses which text is scanned for triggers and which messages the reference may accompany. Recursion lets a matched entry trigger further entries.",
  recursion:
    "recursion max walks that many levels of references; recursion only restricts an entry to firing from another entry rather than the scene.",
  bm25:
    "Keyword scoring: k and b tune BM25 term weighting, top K caps how many scored terms count. The RRF constant fuses keyword and (reserved) vector ranks.",
  scoreMatch:
    "Adds BM25 retrieval beside plain keyword matching. Vector retrieval is reserved; the fields are stored but not scored yet.",

  // Party triggers (party-trigger-modal).
  partyTurn:
    "0 = turn trigger off, 1 = every turn, 2+ = every N turns for the selected basis.",
  partyBasis:
    "Which turns advance the counter: universe replies only, a full universe plus party round, or any committed turn.",
  partyProbability:
    "Independent per-turn chance this member reacts. It is rolled in addition to the turn and keyword triggers.",
  partyKeywords:
    "Fires once on the turn whose scanned text mentions one of these names or nicknames.",
  partyToggleKeywords:
    "Turns the member on when a keyword appears and keeps them on until you toggle them off or an OFFSTAGE reply does.",
  partyConnection:
    "Overrides which connection this member reacts on. Empty inherits the chat/party connection.",

  // Universe rules (universe-editor).
  ruleMode:
    "Required rules are always sent and cannot be toggled off per chat. Toggled rules use the per-chat switch and the default toggle (start enabled in new chats).",
  defaultToggle:
    "Starts a toggled rule enabled in new chats. It has no effect on required rules.",
  scenarioName:
    "The scenario is picked per chat and expands the card with its own instruction, image style and first messages.",
} as const;

export type HelpKey = keyof typeof HELP;
