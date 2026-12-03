# Connection settings and pickers

Open work for D-141 and D-073. Owners: `server/src/api/`, `server/src/chat/`, `server/src/user/`, `server/src/httpapi/`, `webui/app/src/components/settings/`, and `webui/app/src/state/connections.ts`.

## D-141 - connection settings export/import

- Add JSON export/import for connection definitions: the connection, provider endpoint/API row, and chat/image/generation options.
- Secrets stay write-only: export only `secret_name`/account references, never ciphertext or plaintext; import reports unresolved secrets.
- Use existing `library.Resolve` skip/overwrite/copy collision rules and identity allocation for name conflicts.

## D-073 - connections workspace, unified defaults, and media network

Status: D-073 complete, including the normal-chat new-chat preselection follow-up; D-141 open.

### Goal

- Settings -> Generation gets a new `Defaults` pane between Connections and Global Queue. It is the single editor for the five profile connection defaults and the image result-URL proxy policy.
- Settings -> Connections becomes a wide workspace: a collapsible cache-groups aside, three side-by-side virtualized lists (secrets, APIs, connections), and one full-width editor with a fixed header and footer.
- Move the default pickers out of Settings -> Profile (party and universe reaction) and Settings -> Images (image and image text), and move the image `trust_proxy` toggle out of Images into Defaults.
- Global Queue stays its own pane: queue caps and adaptive throttling are runtime policy, not defaults.
- Keys do not change: `user.config.connections.chat_connection`, `user.config.connections.party_response_connection`, `user.config.connections.party_generation_connection`, `user.config.universe_generation.party.connection_id`, `user.config.image.image_connection`, `user.config.image.image_text_connection`, and `user.config.image.trust_proxy`.
- No server, storage, or REST API change.

### Defaults pane

Settings -> Generation -> Defaults is a compact settings screen, not the wide Connections workspace. It owns five pickers and one media-network toggle, plus one save bar.

```text
Defaults
+------------------------------------------------------------------+
| Connection defaults                                              |
|   normal chat       [chat-capable connection, new-chat preselection]|
|   party text        [chat-capable connection]                     |
|   universe reaction [chat-capable connection, optional]           |
|   image             [image-capable connection]                    |
|   image text        [image-text-capable connection]               |
+------------------------------------------------------------------+
| Media network                                                    |
|   [x] trust HTTP proxy for provider result URLs                   |
+------------------------------------------------------------------+
| [save defaults]  status                                           |
+------------------------------------------------------------------+
```

- `normal chat`: chat-capable; id 0 means no preselection. Writes `connections.chat_connection`. The WebUI new-chat form preselects it instead of the last-used connection; each chat still stores its own `connection_id`. This is a selector preference only: `chat.CreateSession` and reply resolution never read it, and a stale id falls back to last-used/first.
- `party text`: chat-capable; id 0 means unset. Writes both `connections.party_response_connection` and `connections.party_generation_connection` so response and generation cannot drift.
- `universe reaction`: chat-capable; id 0 means unset (party/chat connection applies). Writes `universe_generation.party.connection_id` and preserves the rest of `universe_generation`.
- `image`: image-capable; id 0 means none/disabled. Writes `image.image_connection`.
- `image text`: image-text-capable; id 0 means chat/universe connection. Writes `image.image_text_connection`.
- `trust HTTP proxy for provider result URLs`: writes `image.trust_proxy`. Help text must say this trusts the configured outbound HTTP proxy as the egress boundary for image result-URL fetches; it is not provider API auth and it does not loosen endpoint resolution.
- Picker options use `connectionOptions` with `meta: ["type", "model"]`; each list is filtered by `connectionsFor`.
- Save diffs against the values loaded on mount and writes only changed roles: zeros clear via the `clear` list, and `trust_proxy` is written as a boolean. Leaf-only patches never spread full domains, so unrelated connection, image, and universe-generation keys are untouched.
- The pane loads profile and connections on mount; it does not subscribe to a draft store. A same-leaf write from another window is last-write-wins; unrelated leaves are never clobbered.
- Add a small `open defaults` link/hint in Settings -> Profile -> party block and Settings -> Images -> connection/network area. It dispatches `open-generation-pane` with `"defaults"`; `settings-screen` switches `_tab = "generation"` and `_pane = "defaults"`. If the link is not worth the extra event, a plain text hint naming Settings -> Generation -> Defaults is enough.

### Existing screen changes

- Settings -> Profile: remove the `connection` and `universe reaction connection` pickers from the party form in `mode="profile"`; drop the connections load and the `connections` write. Keep both pickers in `mode="chat"`.
- Settings -> Images: remove the `Connections` and `Network` groups from profile scope; drop the connections load and exclude `image_connection`, `image_text_connection`, and `trust_proxy` from its save keys. The chat images panel keeps both groups for per-chat overrides.
- Settings -> Generation: add the Defaults pane between Connections and Global Queue; keep Global Queue unchanged.
- Settings -> Connections: only the default badge/star and quick set remain for defaults.

### Default data and writer

- Extend `ProfileDefaultNeed` to `"chat" | "party" | "universe" | "image" | "image_text"`.
- Add `chat` to `ProfileConnectionDefaults`; `profileConnectionDefaults` reads `universe_generation.party.connection_id` and `connections.chat_connection`.
- Generalize `profileDefaultPatch` to nested dotted paths:
  - chat: `connections.chat_connection`;
  - party: `connections.party_response_connection` + `connections.party_generation_connection`;
  - universe: `universe_generation.party.connection_id`;
  - image: `image.image_connection`;
  - image_text: `image.image_text_connection`.
- Add `profileDefaultsPatch(defaults)` returning one `{ config, clear }` for all five roles. `profileDefaultPatch(need, id)` stays the per-role writer for the quick set; both build the same nested config and clear lists.
- The WebUI new-chat form preselection uses `chooseChatConnection`: an explicit pick, then `connections.chat_connection`, then the current value, a newly added connection, the last used, and the first available. Creation still sends the selected `connection_id`; the server has no profile fallback.
- Add two helpers in `state/connections.ts`:
  - `connectionDefaultRoles(connection)` returns the roles the connection can serve (party/universe use the chat capability; image uses image; image text uses image_text);
  - `assignedDefaultRoles(connection, defaults)` returns only roles whose stored id equals the connection id.
- The quick set and the Defaults pane share these helpers; there is one writer path.

### Connections quick set

- Remove `div.group.profile-defaults`, its three `ui-picker` rows, `.profile-defaults`/`.default-*` CSS, and the `defaultRow` render path from Settings -> Connections.
- Keep `_profileDefaults` as a read-only projection from `profileConnectionDefaults(profile.config)` for badges and quick set.
- Connection row: a filled `star` and one `default` badge when `assignedDefaultRoles` is non-empty; the title lists the assigned roles.
- Per-row star button opens one screen-level `ui-popover` anchored to the button:
  - role rows `normal chat`, `party text`, `universe reaction`, `image`, `image text`;
  - checked when the row id is the current default; disabled when `connectionDefaultRoles` does not include the role;
  - toggling calls `setProfileDefault(need, id or 0)` and writes through `profileDefaultPatch` + `saveUserConfig`;
  - only the toggled role's keys appear in the patch or clear list; an unset role stays absent;
  - failure restores the previous `_profileDefaults` and reports in the editor footer.
- Close the popover on outside pointerdown, Escape, list scroll, selection change, and mobile tab change.
- The default badge/star is state only; the quick-set popover is the only defaults actions surface on this page.

### Layout

Desktop (>= 861px)

```text
+----------------------+--------------------------------------------------------------+
| Cache groups         | [Secrets]        [APIs]          [Connections]              |
| filter               | header + add     header + add    header + add               |
| collapse rail        | virtual list     virtual list    virtual list               |
|                      +--------------------------------------------------------------+
|                      | [Editor header: title + type]                                |
|                      | [Editor body: scrollable form fields]                         |
|                      | [Editor footer: status + save/delete/test]                   |
+----------------------+--------------------------------------------------------------+
```

- Host: `display:flex; gap:10px; height:100%; min-height:0; overflow:hidden`.
- Cache aside: `flex: 0 0 280px` expanded, `flex: 0 0 40px` collapsed; border, panel background, internal scroll; header, filter, group list.
- Workspace: `display:grid; grid-template-rows: minmax(170px, 0.42fr) minmax(0, 1fr); gap:10px; min-width:0; min-height:0`.
- Panels row: `display:grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap:10px; min-height:0`.
- Panel: flex column, `min-width:0`, `min-height:0`, border, radius, panel background, `overflow:hidden`; header and filters `flex:none`; body `flex:1; min-height:0`; `virtual-list` fills the body.
- Editor: flex column `min-width:0; min-height:0; overflow:hidden`; header `flex:none`; form `flex:1; min-height:0; display:flex; flex-direction:column`; body `flex:1; min-height:0; overflow:auto`; footer `flex:none; border-top`.
- Keep the editor header and footer visible at all heights; only the body scrolls. The body is a normal overflow region, not virtualized; only the lists use `virtual-list`.
- Reset the editor body scroll to top when selection changes.

### Lists

- Use `virtual-list` for secrets, APIs, and connections:
  - fixed row height 56px for secrets/APIs, 60px for connections;
  - documented row classes only: `.row`, `.row-main`, `.row-name`, `.row-meta`, `.badge`, and row action buttons; no parent CSS may reach the row template;
  - row click selects; row action buttons call `stopPropagation`;
  - selected key uses a typed string (`secret:<name>`, `api:<id>`, `connection:<id>`);
  - `resetKey` follows the filter so a new filter starts at the top.
- Panel headers: title + filtered count + `+` create button. Empty state text stays outside the virtual list.
- Filters:
  - Secrets: name/account.
  - APIs: name/protocol/base URL.
  - Connections: name/type/model/API label plus the existing type select.
  - Cache: model/provider/endpoint/variant/member name; a group stays visible when the group or any member matches.
- Row content:
  - Secrets: name + account, in-use/write-only meta.
  - APIs: name, protocol/id/endpoint/connection-count meta.
  - Connections: name + type badge + optional `default` badge, API/model meta, star/copy/delete actions.
- Cache aside: keep the derived cache groups and same-`CacheKey` highlight; click a member to select its connection. On compact view, switch the active tab to Connections.
- Cache collapse:
  - expanded shows filter and groups; collapsed shows a 40px rail with the expand control and title;
  - compact view turns the aside into a full-width disclosure row, collapsed by default, expanded body capped at 220px with internal scroll;
  - session-only component state; no new profile key or localStorage mirror.

### Editor shell

- Move the `<h3>` and action rows out of `connection-form-views.ts` bodies into one shared shell.
- `renderEditorShell(title, view, status)` renders `.editor-panel` + header + `.editor-form` with `.editor-body` and `.editor-foot`.
- Form view contract: `{ body, footer, submit }`; body owns `.form-grid` and explanatory hints; footer owns submit/delete/test.
- Keep all field names, `formValue`, hidden inputs, `form.requestSubmit()`, and image `use profile defaults` behavior; only the wrapper changes.
- `.form-grid`: `grid-template-columns: repeat(2, minmax(0, 1fr))`, `gap: var(--space-2)`, no max-width cap; one column at <= 1000px and on the compact layout.
- Footer status shows `_error`/`_ok` and the connection test result; max-height 4em with internal scroll for long provider errors.
- New-item state: editor header `New secret` / `New provider endpoint` / `New connection`, empty body, footer holds create/delete-as-appropriate; the empty placeholder is replaced by the form.

### Responsive

- `@media (max-width: 1100px)`: default the cache aside to collapsed; keep the three panels side by side.
- `@media (max-width: 860px)`:
  - host becomes a column;
  - cache aside is the full-width disclosure above the lists;
  - show `ui-tabs` (`Secrets (n)`, `APIs (n)`, `Connections (n)`) and render only the active panel;
  - list region is `flex: 0 0 auto` with `height: clamp(180px, 34vh, 320px)`;
  - editor takes the remaining height (`flex:1; min-height:0`) with the same fixed header/footer;
  - form grid one column.
- Verify no horizontal overflow at 390x844, 768x1024, 1024x768, 1280x800, and 1440x900.

### State and seams

- Replace `_navQuery`/`_navType` with `_secretQuery`, `_apiQuery`, `_connectionQuery`, `_connectionTypeFilter`, `_cacheQuery`.
- Add `_cacheCollapsed`, `_mobileList` (`secrets` | `apis` | `connections`), `_defaultMenu` (`{ connectionId, anchor } | null`).
- Keep `Selection`, `pruneSelection`, `connectionsChanged`, and the load sequence unchanged.
- Add a `list-scroll` composed event to `virtual-list` (dispatched from its existing scroll handler) so a row-anchored default popover closes when the row leaves the rendered window; add a unit test in `ui-virtual-list.test.ts`.
- Add `defaults` to `GenerationPane`, `GENERATION_PANES`, `GENERATION_ALIASES`, and `SettingsTab`; order is Connections, Defaults, Global Queue, Images. Menu children derive from `GENERATION_PANES`.
- No new `ui-*` component; layout stays in `settings-connections.ts` and the new `settings-defaults.ts`.

### Files

- `webui/app/src/components/settings/settings-connections.ts`
- `webui/app/src/components/settings/connection-editor-views.ts`
- `webui/app/src/components/settings/connection-form-views.ts`
- `webui/app/src/components/settings/settings-connections.test.ts`
- `webui/app/src/components/settings/settings-defaults.ts` (new)
- `webui/app/src/components/settings/settings-defaults.test.ts` (new)
- `webui/app/src/components/settings/settings.ts`
- `webui/app/src/components/settings/settings-tabs.ts` + test
- `webui/app/src/components/settings/settings-profile.ts` + test
- `webui/app/src/components/settings/settings-images.ts` + test
- `webui/app/src/components/chat/party-settings-form.ts` + test
- `webui/app/src/components/settings/override-domains.ts` (scope filtering)
- `webui/app/src/state/connections.ts` + test
- `webui/app/src/state/last-connection.ts` + test
- `webui/app/src/components/chat/chat-explorer.ts`, `chat-explorer-views.ts`
- `webui/app/src/components/ui/ui-virtual-list.ts` + test
- `webui/app/src/router.ts` (`SettingsTab`)
- `docs/subsystems/ui.md`
- `docs/plans/PLAN.md`

### Tests

- `settings-defaults.test.ts`:
  - renders five pickers with the stored ids and the proxy toggle;
  - filters each picker by capability;
  - save writes `connections.chat_connection`;
  - save writes `connections.party_response_connection` + `connections.party_generation_connection` together;
  - save writes nested `universe_generation.party.connection_id`;
  - save writes `image.image_connection`, `image.image_text_connection`, and `image.trust_proxy`;
  - unset roles clear only their paths; other keys stay absent;
  - a failed save restores the previous draft and shows the error.
- `settings-connections.test.ts`:
  - renders the cache aside, three panels, and editor shell;
  - each panel uses `virtual-list` and its filter narrows rows;
  - cache collapse toggles the body and filter narrows groups;
  - editor header/footer sit outside `.editor-body`; save is in the footer; selection resets the body scroll;
  - no `.profile-defaults` block remains;
  - a connection that matches a role renders the `default` badge and filled star; a non-default connection does not;
  - the star popover enables only capable roles;
  - toggling normal chat writes only `connections.chat_connection`; toggling party writes both party keys; toggling universe writes the nested key; toggling image/image text writes only their leaf;
  - clearing writes only that role's clear paths; an unset role makes no write;
  - failed write restores the previous badge state and shows the error in the footer.
- `state/connections.test.ts`: `connectionDefaultRoles` capability matrix, `assignedDefaultRoles`, `profileDefaultsPatch` nested paths (including `connections.chat_connection`), absent defaults.
- `state/last-connection.test.ts`: `chooseChatConnection` order (explicit pick, profile default, current, new, last used, first) and deleted-id fallbacks.
- `ui-virtual-list.test.ts`: `list-scroll` fires from the viewport scroll.
- `settings-tabs.test.ts`: pane order and aliases (`defaults`, `generation` -> queue, `connections`, `queue`, `images`).
- `settings-profile.test.ts`: no party/universe connection pickers in profile mode; the Defaults hint/link is present.
- `settings-images.test.ts`: no image/image-text pickers and no trust-proxy toggle; image defaults still save.
- `party-settings-form.test.ts`: chat mode keeps the connection pickers; profile mode omits them.
- Commands: `cd webui; cmd /c npm test -- src/components/settings/settings-connections.test.ts src/components/settings/settings-defaults.test.ts src/components/settings/settings-tabs.test.ts src/components/settings/settings-profile.test.ts src/components/settings/settings-images.test.ts src/components/chat/party-settings-form.test.ts src/state/connections.test.ts src/state/last-connection.test.ts src/components/ui/ui-virtual-list.test.ts`; `cmd /c npm run build`.
- Manual: inspect 390x844, 768x1024, 1024x768, 1280x800, 1440x900; no page-level scrollbars; editor header/footer fixed; popover closes on list scroll; Defaults save leaves unrelated config keys untouched.

### Phases

- [x] Phase 1: state helpers + Defaults data (`ProfileDefaultNeed`/`universe`, nested patches, role helpers) with tests. Verified: `npm test` (150 files, 845 tests) and `npx tsc --noEmit` clean.
- [x] Phase 2: new Defaults pane + Generation pane/tab/alias wiring; trust proxy moved to Defaults; Profile/Images pickers removed with Defaults hints/links. Verified: targeted settings/state tests, `npm test` (151 files, 854 tests), `npx tsc --noEmit` clean.
- [x] Phase 3: editor shell + form body/footer split in Connections. Verified: `npm test -- src/components/settings/settings-connections.test.ts` (29 tests) and `npx tsc --noEmit` clean.
- [x] Phase 4: cache aside + three virtualized panels + filters + responsive tabs; old nav render path and `.profile-defaults` pickers dropped with it. Verified: `npm test -- src/components/settings/settings-connections.test.ts src/components/ui/ui-virtual-list.test.ts` (38 tests), full `npm test` (151 files, 866 tests), and `npx tsc --noEmit` clean.
- [x] Phase 5: default badges/star + four-role popover quick set. Verified: `npm test -- src/components/settings/settings-connections.test.ts` (45 tests), full `npm test` (151 files, 877 tests), and `npx tsc --noEmit` clean.
- [x] Phase 6: verification (tests, build, viewport pass) and docs/changelog. Verified: `npx tsc --noEmit`, full `npm test` (151 files, 877 tests), `npm run build`; manual 390x844/768x1024/1024x768/1280x800/1440x900 pass (no page-level overflow, editor header/footer fixed, only editor body scrolls, star popover closes on list scroll, Defaults save touched only the selected role keys and `image.trust_proxy`).
- [x] Phase 7 (follow-up): normal-chat new-chat preselection (`connections.chat_connection`): Defaults picker, five-role quick set, and `chooseChatConnection` in the new-chat form; no server fallback. Verified: targeted state/settings tests, full `npm test` (151 files, 880 tests), `npx tsc --noEmit`, `npm run build`; browser check confirmed the new-chat picker preselects the stored id and `POST /chats` without `connection_id` stays unset.

### Locked decisions

- Defaults pane is separate from Global Queue; four panes are Connections, Defaults, Global Queue, Images.
- Defaults includes all five connection defaults: normal chat, party text, universe reaction, image, and image text.
- Normal chat is a WebUI new-chat preselection only; `chat.CreateSession` and reply resolution never read `connections.chat_connection`.
- Connections rows show badges and a per-role popover quick set.
- `trust_proxy` moves to Defaults under Media network; per-chat override stays in Chat Settings -> Images.
- Cache collapse is session-only; no profile or localStorage key.
- The editor body is a normal scroll region; only lists are virtualized.
