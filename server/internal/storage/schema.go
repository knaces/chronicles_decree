package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"
)

// Schema conventions:
// - timestamps are INTEGER unix milliseconds UTC.
// - durable domain tables carry created_at, updated_at, and revision (starts
//   at 1, incremented in the same UPDATE that checks revision for CAS).
// - internal tables carry only their own timestamps.

const createSchemaMigration = `CREATE TABLE IF NOT EXISTS schema_migration (
    version INTEGER PRIMARY KEY,
    applied_at INTEGER NOT NULL
)`

const createSystemConfig = `CREATE TABLE system_config (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createAccount = `CREATE TABLE account (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    password_hash TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createSessionFamily = `CREATE TABLE session_family (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL DEFAULT '',
    signing_key_id TEXT NOT NULL,
    refresh_hash TEXT NOT NULL DEFAULT '',
    generation INTEGER NOT NULL DEFAULT 1,
    issued_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    grace_until INTEGER NOT NULL DEFAULT 0,
    stepup_at INTEGER NOT NULL DEFAULT 0,
    bound_user_agent TEXT NOT NULL DEFAULT '',
    bound_ip_prefix TEXT NOT NULL DEFAULT '',
    revoked_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createSessionFamilyAccountIndex = `CREATE INDEX idx_session_family_account ON session_family(account_id)`

const createSigningKey = `CREATE TABLE signing_key (
    id TEXT PRIMARY KEY,
    secret TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    retired_at INTEGER NOT NULL DEFAULT 0
)`

const createInvitation = `CREATE TABLE invitation (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    accepted_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createInvitationAccountIndex = `CREATE INDEX idx_invitation_account ON invitation(account_id)`

// createPublicLink keeps only the token's hash. A link goes with its account.
const createPublicLink = `CREATE TABLE public_link (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('chat', 'character', 'universe')),
    owner_id TEXT NOT NULL,
    media_id TEXT NOT NULL,
    version TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL DEFAULT 0
)`

const createPublicLinkAccountIndex = `CREATE INDEX idx_public_link_account ON public_link(account_id)`

// home_access is one row: how other devices reach this server over HTTPS.
const createHomeAccess = `CREATE TABLE home_access (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL DEFAULT 0,
    provider TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL DEFAULT '',
    address_mode TEXT NOT NULL DEFAULT 'lan',
    fixed_address TEXT NOT NULL DEFAULT '',
    port INTEGER NOT NULL DEFAULT 443,
    published_address TEXT NOT NULL DEFAULT '',
    tailscale_on INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0
)`

const createProfileConfig = `CREATE TABLE profile_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    data_json TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
)`

const createSeedProvenance = `CREATE TABLE seed_provenance (
    unit TEXT NOT NULL,
    path TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('seeded', 'edited', 'missing')),
    source_version TEXT NOT NULL,
    leaf_hash TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (unit, path)
)`

const createSeedMarker = `CREATE TABLE seed_marker (
    catalog_hash TEXT PRIMARY KEY,
    skipped_at INTEGER NOT NULL
)`

// --- Provider and library tables (profile tier migration 2) ---

const createSecret = `CREATE TABLE secret (
    name TEXT PRIMARY KEY,
    account TEXT NOT NULL DEFAULT '',
    nonce BLOB NOT NULL,
    ciphertext BLOB NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createAPIConfig = `CREATE TABLE api_config (
    id TEXT PRIMARY KEY,
    protocol TEXT NOT NULL,
    base_url TEXT NOT NULL,
    endpoint_mode TEXT NOT NULL CHECK (endpoint_mode IN ('api', 'fixed')),
    fixed_host TEXT NOT NULL DEFAULT '',
    fixed_port INTEGER NOT NULL DEFAULT 0,
    auth_mode TEXT NOT NULL CHECK (auth_mode IN ('bearer', 'x-api-key', 'header')),
    auth_header TEXT NOT NULL DEFAULT '',
    secret_name TEXT NOT NULL DEFAULT '',
    extra_headers_json TEXT NOT NULL DEFAULT '{}',
    max_concurrency INTEGER NOT NULL DEFAULT 1 CHECK (max_concurrency >= 1),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createAPIConfigSecretIndex = `CREATE INDEX idx_api_config_secret ON api_config(secret_name)`

const createConnection = `CREATE TABLE connection (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL DEFAULT '',
    type TEXT NOT NULL CHECK (type IN ('chat', 'image')),
    api_id TEXT NOT NULL REFERENCES api_config(id) ON DELETE RESTRICT,
    model TEXT NOT NULL,
    tokenizer TEXT NOT NULL DEFAULT '',
    context_size INTEGER NOT NULL CHECK (context_size > 0),
    options_json TEXT NOT NULL DEFAULT '{}',
    provider_config_json TEXT NOT NULL DEFAULT '{}',
    extra_headers_json TEXT NOT NULL DEFAULT '{}',
    max_concurrency INTEGER NOT NULL DEFAULT 1 CHECK (max_concurrency >= 1),
    scroll_json TEXT NOT NULL DEFAULT '{}',
    party_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createConnectionAPIIndex = `CREATE INDEX idx_connection_api ON connection(api_id)`

const createUniverse = `CREATE TABLE universe (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    created_by TEXT NOT NULL DEFAULT '',
    version TEXT NOT NULL DEFAULT '1.0',
    tags_json TEXT NOT NULL DEFAULT '[]',
    data_json TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createCharacterSheet = `CREATE TABLE character_sheet (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    created_by TEXT NOT NULL DEFAULT '',
    version TEXT NOT NULL DEFAULT '1.0',
    tags_json TEXT NOT NULL DEFAULT '[]',
    persona INTEGER NOT NULL DEFAULT 0 CHECK (persona IN (0, 1)),
    data_json TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createLorebook = `CREATE TABLE lorebook (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    home TEXT NOT NULL DEFAULT 'user' CHECK (home = 'user'),
    created_by TEXT NOT NULL DEFAULT '',
    version TEXT NOT NULL DEFAULT '1.0',
    tags_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createLorebookEntry = `CREATE TABLE lorebook_entry (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL REFERENCES lorebook(id) ON DELETE CASCADE,
    entry_key TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    spec_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    UNIQUE (book_id, entry_key)
)`

const createLorebookEntryBookIndex = `CREATE INDEX idx_lorebook_entry_book ON lorebook_entry(book_id, position)`

const createPromptbookEntry = `CREATE TABLE promptbook_entry (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    placement TEXT NOT NULL,
    text TEXT NOT NULL,
    scope_json TEXT NOT NULL DEFAULT '[]',
    created_by TEXT NOT NULL DEFAULT '',
    version TEXT NOT NULL DEFAULT '1.0',
    tags_json TEXT NOT NULL DEFAULT '[]',
    fingerprint TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createQuickReply = `CREATE TABLE quick_reply (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    shortcut TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT '',
    position REAL NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createQuickReplyShortcutIndex = `CREATE UNIQUE INDEX idx_quick_reply_shortcut ON quick_reply(lower(shortcut)) WHERE shortcut <> ''`

// --- UI-state tables (profile tier migration 2) ---

const createUIState = `CREATE TABLE ui_state (
    ui TEXT NOT NULL,
    namespace TEXT NOT NULL,
    key TEXT NOT NULL,
    scope TEXT NOT NULL,
    value_json TEXT NOT NULL,
    schema_version INTEGER NOT NULL DEFAULT 0,
    bytes INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (ui, namespace, key, scope)
)`

const createUIStateScopeIndex = `CREATE INDEX idx_ui_state_scope ON ui_state(scope)`

const createUIStateUIIndex = `CREATE INDEX idx_ui_state_ui ON ui_state(ui)`

const createUIStateEvent = `CREATE TABLE ui_state_event (
    seq INTEGER PRIMARY KEY,
    op TEXT NOT NULL CHECK (op IN ('put', 'delete', 'scope_removed', 'reset')),
    ui TEXT NOT NULL DEFAULT '',
    namespace TEXT NOT NULL DEFAULT '',
    key TEXT NOT NULL DEFAULT '',
    scope TEXT NOT NULL DEFAULT '',
    revision INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
)`

const createUIStateFeed = `CREATE TABLE ui_state_feed (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    next_seq INTEGER NOT NULL
)`

// --- Auth audit table (system tier migration 2) ---

const createAuthAudit = `CREATE TABLE auth_audit (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL DEFAULT '',
    event TEXT NOT NULL,
    detail_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL
)`

const createAuthAuditCreatedIndex = `CREATE INDEX idx_auth_audit_created ON auth_audit(created_at)`

const createAuthAuditAccountIndex = `CREATE INDEX idx_auth_audit_account ON auth_audit(account_id, created_at)`

// Auth state stores the designated single-mode administrator. One row (id = 1)
// is owned by the auth manager; empty in multi mode.
const createAuthState = `CREATE TABLE auth_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    single_account_id TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL
)`

const createAuthDormant = `CREATE TABLE auth_dormant (
    account_id TEXT PRIMARY KEY REFERENCES account(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
)`

// --- Chat tables (profile tier migration 3 + chat tier migration 2) ---

const createChat = `CREATE TABLE chat (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createChatUpdatedIndex = `CREATE INDEX idx_chat_updated ON chat(updated_at DESC, id)`

const createChatSettings = `CREATE TABLE chat_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    data_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createChatRow = `CREATE TABLE chat_row (
    id TEXT PRIMARY KEY,
    position INTEGER NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
    text TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    compressed_text TEXT NOT NULL DEFAULT '',
    compressed_at INTEGER NOT NULL DEFAULT 0,
    compressed_model TEXT NOT NULL DEFAULT '',
    origin TEXT NOT NULL DEFAULT '' CHECK (origin IN ('', 'greeting', 'party', 'universe')),
    member_id TEXT NOT NULL DEFAULT '',
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createChatRowPositionIndex = `CREATE INDEX idx_chat_row_position ON chat_row(position, id)`

const createChatRowFTS = `CREATE VIRTUAL TABLE chat_row_fts USING fts5(
    row_id UNINDEXED,
    text,
    tokenize = 'unicode61'
)`

const createCompressionLease = `CREATE TABLE compression_lease (
    turn_id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    token TEXT NOT NULL,
    granted_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
)`

const createChatLorebook = `CREATE TABLE chat_lorebook (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createChatLorebookEntry = `CREATE TABLE chat_lorebook_entry (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL REFERENCES chat_lorebook(id) ON DELETE CASCADE,
    entry_key TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    spec_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    UNIQUE (book_id, entry_key)
)`

const createChatLorebookEntryBookIndex = `CREATE INDEX idx_chat_lorebook_entry_book ON chat_lorebook_entry(book_id, position)`

const createStarredEntry = `CREATE TABLE starred_note (
    id TEXT PRIMARY KEY,
    entry_id TEXT NOT NULL,
    book_id TEXT NOT NULL DEFAULT '',
    book_scope TEXT NOT NULL DEFAULT 'chat' CHECK (book_scope IN ('chat', 'profile')),
    position INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    comment TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    UNIQUE (book_scope, book_id, entry_id)
)`

const createStarredEntryPositionIndex = `CREATE INDEX idx_starred_note_position ON starred_note(position, id)`

const createPartyState = `CREATE TABLE party_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    next_member_seq INTEGER NOT NULL DEFAULT 1 CHECK (next_member_seq >= 1),
    order_mode TEXT NOT NULL DEFAULT 'roster' CHECK (order_mode IN ('roster', 'random')),
    response_mode TEXT NOT NULL DEFAULT 'individual' CHECK (response_mode IN ('individual', 'individual-turn', 'grouped')),
    universe_reaction TEXT NOT NULL DEFAULT 'off' CHECK (universe_reaction IN ('off', 'user', 'grouped', 'individual')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createPartyMember = `CREATE TABLE party_member (
    member_id TEXT PRIMARY KEY,
    position INTEGER NOT NULL DEFAULT 0,
    is_user INTEGER NOT NULL DEFAULT 0 CHECK (is_user IN (0, 1)),
    name TEXT NOT NULL DEFAULT '',
    character_id TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    present INTEGER NOT NULL DEFAULT 0 CHECK (present IN (0, 1)),
    trigger_mode TEXT NOT NULL DEFAULT 'normal' CHECK (trigger_mode IN ('normal', 'sticky')),
    triggers_json TEXT NOT NULL DEFAULT '[]',
    toggles_json TEXT NOT NULL DEFAULT '{}',
    toggle_state_json TEXT NOT NULL DEFAULT '{}',
    last_spoke_turn INTEGER NOT NULL DEFAULT 0,
    connection_id TEXT NOT NULL DEFAULT '',
    overrides_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createPartyMemberV22 = `CREATE TABLE party_member (
    member_id TEXT PRIMARY KEY,
    position INTEGER NOT NULL DEFAULT 0,
    is_user INTEGER NOT NULL DEFAULT 0 CHECK (is_user IN (0, 1)),
    name TEXT NOT NULL DEFAULT '',
    character_id TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    present INTEGER NOT NULL DEFAULT 0 CHECK (present IN (0, 1)),
    trigger_mode TEXT NOT NULL DEFAULT 'normal' CHECK (trigger_mode IN ('normal', 'sticky')),
    triggers_json TEXT NOT NULL DEFAULT '[]',
    match_turns INTEGER NOT NULL DEFAULT 1 CHECK (match_turns >= 1),
    fuzzy INTEGER NOT NULL DEFAULT 1 CHECK (fuzzy IN (0, 1)),
    word_order TEXT NOT NULL DEFAULT 'any_order' CHECK (word_order IN ('phrase', 'in_order', 'any_order', 'any_word')),
    cooldown INTEGER NOT NULL DEFAULT 0 CHECK (cooldown >= 0),
    connection_id TEXT NOT NULL DEFAULT '',
    overrides_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createPartyMemberPositionIndex = `CREATE INDEX idx_party_member_position ON party_member(position, member_id)`

const createExtensionStore = `CREATE TABLE extension_store (
    ext_uid TEXT NOT NULL,
    namespace TEXT NOT NULL,
    entry TEXT NOT NULL,
    value_json TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (ext_uid, namespace, entry)
)`

// --- Action and media tables (profile tier migration 4 + chat tier migration 3) ---

const createOwnerAction = `CREATE TABLE owner_action (
    id TEXT PRIMARY KEY,
    owner_kind TEXT NOT NULL CHECK (owner_kind IN ('character', 'universe', 'guided')),
    owner_id TEXT NOT NULL DEFAULT '',
    idempotency_key TEXT NOT NULL,
    body_hash TEXT NOT NULL,
    type TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}',
    state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'cancelled', 'error')),
    seq INTEGER NOT NULL,
    job_id TEXT NOT NULL DEFAULT '',
    outcome_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    terminal_at INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 1,
    UNIQUE (owner_kind, owner_id, idempotency_key)
)`

const createOwnerActionStateIndex = `CREATE INDEX idx_owner_action_state ON owner_action(owner_kind, owner_id, state, seq)`

const createEntityMedia = `CREATE TABLE entity_media (
    id TEXT PRIMARY KEY,
    entity_kind TEXT NOT NULL CHECK (entity_kind IN ('character', 'universe')),
    entity_id TEXT NOT NULL,
    storage_path TEXT NOT NULL,
    mime TEXT NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    tags_json TEXT NOT NULL DEFAULT '[]',
    note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createEntityMediaOwnerIndex = `CREATE INDEX idx_entity_media_owner ON entity_media(entity_kind, entity_id, created_at, id)`

const createEntityMediaShortIndex = `CREATE UNIQUE INDEX idx_entity_media_short ON entity_media(entity_kind, entity_id, short_id) WHERE short_id <> ''`

const createChatAction = `CREATE TABLE chat_action (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    body_hash TEXT NOT NULL,
    type TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}',
    state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'cancelled', 'error')),
    seq INTEGER NOT NULL,
    job_id TEXT NOT NULL DEFAULT '',
    outcome_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    terminal_at INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createChatActionStateSeqIndex = `CREATE INDEX idx_chat_action_state_seq ON chat_action(state, seq)`

const createChatImage = `CREATE TABLE chat_image (
    id TEXT PRIMARY KEY,
    position INTEGER NOT NULL,
    anchor_turn_id TEXT,
    variant_of TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('queued', 'generating', 'ready', 'error', 'cancelled')),
    origin TEXT NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual', 'raw', 'scene')),
    prompt TEXT NOT NULL DEFAULT '',
    negative TEXT NOT NULL DEFAULT '',
    focus TEXT NOT NULL DEFAULT '',
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    seed INTEGER NOT NULL DEFAULT 0,
    steps INTEGER NOT NULL DEFAULT 0,
    cfg REAL NOT NULL DEFAULT 0,
    provider TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    storage_path TEXT NOT NULL DEFAULT '',
    mime TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`

const createChatImagePositionIndex = `CREATE INDEX idx_chat_image_position ON chat_image(position, id)`

const createChatImageVariantIndex = `CREATE INDEX idx_chat_image_variant ON chat_image(variant_of)`

const createLLMCall = `CREATE TABLE llm_call (
    id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    job_id TEXT NOT NULL DEFAULT '',
    stage TEXT NOT NULL DEFAULT '',
    purpose TEXT NOT NULL DEFAULT '',
    record_json TEXT NOT NULL,
    request_json TEXT NOT NULL DEFAULT ''
)`

const createLLMCallCreatedIndex = `CREATE INDEX idx_llm_call_created ON llm_call(created_at, id)`

// Rows a running regenerate deleted from chat_row, with the same row columns,
// kept until the regenerate settles. keep_through_id is the row the regenerate
// kept as the end of the log.
const createReplacedRow = `CREATE TABLE replaced_row (
    id TEXT PRIMARY KEY,
    keep_through_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    role TEXT NOT NULL,
    text TEXT NOT NULL,
    summary TEXT NOT NULL,
    compressed_text TEXT NOT NULL,
    compressed_at INTEGER NOT NULL,
    compressed_model TEXT NOT NULL,
    origin TEXT NOT NULL,
    member_id TEXT NOT NULL,
    meta_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    variants_json TEXT NOT NULL,
    variant_index INTEGER NOT NULL
)`

// migration is one ordered schema version. Every tier's baseline is version 1;
// later versions are appended to the tier's slice and never edited in place.
type migration struct {
	version    int
	statements []string
}

const createEntityFavorite = `CREATE TABLE entity_favorite (
    kind TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (kind, entity_id)
)`

// cleanupTrigger drops the row that rows keeps about an entity together with
// the entity.
func cleanupTrigger(rows, what, kind, table string) string {
	return `CREATE TRIGGER trg_` + table + `_` + what + ` AFTER DELETE ON ` + table + `
BEGIN DELETE FROM ` + rows + ` WHERE kind = '` + kind + `' AND entity_id = OLD.id; END`
}

// chatBooksOff selects the lorebooks a chat of v18 had switched off.
const chatBooksOff = `SELECT t.key FROM chat_settings, json_each(chat_settings.data_json, '$."toggles.lorebook"') AS t WHERE t.value = 0`

var tierMigrations = map[Tier][]migration{
	System: {
		{
			version: 1,
			statements: []string{
				createSchemaMigration,
				createSystemConfig,
				createAccount,
				createSessionFamily,
				createSessionFamilyAccountIndex,
				createSigningKey,
				createInvitation,
				createInvitationAccountIndex,
			},
		},
		{
			version: 2,
			statements: []string{
				createAuthAudit,
				createAuthAuditCreatedIndex,
				createAuthAuditAccountIndex,
			},
		},
		{
			version: 3,
			statements: []string{
				createAuthState,
				createAuthDormant,
			},
		},
		{
			// v4: auth mode is derived from account rows, never stored.
			// Drop the designation/dormancy tables and clear any legacy
			// auth.mode system-config override so strict config reads work.
			version: 4,
			statements: []string{
				`DROP TABLE auth_state`,
				`DROP TABLE auth_dormant`,
				`DELETE FROM system_config WHERE key = 'auth.mode'`,
			},
		},
		{
			// v5: accounts gain descriptive fields.
			version: 5,
			statements: []string{
				`ALTER TABLE account ADD COLUMN display_name TEXT NOT NULL DEFAULT ''`,
				`ALTER TABLE account ADD COLUMN note TEXT NOT NULL DEFAULT ''`,
			},
		},
		{
			// v6: links that show one picture without an account.
			version:    6,
			statements: []string{createPublicLink, createPublicLinkAccountIndex},
		},
		{
			// v7: HTTPS for other devices, and the tokens it needs.
			version:    7,
			statements: []string{createSecret, createHomeAccess},
		},
		{
			// v8: an account is known by its username alone.
			version: 8,
			statements: []string{
				`ALTER TABLE account DROP COLUMN display_name`,
				`ALTER TABLE account DROP COLUMN note`,
			},
		},
		{
			// v9: a profile can end its sessions after a time without activity.
			version: 9,
			statements: []string{
				`ALTER TABLE account ADD COLUMN idle_logout_minutes INTEGER NOT NULL DEFAULT 0 CHECK (idle_logout_minutes >= 0)`,
				`ALTER TABLE session_family ADD COLUMN active_at INTEGER NOT NULL DEFAULT 0`,
				`UPDATE session_family SET active_at = updated_at`,
			},
		},
		{
			// v10: a profile chooses the interface it lands in; '' has not chosen.
			version:    10,
			statements: []string{`ALTER TABLE account ADD COLUMN ui TEXT NOT NULL DEFAULT ''`},
		},
		{
			// v11: an administrator can limit the media files of an account.
			version: 11,
			statements: []string{
				`ALTER TABLE account ADD COLUMN media_limit_bytes INTEGER NOT NULL DEFAULT 0 CHECK (media_limit_bytes >= 0)`,
			},
		},
	},
	Profile: {
		{
			version: 1,
			statements: []string{
				createSchemaMigration,
				createProfileConfig,
				createSeedProvenance,
				createSeedMarker,
			},
		},
		{
			version: 2,
			statements: []string{
				createSecret,
				createAPIConfig,
				createAPIConfigSecretIndex,
				createConnection,
				createConnectionAPIIndex,
				createUniverse,
				createCharacterSheet,
				createLorebook,
				createLorebookEntry,
				createLorebookEntryBookIndex,
				createPromptbookEntry,
				createQuickReply,
				createQuickReplyShortcutIndex,
				createUIState,
				createUIStateScopeIndex,
				createUIStateUIIndex,
				createUIStateEvent,
				createUIStateFeed,
			},
		},
		{
			version: 3,
			statements: []string{
				createChat,
				createChatUpdatedIndex,
			},
		},
		{
			version: 4,
			statements: []string{
				createOwnerAction,
				createOwnerActionStateIndex,
				createEntityMedia,
				createEntityMediaOwnerIndex,
			},
		},
		{
			version: 5,
			statements: []string{
				`ALTER TABLE lorebook ADD COLUMN display_name TEXT NOT NULL DEFAULT ''`,
				`ALTER TABLE promptbook_entry ADD COLUMN display_name TEXT NOT NULL DEFAULT ''`,
				`ALTER TABLE quick_reply ADD COLUMN display_name TEXT NOT NULL DEFAULT ''`,
				`ALTER TABLE quick_reply ADD COLUMN created_by TEXT NOT NULL DEFAULT ''`,
				`ALTER TABLE quick_reply ADD COLUMN version TEXT NOT NULL DEFAULT '1.0'`,
				`ALTER TABLE quick_reply ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'`,
				`UPDATE lorebook SET display_name = name WHERE display_name = ''`,
				`UPDATE promptbook_entry SET display_name = name WHERE display_name = ''`,
				`UPDATE quick_reply SET display_name = name WHERE display_name = ''`,
			},
		},
		{
			// v6: API rows gain a required display name. Existing rows backfill
			// from the base URL (or the fixed endpoint) so strict validation
			// and UI listings always see a non-empty name.
			version: 6,
			statements: []string{
				`ALTER TABLE api_config ADD COLUMN name TEXT NOT NULL DEFAULT ''`,
				`UPDATE api_config SET name = CASE
					WHEN TRIM(base_url) <> '' THEN TRIM(base_url)
					ELSE protocol || ' ' || TRIM(fixed_host) || ':' || fixed_port
				END WHERE TRIM(name) = ''`,
			},
		},
		{
			// v7: max_concurrency 0 means no cap. Stored values are kept.
			version: 7,
			statements: []string{
				`ALTER TABLE api_config RENAME COLUMN max_concurrency TO max_concurrency_v6`,
				`ALTER TABLE api_config ADD COLUMN max_concurrency INTEGER NOT NULL DEFAULT 0 CHECK (max_concurrency >= 0)`,
				`UPDATE api_config SET max_concurrency = max_concurrency_v6`,
				`ALTER TABLE api_config DROP COLUMN max_concurrency_v6`,
				`ALTER TABLE connection RENAME COLUMN max_concurrency TO max_concurrency_v6`,
				`ALTER TABLE connection ADD COLUMN max_concurrency INTEGER NOT NULL DEFAULT 0 CHECK (max_concurrency >= 0)`,
				`UPDATE connection SET max_concurrency = max_concurrency_v6`,
				`ALTER TABLE connection DROP COLUMN max_concurrency_v6`,
			},
		},
		{
			// v8: favorites (one table for every library kind, dropped with the
			// entity by trigger) and gallery order.
			version: 8,
			statements: []string{
				createEntityFavorite,
				cleanupTrigger("entity_favorite", "favorite", "universe", "universe"),
				cleanupTrigger("entity_favorite", "favorite", "character", "character_sheet"),
				cleanupTrigger("entity_favorite", "favorite", "lorebook", "lorebook"),
				cleanupTrigger("entity_favorite", "favorite", "promptbook", "promptbook_entry"),
				`ALTER TABLE entity_media ADD COLUMN position INTEGER NOT NULL DEFAULT 0`,
			},
		},
		{
			// v9: lore entries hold one text; compression is a reviewed edit.
			version: 9,
			statements: []string{
				`UPDATE lorebook_entry SET spec_json = json_remove(spec_json, '$.compressed', '$.compressed_at', '$.compressed_model')`,
			},
		},
		{
			// v10: tts connections.
			version: 10,
			statements: []string{
				`ALTER TABLE connection RENAME COLUMN type TO type_v9`,
				`ALTER TABLE connection ADD COLUMN type TEXT NOT NULL DEFAULT 'chat' CHECK (type IN ('chat', 'image', 'tts'))`,
				`UPDATE connection SET type = type_v9`,
				`ALTER TABLE connection DROP COLUMN type_v9`,
			},
		},
		{
			// v11: usage of calls that belong to no chat.
			version:    11,
			statements: []string{createLLMCall, createLLMCallCreatedIndex},
		},
		{
			// v12: what a chat list shows of a chat without opening it. An
			// existing chat has no preview until it is listed once.
			version: 12,
			statements: []string{
				`ALTER TABLE chat ADD COLUMN active_at INTEGER NOT NULL DEFAULT 0`,
				`ALTER TABLE chat ADD COLUMN preview_at INTEGER NOT NULL DEFAULT 0`,
				`ALTER TABLE chat ADD COLUMN preview_json TEXT NOT NULL DEFAULT '{}'`,
				`UPDATE chat SET active_at = updated_at`,
			},
		},
		{
			// v13: the context split has no thresholds beside the context size
			// and no size for a message that is measured anyway. Every seeded
			// profile stored a copy of these settings.
			version: 13,
			statements: []string{
				`UPDATE profile_config SET data_json = json_remove(data_json, '$.scroll.connection.budget.ramp_min', '$.scroll.connection.budget.ramp_max', '$.scroll.connection.budget.current_turn_percent', '$.scroll.connection.budget.current_turn_tokens')`,
				`UPDATE connection SET scroll_json = json_remove(scroll_json, '$.budget.ramp_min', '$.budget.ramp_max', '$.budget.current_turn_percent', '$.budget.current_turn_tokens')`,
				`DELETE FROM seed_provenance WHERE path IN ('scroll.connection.budget.ramp_min', 'scroll.connection.budget.ramp_max', 'scroll.connection.budget.current_turn_percent', 'scroll.connection.budget.current_turn_tokens')`,
			},
		},
		{
			// v14: a party call uses its connection's context size.
			version:    14,
			statements: []string{`UPDATE connection SET party_json = json_remove(party_json, '$.max_window')`},
		},
		{
			// v15: what the provider's model list said the model takes.
			version:    15,
			statements: []string{`ALTER TABLE connection ADD COLUMN listed_context INTEGER NOT NULL DEFAULT 0 CHECK (listed_context >= 0)`},
		},
		{
			// v16: a card lists its displays beside its namespaces. The old
			// per-namespace look goes, so those definitions stay valid and show
			// in the general way.
			version:    16,
			statements: []string{dropNamespaceKey("display"), dropNamespaceKey("columns")},
		},
		{
			// v17: score_match became word_order inside stored entries; older data
			// is refused, see oldestReadable.
			version: 17,
		},
		{
			// v18: the preview of a chat counts its turns; read every one again.
			version:    18,
			statements: []string{`UPDATE chat SET preview_at = 0`},
		},
		{
			// v19: embedding connections.
			version: 19,
			statements: []string{
				`ALTER TABLE connection RENAME COLUMN type TO type_v18`,
				`ALTER TABLE connection ADD COLUMN type TEXT NOT NULL DEFAULT 'chat' CHECK (type IN ('chat', 'image', 'tts', 'embedding'))`,
				`UPDATE connection SET type = type_v18`,
				`ALTER TABLE connection DROP COLUMN type_v18`,
			},
		},
		{
			// v20: the numbered pacing list left the profile settings. Every
			// profile stores it, so older data is refused, see oldestReadable.
			version: 20,
		},
		{
			// v21: gallery pictures have a short id of their own, and keep how they
			// were generated.
			version: 21,
			statements: []string{
				`ALTER TABLE entity_media ADD COLUMN short_id TEXT NOT NULL DEFAULT ''`,
				`UPDATE entity_media SET short_id = 'picture-' || n.at FROM (
					SELECT id, ROW_NUMBER() OVER (PARTITION BY entity_kind, entity_id ORDER BY position, created_at, id) AS at
					FROM entity_media) AS n WHERE n.id = entity_media.id`,
				createEntityMediaShortIndex,
				`ALTER TABLE entity_media ADD COLUMN made_json TEXT NOT NULL DEFAULT ''`,
			},
		},
		{
			// v22: how many pictures each connection made today.
			version: 22,
			statements: []string{`CREATE TABLE image_day (
				connection_id TEXT PRIMARY KEY REFERENCES connection(id) ON DELETE CASCADE,
				day TEXT NOT NULL,
				count INTEGER NOT NULL
			)`},
		},
		{
			// v23: where a library entity came from, and what it was then.
			version: 23,
			statements: []string{
				`CREATE TABLE entity_source (
    kind TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    origin TEXT NOT NULL,
    name TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    original_json TEXT NOT NULL DEFAULT '',
    brought_at INTEGER NOT NULL,
    PRIMARY KEY (kind, entity_id)
)`,
				cleanupTrigger("entity_source", "source", "universe", "universe"),
				cleanupTrigger("entity_source", "source", "character", "character_sheet"),
				cleanupTrigger("entity_source", "source", "lorebook", "lorebook"),
				cleanupTrigger("entity_source", "source", "promptbook", "promptbook_entry"),
			},
		},
		{
			// v24: a quick reply can be for one chat style.
			version:    24,
			statements: []string{`ALTER TABLE quick_reply ADD COLUMN scope_json TEXT NOT NULL DEFAULT '[]'`},
		},
		{
			// v25: creator's notes on lorebooks and promptbook entries.
			version: 25,
			statements: []string{
				`ALTER TABLE lorebook ADD COLUMN note TEXT NOT NULL DEFAULT ''`,
				`ALTER TABLE promptbook_entry ADD COLUMN note TEXT NOT NULL DEFAULT ''`,
			},
		},
		{
			// v26: the notes of a character are an entry of its lorebook.
			version: 26,
			statements: []string{
				`UPDATE character_sheet SET data_json = ` + notesAsEntry("data_json"),
				`UPDATE universe SET data_json = ` + castOf("data_json", notesAsEntry) + ` WHERE json_type(data_json, '$.characters') = 'array'`,
				`UPDATE entity_source SET original_json = json_set(original_json, '$.data', json(` + notesAsEntry("json_extract(original_json, '$.data')") + `))
					WHERE kind = 'character' AND original_json <> ''`,
				`UPDATE entity_source SET original_json = json_set(original_json, '$.data', json(` + castOf("json_extract(original_json, '$.data')", notesAsEntry) + `))
					WHERE kind = 'universe' AND original_json <> '' AND json_type(original_json, '$.data.characters') = 'array'`,
				everyTurnWithoutTrigger("lorebook_entry"),
			},
		},
		{
			// v27: a gallery can be the user's own or a chat's, and hold tracks, with what was
			// measured of them. SQLite changes a CHECK only with a new table.
			version: 27,
			statements: []string{
				strings.Replace(strings.Replace(createEntityMedia, "entity_media (", "entity_media_new (", 1),
					"'character', 'universe'", "'character', 'universe', 'profile', 'chat'", 1),
				`ALTER TABLE entity_media_new ADD COLUMN position INTEGER NOT NULL DEFAULT 0`,
				`ALTER TABLE entity_media_new ADD COLUMN short_id TEXT NOT NULL DEFAULT ''`,
				`ALTER TABLE entity_media_new ADD COLUMN made_json TEXT NOT NULL DEFAULT ''`,
				`ALTER TABLE entity_media_new ADD COLUMN sound_json TEXT NOT NULL DEFAULT ''`,
				`INSERT INTO entity_media_new (id, entity_kind, entity_id, storage_path, mime, size_bytes, tags_json, note, created_at, updated_at, revision, position, short_id, made_json)
					SELECT id, entity_kind, entity_id, storage_path, mime, size_bytes, tags_json, note, created_at, updated_at, revision, position, short_id, made_json FROM entity_media`,
				`DROP TABLE entity_media`,
				`ALTER TABLE entity_media_new RENAME TO entity_media`,
				createEntityMediaOwnerIndex,
				createEntityMediaShortIndex,
			},
		},
		{
			// v28: connections that make music, whose daily maximum is counted with
			// that of pictures.
			version: 28,
			statements: []string{
				`ALTER TABLE connection RENAME COLUMN type TO type_v27`,
				`ALTER TABLE connection ADD COLUMN type TEXT NOT NULL DEFAULT 'chat' CHECK (type IN ('chat', 'image', 'tts', 'music', 'embedding'))`,
				`UPDATE connection SET type = type_v27`,
				`ALTER TABLE connection DROP COLUMN type_v27`,
				`ALTER TABLE image_day RENAME TO made_day`,
			},
		},
		{
			// v29: a character description is for every reply unless the card says
			// otherwise. The former default left universe reactions out and was
			// stored with each card, so it is taken out of them.
			version: 29,
			statements: []string{
				`UPDATE character_sheet SET data_json = ` + descriptionForAll("data_json"),
				`UPDATE universe SET data_json = ` + castOf("data_json", descriptionForAll) + ` WHERE json_type(data_json, '$.characters') = 'array'`,
				`UPDATE entity_source SET original_json = json_set(original_json, '$.data', json(` + descriptionForAll("json_extract(original_json, '$.data')") + `))
					WHERE kind = 'character' AND original_json <> ''`,
				`UPDATE entity_source SET original_json = json_set(original_json, '$.data', json(` + castOf("json_extract(original_json, '$.data')", descriptionForAll) + `))
					WHERE kind = 'universe' AND original_json <> '' AND json_type(original_json, '$.data.characters') = 'array'`,
			},
		},
	},
	Chat: {
		{
			version: 1,
			statements: []string{
				createSchemaMigration,
			},
		},
		{
			version: 2,
			statements: []string{
				createChatSettings,
				createChatRow,
				createChatRowPositionIndex,
				createChatRowFTS,
				createCompressionLease,
				createChatLorebook,
				createChatLorebookEntry,
				createChatLorebookEntryBookIndex,
				createStarredEntry,
				createStarredEntryPositionIndex,
				createPartyState,
				createPartyMember,
				createPartyMemberPositionIndex,
				createExtensionStore,
			},
		},
		{
			version: 3,
			statements: []string{
				createChatAction,
				createChatActionStateSeqIndex,
				createChatImage,
				createChatImagePositionIndex,
				createChatImageVariantIndex,
			},
		},
		{
			// Reply variants belong to their row: every text in generation order
			// (empty when there is only one) and the selected index.
			version: 4,
			statements: []string{
				`ALTER TABLE chat_row ADD COLUMN variants_json TEXT NOT NULL DEFAULT '[]'`,
				`ALTER TABLE chat_row ADD COLUMN variant_index INTEGER NOT NULL DEFAULT 0`,
			},
		},
		{
			version: 5,
			statements: []string{
				createLLMCall,
				createLLMCallCreatedIndex,
			},
		},
		{
			version: 6,
			statements: []string{
				createReplacedRow,
			},
		},
		{
			version: 7,
			statements: []string{
				`UPDATE chat_lorebook_entry SET spec_json = json_remove(spec_json, '$.compressed', '$.compressed_at', '$.compressed_model')`,
			},
		},
		{
			// v8: an automatic picture names the reply it was made for.
			version: 8,
			statements: []string{
				`ALTER TABLE chat_image ADD COLUMN reply_row_id TEXT NOT NULL DEFAULT ''`,
			},
		},
		{
			// v9: spoken parts of a row; key is the hash of what was spoken how.
			version: 9,
			statements: []string{
				`CREATE TABLE chat_audio (
    id TEXT PRIMARY KEY,
    row_id TEXT NOT NULL,
    key TEXT NOT NULL,
    mime TEXT NOT NULL,
    storage_path TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (row_id, key)
)`,
			},
		},
		{
			// v10: what each reply's writes to the card's stored values replaced.
			// ord is the order of the writes; version names one text of a row.
			version: 10,
			statements: []string{
				`CREATE TABLE extension_change (
    ord INTEGER NOT NULL,
    row_id TEXT NOT NULL,
    version TEXT NOT NULL,
    ext_uid TEXT NOT NULL,
    namespace TEXT NOT NULL,
    entry TEXT NOT NULL,
    before_json TEXT,
    after_json TEXT,
    applied INTEGER NOT NULL
)`,
			},
		},
		{
			// v11: a message that changed stored values keeps all of them as they
			// are after it, per version of its text; row_id '' holds the ones from
			// before the first change. The undo history of v10 is not carried over.
			version: 11,
			statements: []string{
				`CREATE TABLE extension_dataset (
    row_id TEXT NOT NULL,
    version TEXT NOT NULL,
    values_json TEXT NOT NULL,
    showing INTEGER NOT NULL,
    PRIMARY KEY (row_id, version)
)`,
				`DROP TABLE extension_change`,
			},
		},
		{
			// v12: parallel and sequential replies are told apart, and one member
			// per turn is an order, not a way to reply.
			version: 12,
			statements: []string{
				`ALTER TABLE party_state RENAME TO party_state_v11`,
				`CREATE TABLE party_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    next_member_seq INTEGER NOT NULL DEFAULT 1 CHECK (next_member_seq >= 1),
    order_mode TEXT NOT NULL DEFAULT 'roster' CHECK (order_mode IN ('roster', 'random', 'rotate')),
    response_mode TEXT NOT NULL DEFAULT 'parallel' CHECK (response_mode IN ('parallel', 'sequential', 'grouped')),
    universe_reaction TEXT NOT NULL DEFAULT 'off' CHECK (universe_reaction IN ('off', 'user', 'grouped', 'individual')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`,
				`INSERT INTO party_state (id, next_member_seq, order_mode, response_mode, universe_reaction, created_at, updated_at, revision)
SELECT id, next_member_seq, CASE response_mode WHEN 'individual-turn' THEN 'rotate' ELSE order_mode END,
       CASE response_mode WHEN 'grouped' THEN 'grouped' ELSE 'parallel' END, universe_reaction, created_at, updated_at, revision
FROM party_state_v11`,
				`DROP TABLE party_state_v11`,
			},
		},
		{
			// v13: only the members' triggers decide who replies, with an optional
			// fallback for a turn that triggers nobody. Who spoke when is read
			// from the messages, which a regenerate or a rewind takes back.
			version: 13,
			statements: []string{
				`ALTER TABLE party_state ADD COLUMN fallback TEXT NOT NULL DEFAULT 'none' CHECK (fallback IN ('none', 'longest_waiting'))`,
				`UPDATE party_state SET order_mode = 'roster' WHERE order_mode = 'rotate'`,
				`ALTER TABLE party_member DROP COLUMN last_spoke_turn`,
			},
		},
		{
			// v14: a member's keywords are searched as a lore entry's are. In stored
			// entries score_match became word_order; older data is refused, see
			// oldestReadable.
			version: 14,
			statements: []string{
				`ALTER TABLE party_member ADD COLUMN match_turns INTEGER NOT NULL DEFAULT 1 CHECK (match_turns >= 1)`,
				`ALTER TABLE party_member ADD COLUMN fuzzy INTEGER NOT NULL DEFAULT 1 CHECK (fuzzy IN (0, 1))`,
				`ALTER TABLE party_member ADD COLUMN word_order TEXT NOT NULL DEFAULT 'any_order' CHECK (word_order IN ('phrase', 'in_order', 'any_order'))`,
				`ALTER TABLE party_member ADD COLUMN cooldown INTEGER NOT NULL DEFAULT 0 CHECK (cooldown >= 0)`,
			},
		},
		{
			// v15: the avatars the user took out of a picture, "kind:id" with
			// spaces between.
			version: 15,
			statements: []string{
				`ALTER TABLE chat_image ADD COLUMN without_avatars TEXT NOT NULL DEFAULT ''`,
			},
		},
		{
			// v16: chat pictures have a short id and tags as gallery pictures do.
			// The versions of a reply name their automatic pictures; the ones from
			// before stay with the turn.
			version: 16,
			statements: []string{
				`ALTER TABLE chat_image ADD COLUMN short_id TEXT NOT NULL DEFAULT ''`,
				`ALTER TABLE chat_image ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'`,
				`UPDATE chat_image SET reply_row_id = '', short_id = 'picture-' || n.at FROM (
					SELECT id, ROW_NUMBER() OVER (ORDER BY position, created_at, id) AS at
					FROM chat_image) AS n WHERE n.id = chat_image.id`,
				`CREATE UNIQUE INDEX idx_chat_image_short ON chat_image(short_id) WHERE short_id <> ''`,
			},
		},
		{
			// v17: pictures made to stand behind the chat.
			version: 17,
			statements: []string{
				`ALTER TABLE chat_image ADD COLUMN background INTEGER NOT NULL DEFAULT 0 CHECK (background IN (0, 1))`,
			},
		},
		{
			// v18: the size of the picture file, beside the size asked for.
			version: 18,
			statements: []string{
				`ALTER TABLE chat_image ADD COLUMN file_width INTEGER NOT NULL DEFAULT 0`,
				`ALTER TABLE chat_image ADD COLUMN file_height INTEGER NOT NULL DEFAULT 0`,
			},
		},
		{
			// v19: the context size and the rebuild interval belong to the
			// connection alone.
			version: 19,
			statements: []string{
				`UPDATE chat_settings SET data_json = json_remove(data_json, '$."context.settings.max_tokens"', '$."context.settings.rebuild_turns"')`,
			},
		},
		{
			// v20: a chat has exactly one lorebook, so its entries need no other
			// table. Those of earlier ones, quick notes included, keep their old
			// order; a name used twice gets its lorebook's name added, and the
			// entries of a lorebook that was off are off.
			version: 20,
			statements: []string{
				`UPDATE chat_lorebook_entry SET spec_json = json_set(spec_json, '$.enabled', json('false')) WHERE book_id IN (` + chatBooksOff + `)`,
				`UPDATE starred_note SET enabled = 0 WHERE book_scope = 'chat' AND book_id IN (` + chatBooksOff + `)`,
				`UPDATE chat_settings SET data_json = json_set(data_json, '$."toggles.lorebook"', json((
					SELECT json_group_object(t.key, json(CASE t.value WHEN 0 THEN 'false' ELSE 'true' END))
					FROM json_each(chat_settings.data_json, '$."toggles.lorebook"') AS t WHERE t.key NOT IN (SELECT id FROM chat_lorebook))))
				WHERE json_type(data_json, '$."toggles.lorebook"') = 'object'`,
				`CREATE TABLE chat_lorebook_entry_v20 (
    id TEXT PRIMARY KEY,
    entry_key TEXT NOT NULL UNIQUE,
    position INTEGER NOT NULL DEFAULT 0,
    spec_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`,
				`INSERT INTO chat_lorebook_entry_v20 (id, entry_key, position, spec_json, created_at, updated_at, revision)
SELECT e.id, CASE
        WHEN e.nth = 1 THEN e.entry_key
        WHEN EXISTS (SELECT 1 FROM chat_lorebook_entry AS o WHERE o.entry_key = e.longer) THEN e.longer || ' ' || e.id
        ELSE e.longer END, e.at, e.spec_json, e.created_at, e.updated_at, e.revision
FROM (
    SELECT e.*, e.entry_key || ' (' || b.name || ')' AS longer,
        ROW_NUMBER() OVER (ORDER BY b.name, b.id, e.position, e.id) - 1 AS at,
        ROW_NUMBER() OVER (PARTITION BY e.entry_key ORDER BY b.name = 'Notes', b.name, b.id) AS nth
    FROM chat_lorebook_entry AS e JOIN chat_lorebook AS b ON b.id = e.book_id) AS e`,
				`DROP TABLE chat_lorebook_entry`,
				`DROP TABLE chat_lorebook`,
				`ALTER TABLE chat_lorebook_entry_v20 RENAME TO chat_lorebook_entry`,
				`CREATE INDEX idx_chat_lorebook_entry_position ON chat_lorebook_entry(position, id)`,
				`CREATE TABLE starred_note_v20 (
    id TEXT PRIMARY KEY,
    entry_id TEXT NOT NULL,
    book_id TEXT NOT NULL DEFAULT '',
    book_scope TEXT NOT NULL DEFAULT 'chat' CHECK (book_scope IN ('chat', 'profile', 'universe')),
    position INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    comment TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    UNIQUE (book_scope, book_id, entry_id)
)`,
				`INSERT INTO starred_note_v20 (id, entry_id, book_id, book_scope, position, enabled, comment, created_at, updated_at, revision)
SELECT id, entry_id, CASE book_scope WHEN 'chat' THEN '' ELSE book_id END, book_scope, position, enabled, comment, created_at, updated_at, revision FROM starred_note`,
				`DROP TABLE starred_note`,
				`ALTER TABLE starred_note_v20 RENAME TO starred_note`,
				createStarredEntryPositionIndex,
			},
		},
		{
			// v21: an entry can be about one character, and a star can stand on an
			// entry of a character's own lorebook.
			version: 21,
			statements: []string{
				`ALTER TABLE chat_lorebook_entry ADD COLUMN character_id TEXT NOT NULL DEFAULT ''`,
				`CREATE TABLE starred_note_v21 (
    id TEXT PRIMARY KEY,
    entry_id TEXT NOT NULL,
    book_id TEXT NOT NULL DEFAULT '',
    book_scope TEXT NOT NULL DEFAULT 'chat' CHECK (book_scope IN ('chat', 'profile', 'universe', 'character')),
    position INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    comment TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    UNIQUE (book_scope, book_id, entry_id)
)`,
				`INSERT INTO starred_note_v21 SELECT id, entry_id, book_id, book_scope, position, enabled, comment, created_at, updated_at, revision FROM starred_note`,
				`DROP TABLE starred_note`,
				`ALTER TABLE starred_note_v21 RENAME TO starred_note`,
				createStarredEntryPositionIndex,
				everyTurnWithoutTrigger("chat_lorebook_entry"),
			},
		},
		{
			// v22: a member has no named switches, and a member without a trigger
			// never replies by itself. Older data is refused, see oldestReadable,
			// so this table is always empty.
			version:    22,
			statements: []string{`DROP TABLE party_member`, createPartyMemberV22, createPartyMemberPositionIndex},
		},
		{
			// v23: pictures whose turn is gone stay in the chat's gallery.
			version: 23,
			statements: []string{
				`ALTER TABLE chat_image ADD COLUMN removed INTEGER NOT NULL DEFAULT 0 CHECK (removed IN (0, 1))`,
			},
		},
	},
}

// notesAsEntry is SQL for the character data in expr with its notes, unless they
// are empty, as one more entry of its lorebook. They keep their settings.
func notesAsEntry(expr string) string {
	entries := `json(coalesce(json_extract(` + expr + `, '$.entries'), '[]'))`
	return `json_remove(CASE WHEN trim(coalesce(json_extract(` + expr + `, '$.notes.description'), '')) = '' THEN ` + expr + `
		ELSE json_set(` + expr + `, '$.entries', json_insert(` + entries + `, '$[#]', json_object(
			'key', CASE WHEN EXISTS (SELECT 1 FROM json_each(` + entries + `) AS e WHERE json_extract(e.value, '$.key') = 'Notes')
				THEN 'Notes of the character' ELSE 'Notes' END,
			'position', (SELECT coalesce(max(json_extract(e.value, '$.position')), -1) + 1 FROM json_each(` + entries + `) AS e),
			'spec', json(json_extract(` + expr + `, '$.notes'))))) END, '$.notes')`
}

// descriptionForAll is SQL for the character data in expr without the surfaces
// of its description where they are the two every save used to fill in.
func descriptionForAll(expr string) string {
	return `CASE WHEN json_extract(` + expr + `, '$.description.surfaces') = '["user","party"]'
		THEN json_remove(` + expr + `, '$.description.surfaces') ELSE ` + expr + ` END`
}

// castOf is SQL for the card data in expr with change made to the data of every
// character in it.
func castOf(expr string, change func(expr string) string) string {
	data := `json_extract(c.value, '$.data')`
	return `json_set(` + expr + `, '$.characters', json((SELECT json_group_array(
		CASE WHEN json_type(c.value, '$.data') = 'object' THEN json_set(c.value, '$.data', json(` + change(data) + `)) ELSE json(c.value) END)
		FROM json_each(` + expr + `, '$.characters') AS c)))`
}

// oldestReadable is the version from which a tier's stored data has the shape
// this binary reads. Data from before it is refused untouched: until 1.0 stored
// entries are not converted. A tier without one takes every older version. A
// profile stores all shipped settings, so removing or narrowing one of them
// raises the profile's; docsgen fails until it is.
var oldestReadable = map[Tier]int64{Profile: 20, Chat: 22}

// OldestReadable is the oldest version of a tier's data this binary reads; 0 is
// every version.
func OldestReadable(tier Tier) int64 { return oldestReadable[tier] }

// checkNotTooOld refuses a database file from before oldestReadable, without
// writing to it. A new or still empty file passes.
func checkNotTooOld(ctx context.Context, path string, tier Tier) error {
	oldest := oldestReadable[tier]
	if oldest == 0 {
		return nil
	}
	if info, err := os.Stat(path); errors.Is(err, os.ErrNotExist) || err == nil && info.Size() == 0 {
		return nil
	}
	version, err := SchemaVersion(ctx, path)
	if err != nil {
		return err
	}
	return tooOld(version, tier)
}

func tooOld(version int64, tier Tier) error {
	if version > 0 && version < oldestReadable[tier] {
		return fmt.Errorf("%w: tier %s at version %d, binary reads %d and later", ErrSchemaTooOld, tier, version, oldestReadable[tier])
	}
	return nil
}

// dropNamespaceKey removes a key from the first 8 namespaces of the first 8
// extensions of every universe card.
func dropNamespaceKey(key string) string {
	var paths strings.Builder
	for ext := range 8 {
		for ns := range 8 {
			fmt.Fprintf(&paths, ", '$.extensions[%d].namespaces[%d].%s'", ext, ns, key)
		}
	}
	return `UPDATE universe SET data_json = json_remove(data_json` + paths.String() + `) WHERE data_json LIKE '%"namespaces"%'`
}

// SchemaSQL returns the tier's ordered migration DDL as descriptive SQL; the
// slice index is version-1. It is exported for docsgen and does not execute
// anything.
func SchemaSQL(tier Tier) []string {
	migs, ok := tierMigrations[tier]
	if !ok {
		return nil
	}
	out := make([]string, len(migs))
	for i, m := range migs {
		if len(m.statements) == 0 {
			out[i] = "-- No change to the tables;"
			continue
		}
		parts := make([]string, len(m.statements))
		for j, stmt := range m.statements {
			s := strings.TrimSpace(stmt)
			if !strings.HasSuffix(s, ";") {
				s += ";"
			}
			parts[j] = s
		}
		out[i] = strings.Join(parts, "\n\n")
	}
	return out
}

// migrate ensures schema_migration exists, rejects databases newer than the
// binary, and applies the missing migrations in one immediate transaction, so a
// crash never leaves a database between two versions.
func migrate(ctx context.Context, sqlDB *sql.DB, migs []migration) error {
	maxVersion := len(migs)
	for i, m := range migs {
		if m.version != i+1 {
			return fmt.Errorf("storage: migration order broken: index %d has version %d", i, m.version)
		}
	}

	return execImmediate(ctx, sqlDB, func(tx Tx) error {
		if _, err := tx.Exec(ctx, createSchemaMigration); err != nil {
			return err
		}
		var current int
		if err := tx.QueryRow(ctx, `SELECT COALESCE(MAX(version), 0) FROM schema_migration`).Scan(&current); err != nil {
			return err
		}
		if current > maxVersion {
			return ErrSchemaTooNew
		}
		for _, m := range migs[current:] {
			for _, stmt := range m.statements {
				if _, err := tx.Exec(ctx, stmt); err != nil {
					return fmt.Errorf("storage: apply migration %d: %w", m.version, err)
				}
			}
			if _, err := tx.Exec(ctx,
				`INSERT INTO schema_migration (version, applied_at) VALUES (?, ?)`,
				m.version, time.Now().UnixMilli(),
			); err != nil {
				return fmt.Errorf("storage: record migration %d: %w", m.version, err)
			}
		}
		return nil
	})
}

// everyTurnWithoutTrigger writes the cadence of every turn into the entries that
// had no trigger, which used to mean the same.
func everyTurnWithoutTrigger(table string) string {
	return `UPDATE ` + table + ` SET spec_json = json_set(spec_json, '$.on_turn_count', 1)
		WHERE COALESCE(json_extract(spec_json, '$.on_turn_count'), 0) = 0
			AND json_extract(spec_json, '$.probability') IS NULL
			AND COALESCE(json_array_length(spec_json, '$.match.keyword.list'), 0) = 0
			AND NOT COALESCE(json_extract(spec_json, '$.match.relevance'), 0)`
}
