# The lorebook of a chat, and what it takes from others

**Purpose.** What lore a chat has of its own, what it takes from the universe and the library, and what a change made in a chat does. Triggers and placement: [prompting-lore.md](prompting-lore.md).

## Rules

The user's words: "Chat existing as it's own lorebook make it easier to add/change entries with purposeful temporary scope. Notes exist on top of this as a simple system using starred entries." "Universe lore locked means they can't adjust it to the chat if they wanted to when user choice should always be king." "Starring itself is just a quick access." On the name: "let's rename Notes as 'Starred' since it is clearer. Keep the button as 'Add note' however since it is just a lore entry with defaults that make sense for a note system."

- **Every chat has exactly one lorebook of its own**, from its creation on, also while it is empty. What is added in a chat goes there.
- **Starred is a view, not a system.** It lists the lorebook entries with a star. The star is quick access and nothing else: it copies nothing and changes no setting, and an entry stays where it is when its star goes. "Add note" makes an entry of the chat's lorebook that is transient, ignores the budget and is always active, and stars it. All its settings can be changed like those of any entry, so it can join by a chance or a keyword.
- **A normal entry is not meant for constant edits,** since each edit adds another updated copy to the prompt. The interface says so the first time a profile stars one, offers to switch it to transient, and never says it again.
- **The universe's lorebook and attached library lorebooks are referenced, not copied.** The chat lays its own changes over them (`lorebook.changes`, by `card:<entry id>` or `book:<entry id>`), by four rules:
  1. A change is a patch: only the fields changed in the chat, laid over the entry as its lorebook has it now. The rest follows the lorebook.
  2. An entry removed in the chat stays removed, whatever happens to its lorebook: an edit, an update, a reset or a new import. Only the user brings it back.
  3. A change lives in the chat and never reaches the card or the library.
  4. The interface says which of the two is edited. The panels of a chat change only that chat; the Library and Settings change the definition for every chat. A panel links there and has no second editor for it.
- **A changed entry never disappears without a word.** The change keeps the entry as it was when it was changed (`base`):

| What happens to the source | Unchanged in the chat | Changed in the chat |
|---|---|---|
| An entry is edited, or the card or lorebook updated, reset or imported again | follows it | the changed fields stay, the others follow it |
| An entry is deleted | gone | stays as the chat last had it, marked as only in this chat, until the user resets it |
| An entry is renamed | follows it | stays with it, and a removed one stays removed: chats know an entry by its id, not its name |
| The whole card or lorebook | cannot be deleted while a chat uses it | the same |
| The chat stops using the lorebook | not sent | not sent; the change is kept for when it is attached again |

**Which entry is which** (`lore.SameEntries`): the id of a card's entry is its first name, stored as `id` once the entry is renamed, so cards and files from before need nothing. Library entries have generated ids, which an export carries. When a card or lorebook is saved or replaced, an entry keeps the id of the stored one with the same `id`, else the same name, else, when the text is there once on both sides, the same text. A new entry never takes the id of one the lorebook has or just lost. One case remains: a file without ids whose entry has both a new name and a new text is a new entry; a changed old one then stays as only in this chat.
