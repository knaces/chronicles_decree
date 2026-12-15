// Collection and library vocabulary (ui-collections-guided.md 5.1). Types only:
// no React, no store, no writer. One `EntryKey` per selectable row so a list and
// its workspace cannot agree on a bare id by accident, and every create row has
// an explicit `new` variant except users (create is a dialog).
//
// `new` is a suffix on the same kind: `secret:new`, `rx:<side>:new`,
// `entry:<book>:new`. Users has no `new` key by design.

/** Regex rules live in two profile sections; the key carries the section. */
export type RegexSide = "from_provider" | "to_provider";

/** Lorebook scope for a book key; mirrors the wire `LorebookType` locally so
 * this base layer stays free of the data layer. */
export type BookType = "user" | "universe" | "chat";

export type CollectionId =
  | "settings:connections"
  | "settings:quick-replies"
  | "settings:regex"
  | "settings:users"
  | "library:universes"
  | "library:characters"
  | "library:promptbook"
  | "library:lorebook";

export type EntryKind =
  | "secret"
  | "api"
  | "connection"
  | "qr"
  | "rx"
  | "user"
  | "book"
  | "entry"
  | "universe"
  | "character"
  | "promptbook";

export type EntryKey =
  | `secret:${string}`
  | `api:${number}`
  | `connection:${number}`
  | `qr:${string}`
  | `rx:${RegexSide}:${string}`
  | `user:${number}`
  | `book:${BookType}:${string}`
  | `entry:${string}:${string}`
  | `universe:${string}`
  | `character:${number}`
  | `promptbook:${string}`
  | "secret:new"
  | "api:new"
  | "connection:new"
  | "qr:new"
  | `rx:${RegexSide}:new`
  | "book:new"
  | `entry:${string}:new`
  | "universe:new"
  | "character:new"
  | "promptbook:new";
