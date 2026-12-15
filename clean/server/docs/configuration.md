# Configuration

**Purpose.** Resolve runtime values from four scopes with one precedence chain and one owner per key, materialize shipped defaults into profile config with provenance, and validate shipped content strictly. Configuration exists so no feature invents its own fallback or writes another domain's settings.

## Scope chain

`application -> profile -> profile domain (selected connection / card / scenario) -> local (chat / request)`

- Broad to narrow; a missing narrow value inherits; an explicit clear/null restores inheritance; request scope is one-shot.
- `application`: flags/env, `system_config`, shipped `defaults/configs`. `profile`: `user.config`. `local`: chat settings and per-chat overrides.
- **One owner per key:** every key has one resolving owner and one reader path. Adding a key means adding its reader and an owner-matrix entry; a key without both is not added.
- Domain snapshots (connection image/scroll fields, card overrides) are stored values, not live reads of shipped defaults; editing a default never silently changes an existing snapshot.
- **Model behavior lives with the model:** the connection carries model, options, tokenizer, context size, and scroll/party behavior, with profile defaults alongside it and explicit chat/request overrides that clear back to inheritance. Prompt text/content comes from cards/scenarios/lore/promptbook, never from loose anchors attached to a chat.
- **Chat settings: inherit vs creation snapshot:** chat settings are sparse overrides over effective profile/connection values. Keys marked in the owner matrix as creation-snapshot (e.g. connection selection, promptbook attachments, image/scroll/party setup where stability matters) are materialized into chat settings at chat creation from the effective values and then act as normal chat values; later profile changes do not silently rewrite them. Other keys keep inheriting live; clear returns to inheritance. This is the intentional chat-tier duplication of profile data (preserve creation setup), while entities such as universe/connection remain references.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Load, merge, validate shipped defaults | defaults manager | strict schema; provenance per leaf |
| Profile config aggregate + patch/clear | profile-config manager | single writer for `user.config`; sparse merge |
| Chat settings overrides | chat settings manager | typed sparse patch over profile values; unknown/clear keys rejected |
| System config (`system_config`) | system-config manager | listen/auth/limits keys; one writer |
| Effective profile read (`/profile/effective`) | config resolver | single inherited-value read for editors |
| Seeds and reimport | seed manager | one mechanism: missing leaves, provenance, reset |

Every write to `user.config` goes through the profile-config manager (seed, promptbook refs, compression settings, guided overrides, reset). Domain managers request a patch; they never assemble the aggregate themselves.

## Merge semantics

- Sparse patch: objects merge recursively; `null` deletes; arrays/scalars replace; dotted clear paths allowed; clear wins over value.
- Chat overrides are a typed flat form: only known keys accepted; `0` is a meaningful value distinct from absent; clear removes the override.
- Shipped defaults use lenient JSONC syntax (comments, trailing commas, text blocks) with **strict schema validation**: unknown keys or wrong types fail startup naming file and dotted key. No built-in Go fallback copy; missing defaults are an error. Deployment overrides are restricted to declared namespaces.

## Seeds and provenance

- Units: profile domains, scroll, browser compression knobs, prompt units. One seed manager owns all of them; no separate marker-based preset seeding.
- Apply missing: writes only absent leaves; idempotent; reruns never overwrite an edited leaf.
- Provenance per leaf: status (`seeded|edited|missing`) plus source version/hash; catalog version is a hash of unit ids and versions.
- Skip marker: writing a skip marker suppresses prompt-update prompts for that catalog version.
- Reimport: selected leaves/subtrees reset to shipped values; object subtree reset uses null deletions to drop profile-only keys.
- Profile reset clears profile content, seed provenance, and generic UI-state rows, re-applies missing seeds, and keeps or clears connections and secrets only by explicit flag.

## Reads

- `GET /defaults`: shipped defaults plus sources/provenance view; never profile overrides.
- `GET /profile/effective`: effective (inherited) profile values for editors.
- Unknown keys never silently pass through either read.

## Future hooks

- **D-170 compression split:** server compression policy is system-owned; the profile owns browser-worker fields only; profile writes of server fields are rejected at the API.
- **D-162** model metadata and context-size requirements live with providers/config: an explicit default or error, never a silent number.
- New domains register an owner and a seed unit; reset and listing derive from the registry.
- Future plans (lore surfaces, actions, image stages) add keys by owner + reader entries, not ad hoc reads.

## Dropped legacy

- Multiple writers of `user.config` (seed service, space open, promptbook migration, HTTP routes); marker keys (`defaults_imported`, `defaults_seeded`, ...); legacy lenient single-file defaults and snapshot conversions; legacy compression/scroll migration helpers; legacy `user.config.ui`/`layout`; profile-owned server compression fields; ad hoc seed keys mixed into user config.
