// Package httpapi exposes the server's REST surface (spec §Server Backend:
// "Communication Layer for FrontEnd [HTTP with Router and Rest/SSE
// support]"). SSE and the replay ring buffer land with the reply
// pipeline; this package owns the route table either way.
package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/backup"
	"chronicles-decree/server/src/bundle"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/lorebookmgr"
	"chronicles-decree/server/src/modelinfo"
	"chronicles-decree/server/src/promptbook"
	"chronicles-decree/server/src/quickreplies"
	"chronicles-decree/server/src/secrets"
	"chronicles-decree/server/src/seed"
	"chronicles-decree/server/src/space"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/uistate"
	"chronicles-decree/server/src/universe"
	"chronicles-decree/server/src/user"
)

// Deps is the manager set the HTTP layer delegates to.
type Deps struct {
	Store        *storage.Manager
	Universes    *universe.Manager
	Chats        *chat.Manager
	APIs         *api.Manager
	Secrets      *secrets.Manager
	Users        *user.Manager
	Promptbook   *promptbook.Manager
	Characters   *character.Manager
	Lorebooks    *lorebookmgr.Manager
	QuickReplies *quickreplies.Manager
	// UIState owns per-UI state documents (ui_state).
	UIState *uistate.Manager
	// Client is the outbound provider transport (model listing,
	// connection tests); nil = a fresh default client.
	Client *api.Client
	// ModelInfo enriches provider model lists with cached LiteLLM metadata.
	ModelInfo *modelinfo.Service
	// Defaults are the consolidated app/user defaults from
	// defaults/ (defines + configs) (exposed to the UI for prefill).
	Defaults defaults.Defaults
	// SharedDir is the cross-user bundle/note drop area.
	SharedDir string
	// ProfileSharedDir is the per-profile drop area (same rules, isolated).
	ProfileSharedDir string
	// ResetProfile clears profile-owned content (wired from the space). A nil
	// hook fails the route; tests that do not exercise it leave it unset.
	ResetProfile func(context.Context, bool) (any, error)
	// Seeds is the profile seed catalog service (provenance + scoped
	// reimport). A nil service fails only the seed routes.
	Seeds *seed.Service
	// StaticRoot is the build-only UI root (virtual/global, not per-space);
	// /uis reads it to list served folders. Empty = no UIs.
	StaticRoot string
}

// Validate reports missing required managers so startup fails fast.
func (d Deps) Validate() error {
	missing := []string{}
	for _, dep := range []struct {
		name string
		ok   bool
	}{
		{"Store", d.Store != nil},
		{"Universes", d.Universes != nil},
		{"Chats", d.Chats != nil},
		{"APIs", d.APIs != nil},
		{"Secrets", d.Secrets != nil},
		{"Users", d.Users != nil},
		{"Promptbook", d.Promptbook != nil},
		{"Characters", d.Characters != nil},
		{"Lorebooks", d.Lorebooks != nil},
		{"QuickReplies", d.QuickReplies != nil},
	} {
		if !dep.ok {
			missing = append(missing, dep.name)
		}
	}
	if len(missing) > 0 {
		return fmt.Errorf("httpapi: missing dependencies: %s", strings.Join(missing, ", "))
	}
	return nil
}

// Mount registers the app routes plus healthz. Tests and single-space callers
// use this directly; production uses MountGlobal, which also owns the global
// GET /defaults route.
func Mount(mux *http.ServeMux, d Deps) {
	if d.Client == nil {
		d.Client = api.NewClient()
	}
	h := &handlers{deps: d}
	mux.HandleFunc("GET /healthz", h.healthz)
	MountApp(mux, d)
}

// MountApp registers only the authenticated per-space routes.
func MountApp(mux *http.ServeMux, d Deps) {
	if d.Client == nil {
		d.Client = api.NewClient()
	}
	h := &handlers{deps: d}

	// Served UI discovery (post-auth switcher surface).
	mux.HandleFunc("GET /uis", h.listUIs)

	// User profile.
	mux.HandleFunc("GET /user", h.getUser)
	mux.HandleFunc("PUT /user", h.putUser)
	mux.HandleFunc("PATCH /user", h.patchUser)
	mux.HandleFunc("GET /profile/defaults/catalog", h.getDefaultsCatalog)
	mux.HandleFunc("POST /profile/defaults/import", h.importDefaults)
	mux.HandleFunc("POST /profile/reset", h.resetProfile)
	mux.HandleFunc("GET /profile/seeds", h.getProfileSeeds)
	mux.HandleFunc("GET /profile/effective", h.getEffectiveConfig)
	mux.HandleFunc("POST /profile/seeds/reimport", h.reimportProfileSeeds)
	mux.HandleFunc("POST /profile/seeds/skip", h.skipProfileSeeds)

	// Editor token counts (read-only; optional connection tokenizer).
	mux.HandleFunc("POST /tokens", h.countTokens)
	mux.HandleFunc("POST /guided/card", h.generateGuidedCard)
	mux.HandleFunc("POST /guided/preview", h.previewGuidedDraft)
	mux.HandleFunc("GET /guided", h.getGuided)
	mux.HandleFunc("PUT /guided/{kind}", h.putGuided)
	mux.HandleFunc("DELETE /guided/{kind}", h.deleteGuided)

	// Promptbook: private instruction supplements (name-keyed).
	mux.HandleFunc("GET /promptbook", h.listPromptbook)
	mux.HandleFunc("GET /promptbook/{name}", h.getPromptbook)
	mux.HandleFunc("PUT /promptbook/{name}", h.putPromptbook)
	mux.HandleFunc("DELETE /promptbook/{name}", h.deletePromptbook)
	mux.HandleFunc("POST /promptbook/{name}/reset", h.resetPromptbook)

	// Quick replies: profile-scoped composer snippets with optional slash
	// shortcuts.
	mux.HandleFunc("GET /quickreplies", h.listQuickReplies)
	mux.HandleFunc("POST /quickreplies/reorder", h.reorderQuickReplies)
	mux.HandleFunc("GET /quickreplies/{name}", h.getQuickReply)
	mux.HandleFunc("PUT /quickreplies/{name}", h.putQuickReply)
	mux.HandleFunc("DELETE /quickreplies/{name}", h.deleteQuickReply)

	// Per-UI UX state (one row per address; no bulk write).
	mux.HandleFunc("POST /ui-state/read", h.readUIState)
	mux.HandleFunc("GET /ui-state/{ui}", h.indexUIState)
	mux.HandleFunc("GET /ui-state/{ui}/{ns}/{key}", h.getUIStateRow)
	mux.HandleFunc("PUT /ui-state/{ui}/{ns}/{key}", h.putUIStateRow)
	mux.HandleFunc("DELETE /ui-state/{ui}/{ns}/{key}", h.deleteUIStateRow)
	mux.HandleFunc("DELETE /ui-state/{ui}/{ns}", h.deleteUIStateNamespace)
	mux.HandleFunc("DELETE /ui-state/{ui}", h.deleteUIStateUI)

	// Characters: per-user sheets + universe card activation.
	mux.HandleFunc("GET /characters", h.listCharacters)
	mux.HandleFunc("POST /characters", h.createCharacter)
	mux.HandleFunc("POST /characters/import", h.importCharacter)
	mux.HandleFunc("POST /characters/reload", h.reloadCharacters)
	mux.HandleFunc("GET /characters/{id}", h.getCharacter)
	mux.HandleFunc("PATCH /characters/{id}", h.patchCharacter)
	mux.HandleFunc("DELETE /characters/{id}", h.deleteCharacter)
	mux.HandleFunc("GET /characters/{id}/images/{file}", h.getCharacterImage)
	mux.HandleFunc("POST /characters/{id}/images", h.uploadCharacterImage)
	mux.HandleFunc("POST /characters/{id}/images/generate", h.generateCharacterImage)
	mux.HandleFunc("PATCH /characters/{id}/images/{file}", h.patchCharacterImage)
	mux.HandleFunc("DELETE /characters/{id}/images/{file}", h.deleteCharacterImage)
	mux.HandleFunc("PUT /characters/{id}/images/primary", h.primaryCharacterImage)

	// Secrets (name-keyed; values never leave the server).
	mux.HandleFunc("GET /secrets", h.listSecrets)
	mux.HandleFunc("PUT /secrets/{name}", h.putSecret)
	mux.HandleFunc("DELETE /secrets/{name}", h.deleteSecret)

	// Apis + connections.
	mux.HandleFunc("GET /providers", h.listProviders)
	mux.HandleFunc("GET /client-info", h.clientInfo)
	mux.HandleFunc("GET /apis", h.listAPIs)
	mux.HandleFunc("POST /apis", h.createAPI)
	mux.HandleFunc("GET /apis/{id}", h.getAPI)
	mux.HandleFunc("PATCH /apis/{id}", h.patchAPI)
	mux.HandleFunc("DELETE /apis/{id}", h.deleteAPI)
	mux.HandleFunc("GET /apis/{id}/connections", h.listAPIConnections)
	mux.HandleFunc("GET /apis/{id}/models", h.listAPIModels)
	mux.HandleFunc("GET /apis/{id}/providers", h.listAPIUpstreamProviders)
	mux.HandleFunc("GET /connections", h.listConnections)
	mux.HandleFunc("GET /connections/cache-groups", h.listConnectionCacheGroups)
	mux.HandleFunc("POST /connections/scroll-shares", h.connectionScrollShares)
	mux.HandleFunc("POST /connections", h.createConnection)
	mux.HandleFunc("GET /connections/{id}", h.getConnection)
	mux.HandleFunc("PATCH /connections/{id}", h.patchConnection)
	mux.HandleFunc("DELETE /connections/{id}", h.deleteConnection)
	mux.HandleFunc("GET /connections/{id}/models", h.listConnectionModels)
	mux.HandleFunc("POST /connections/{id}/test", h.testConnection)
	mux.HandleFunc("GET /connections/{id}/health", h.connectionHealth)

	// Chats: sessions, context, turns, party, usernotes lorebook.
	mux.HandleFunc("GET /capabilities", h.getCapabilities)
	mux.HandleFunc("GET /search", h.searchHistory)
	mux.HandleFunc("GET /chats", h.listChats)
	mux.HandleFunc("POST /chats", h.createChat)
	mux.HandleFunc("GET /chats/{id}", h.getChat)
	mux.HandleFunc("DELETE /chats/{id}", h.deleteChat)
	mux.HandleFunc("PATCH /chats/{id}", h.patchChat)
	mux.HandleFunc("GET /chats/{id}/sync", h.getChatSync)
	mux.HandleFunc("GET /chats/{id}/sync/check", h.checkChatSync)
	mux.HandleFunc("GET /chats/{id}/sync/events", h.chatSyncEvents)
	mux.HandleFunc("POST /chats/{id}/sync/slots/{slot}/select", h.selectSyncSlot)
	mux.HandleFunc("DELETE /chats/{id}/sync/slots/{slot}/candidates/{candidateID}", h.deleteSyncCandidate)
	mux.HandleFunc("GET /chats/{id}/context", h.getContext)
	mux.HandleFunc("POST /chats/{id}/db", h.runDBCommand)
	mux.HandleFunc("POST /chats/{id}/branch", h.branchChat)
	mux.HandleFunc("POST /chats/{id}/payload", h.previewPayload)
	mux.HandleFunc("POST /chats/{id}/keepalive", h.keepAlive)
	mux.HandleFunc("POST /chats/{id}/close", h.closeChat)
	mux.HandleFunc("DELETE /chats/{id}/payloads", h.clearPayloads)
	mux.HandleFunc("POST /chats/{id}/reply", h.reply)
	mux.HandleFunc("POST /chats/{id}/regenerate", h.regenerate)
	mux.HandleFunc("POST /chats/{id}/continue", h.continueTurn)
	mux.HandleFunc("POST /chats/{id}/party/generate", h.startParty)
	mux.HandleFunc("GET /chats/{id}/images", h.listImages)
	mux.HandleFunc("POST /chats/{id}/images", h.startImage)
	mux.HandleFunc("GET /chats/{id}/images/{imageID}", h.getImageAsset)
	mux.HandleFunc("POST /chats/{id}/images/{imageID}/regenerate", h.regenerateImage)
	mux.HandleFunc("DELETE /chats/{id}/images/{imageID}", h.deleteImage)
	mux.HandleFunc("GET /generation/limits", h.generationLimits)
	mux.HandleFunc("GET /chats/{id}/jobs", h.listJobs)
	mux.HandleFunc("GET /chats/{id}/jobs/{jobID}", h.getJob)
	mux.HandleFunc("GET /jobs/{jobID}", h.getJobByID)
	mux.HandleFunc("GET /chats/{id}/jobs/{jobID}/events", h.jobEvents)
	mux.HandleFunc("POST /chats/{id}/jobs/{jobID}/cancel", h.cancelJob)
	mux.HandleFunc("POST /chats/{id}/jobs/clear", h.clearJobs)
	mux.HandleFunc("POST /chats/{id}/jobs/cancel-active", h.cancelActiveJobs)
	mux.HandleFunc("GET /chats/{id}/turns", h.listTurns)
	mux.HandleFunc("GET /chats/{id}/turns/{turnID}", h.getTurn)
	mux.HandleFunc("POST /chats/{id}/turns", h.appendTurn)
	mux.HandleFunc("POST /chats/{id}/turns/delete", h.deleteTurns)
	mux.HandleFunc("PATCH /chats/{id}/turns/{turnID}", h.editTurn)
	mux.HandleFunc("POST /chats/{id}/turns/{turnID}/editing", h.setTurnEditing)
	mux.HandleFunc("DELETE /chats/{id}/turns/{turnID}", h.deleteTurn)
	mux.HandleFunc("PUT /chats/{id}/turns/{turnID}/compressed", h.putCompressed)
	mux.HandleFunc("POST /chats/{id}/turns/{turnID}/move", h.moveTurn)
	mux.HandleFunc("GET /chats/{id}/party", h.listParty)
	mux.HandleFunc("POST /chats/{id}/party", h.addPartyMember)
	mux.HandleFunc("PUT /chats/{id}/party/{memberID}", h.putPartyMember)
	mux.HandleFunc("DELETE /chats/{id}/party/{memberID}", h.deletePartyMember)
	mux.HandleFunc("GET /chats/{id}/favorites", h.listFavorites)
	mux.HandleFunc("POST /chats/{id}/favorites", h.addFavorite)
	mux.HandleFunc("DELETE /chats/{id}/favorites/{favoriteID}", h.deleteFavorite)
	mux.HandleFunc("POST /chats/{id}/favorites/reorder", h.reorderFavorites)

	// Lorebook library: listing, whole-book, and single-entry routes.
	mux.HandleFunc("GET /lorebooks", h.listLorebooks)
	mux.HandleFunc("GET /lorebook", h.getLorebook)
	mux.HandleFunc("POST /lorebook", h.createLorebook)
	mux.HandleFunc("PUT /lorebook", h.putLorebook)
	mux.HandleFunc("DELETE /lorebook", h.deleteLorebook)
	mux.HandleFunc("GET /lorebook/entry", h.getLorebookEntry)
	mux.HandleFunc("POST /lorebook/entry", h.createLorebookEntry)
	mux.HandleFunc("PUT /lorebook/entry", h.putLorebookEntry)
	mux.HandleFunc("DELETE /lorebook/entry", h.deleteLorebookEntry)
	mux.HandleFunc("POST /lorebook/entry/compress/preview", h.previewLorebookCompression)

	// Import/export bundles for sharing between profiles (JSON, primary).
	mux.HandleFunc("GET /export", h.exportBundle)
	mux.HandleFunc("POST /import", h.importBundle)
	// Optional tar.zst archives (external sharing with assets).
	mux.HandleFunc("GET /export/bundle", h.exportBundleArchive)
	mux.HandleFunc("POST /import/bundle", h.importBundleArchive)

	// Shared bundle/note folders: public (all profiles) and profile-private.
	mux.HandleFunc("GET /shared", h.listShared)
	mux.HandleFunc("POST /shared", h.putShared)
	mux.HandleFunc("GET /shared/{name}", h.getShared)
	mux.HandleFunc("DELETE /shared/{name}", h.deleteShared)
	mux.HandleFunc("GET /shared/private", h.listProfileShared)
	mux.HandleFunc("POST /shared/private", h.putProfileShared)
	mux.HandleFunc("GET /shared/private/{name}", h.getProfileShared)
	mux.HandleFunc("DELETE /shared/private/{name}", h.deleteProfileShared)

	// Universes (private root + read-only templates).
	mux.HandleFunc("GET /universes", h.listUniverses)
	mux.HandleFunc("GET /universes/{name}", h.getUniverse)
	mux.HandleFunc("PUT /universes/{name}", h.putUniverse)
	mux.HandleFunc("DELETE /universes/{name}", h.deleteUniverse)
	mux.HandleFunc("POST /universes/{name}/copy", h.copyUniverse)
	mux.HandleFunc("POST /universes/{name}/rename", h.renameUniverse)
	mux.HandleFunc("POST /universes/{name}/characters", h.createUniverseCharacter)
	mux.HandleFunc("PUT /universes/{name}/characters/{key}", h.putUniverseCharacter)
	mux.HandleFunc("POST /universes/{name}/characters/{key}/copy", h.copyUniverseCharacter)
	mux.HandleFunc("DELETE /universes/{name}/characters/{key}", h.deleteUniverseCharacter)
	mux.HandleFunc("GET /universes/{name}/images/{file}", h.getUniverseImage)
	mux.HandleFunc("POST /universes/{name}/images", h.uploadUniverseImage)
	mux.HandleFunc("POST /universes/{name}/images/generate", h.generateUniverseImage)
	mux.HandleFunc("PATCH /universes/{name}/images/{file}", h.patchUniverseImage)
	mux.HandleFunc("DELETE /universes/{name}/images/{file}", h.deleteUniverseImage)
	mux.HandleFunc("PUT /universes/{name}/images/primary", h.primaryUniverseImage)
	mux.HandleFunc("POST /universes/reload", h.reloadUniverses)
}

// DepsFromSpace maps a user space into the per-space handler deps.
func DepsFromSpace(sp *space.Space) Deps {
	deps := Deps{
		Store: sp.Store, Universes: sp.Universes, Chats: sp.Chats,
		APIs: sp.APIs, Secrets: sp.Secrets, Users: sp.Profile,
		Promptbook: sp.Promptbooks, Characters: sp.Characters,
		Lorebooks: sp.Lorebooks, QuickReplies: sp.QuickReplies, Client: sp.Client, Defaults: sp.Defaults,
		UIState:   sp.UIState,
		SharedDir: sp.SharedDir, ProfileSharedDir: sp.ProfileSharedDir, Seeds: sp.Seeds,
	}
	if sp.Reset != nil {
		deps.ResetProfile = func(ctx context.Context, clearConnections bool) (any, error) {
			return sp.Reset(ctx, clearConnections)
		}
	}
	return deps
}

type handlers struct {
	deps Deps
}

// MountStatic serves the built webui from root using the same build-only host
// production mounts: "/" redirects to /default/, only allowlisted UI ids are
// served, extension-less navigation falls back to that theme's index.html, and
// directory listings are never rendered. API route patterns are more specific,
// so they win over this catch-all; a missing root 404s the generic page for
// unknown paths.
func MountStatic(mux *http.ServeMux, root string) {
	mux.Handle("/", newStaticHandler(root, "default"))
}

func (h *handlers) healthz(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// maxBodyBytes caps write-route JSON bodies (defense against memory
// exhaustion). Large lorebooks/cards are expected, so this is generous.
const maxBodyBytes = 64 << 20

// decodeBody decodes a strict JSON body: unknown fields and malformed
// JSON both produce 400; oversized bodies produce 413.
func decodeBody(w http.ResponseWriter, r *http.Request, v any) bool {
	return decodeJSONBody(w, r, v, true)
}

// decodeOptionalBody treats an absent/empty body as the zero value. Routes
// whose request payload is optional (universe copy, for example) use it so an
// empty POST is not a 400.
func decodeOptionalBody(w http.ResponseWriter, r *http.Request, v any) bool {
	return decodeJSONBody(w, r, v, false)
}

func decodeJSONBody(w http.ResponseWriter, r *http.Request, v any, required bool) bool {
	return decodeJSONBodyLimit(w, r, v, required, 0, "")
}

// decodeJSONBodyLimit is the one strict JSON body decoder; limit <= 0 uses
// maxBodyBytes, and tooLargeCode is the error code reported for an oversized
// body ("" keeps the status-derived fallback).
func decodeJSONBodyLimit(w http.ResponseWriter, r *http.Request, v any, required bool, limit int64, tooLargeCode string) bool {
	if ct := strings.TrimSpace(r.Header.Get("Content-Type")); ct != "" {
		media, _, err := mime.ParseMediaType(ct)
		if err != nil || media != "application/json" {
			writeJSON(w, http.StatusUnsupportedMediaType, errorBody{Error: "content type must be application/json"})
			return false
		}
	}
	if limit <= 0 {
		limit = maxBodyBytes
	}
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeJSON(w, http.StatusRequestEntityTooLarge, errorBody{Error: "request body too large", Code: tooLargeCode})
			return false
		}
		if !required && errors.Is(err, io.EOF) {
			return true
		}
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid JSON: " + err.Error()})
		return false
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid JSON: trailing data"})
		return false
	}
	return true
}

// pathID parses one numeric path segment, replying 400 on garbage.
func pathID(w http.ResponseWriter, r *http.Request, name string) (int64, bool) {
	return pathInt(w, r, name, 1)
}

// pathInt parses one numeric path segment with a minimum value, replying 400.
func pathInt(w http.ResponseWriter, r *http.Request, name string, min int64) (int64, bool) {
	raw := r.PathValue(name)
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id < min || strings.ContainsRune(raw, '-') {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid " + name})
		return 0, false
	}
	return id, true
}

// queryInt parses one numeric query parameter with a minimum, replying 400.
func queryInt(w http.ResponseWriter, raw, name string, min int64) (int64, bool) {
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id < min || strings.ContainsRune(raw, '-') {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid " + name})
		return 0, false
	}
	return id, true
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	// Hand-written error bodies get the status-derived code; writeError
	// supplies explicit codes where the status alone is ambiguous.
	if body, ok := v.(errorBody); ok && body.Code == "" {
		body.Code = codeForStatus(code)
		v = body
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		log.Printf("httpapi: write json: %v", err)
	}
}

// codeForStatus is the fallback classification for direct error bodies.
func codeForStatus(status int) string {
	switch status {
	case http.StatusBadRequest:
		return apperr.CodeValidation
	case http.StatusUnauthorized:
		return apperr.CodeUnauthorized
	case http.StatusForbidden:
		return apperr.CodeForbidden
	case http.StatusNotFound:
		return apperr.CodeNotFound
	case http.StatusConflict:
		return apperr.CodeConflict
	case http.StatusTooManyRequests:
		return apperr.CodeRateLimited
	case http.StatusRequestTimeout, http.StatusGatewayTimeout:
		return apperr.CodeTimeout
	default:
		return apperr.CodeInternal
	}
}

// limitReporter is implemented by rejection errors that carry the
// limit that fired and how long to wait before retrying.
type limitReporter interface {
	LimitInfo() (limit string, retryAfter time.Duration)
}

// writeError maps domain errors to status codes and stable machine codes.
func writeError(w http.ResponseWriter, err error) {
	var lim limitReporter
	var conflict *apperr.ConflictError
	switch {
	case errors.Is(err, context.Canceled):
		writeJSON(w, http.StatusRequestTimeout, errorBody{Error: "request cancelled", Code: apperr.CodeTimeout})
	case errors.Is(err, context.DeadlineExceeded):
		writeJSON(w, http.StatusGatewayTimeout, errorBody{Error: "request timed out", Code: apperr.CodeTimeout})
	case errors.As(err, &conflict), errors.Is(err, storage.ErrConflict):
		// One 409 shape for every conditional editor write: the entity copy in
		// `error`, the stable `conflict` code, and the current row (with its
		// token) in `current`. The client adopts `current` on Reload. A bare
		// storage sentinel (the domain could not re-read the row) still gets
		// the shape, with a null `current`.
		body := map[string]any{
			"error": "resource updated elsewhere", "code": apperr.CodeConflict, "current": nil,
		}
		if conflict != nil {
			body["error"], body["current"] = conflict.Error(), conflict.Current
		}
		writeJSON(w, http.StatusConflict, body)
	case errors.Is(err, apperr.ErrQueueFull):
		limit, retryAfter := "", time.Duration(0)
		if errors.As(err, &lim) {
			limit, retryAfter = lim.LimitInfo()
		}
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"error": err.Error(), "code": apperr.CodeQueueFull, "limit": limit,
			"retry_after": int(retryAfter.Seconds()),
		})
	case errors.Is(err, uistate.ErrMissing):
		writeJSON(w, http.StatusNotFound, errorBody{Error: "ui state row not found", Code: "ui_state_missing"})
	case errors.Is(err, uistate.ErrConflict):
		body := map[string]any{"error": err.Error(), "code": "ui_state_conflict", "current": nil}
		var conflict *uistate.ConflictError
		if errors.As(err, &conflict) {
			body["current"] = conflict.Current
		}
		writeJSON(w, http.StatusConflict, body)
	case errors.Is(err, uistate.ErrLimit):
		body := map[string]any{"error": err.Error(), "code": "ui_state_limit", "limit": "", "cap": int64(0), "current": int64(0)}
		var limit *uistate.LimitError
		if errors.As(err, &limit) {
			body["limit"], body["cap"], body["current"] = limit.Limit, limit.Cap, limit.Current
		}
		writeJSON(w, http.StatusConflict, body)
	case errors.Is(err, uistate.ErrTooLarge):
		body := map[string]any{"error": err.Error(), "code": "ui_state_too_large", "bytes": int64(0), "cap": int64(0)}
		var tooLarge *uistate.TooLargeError
		if errors.As(err, &tooLarge) {
			body["bytes"], body["cap"] = tooLarge.Bytes, tooLarge.Cap
		}
		writeJSON(w, http.StatusRequestEntityTooLarge, body)
	case errors.Is(err, uistate.ErrValidation):
		writeJSON(w, http.StatusBadRequest, errorBody{Error: err.Error(), Code: apperr.CodeValidation})
	case errors.Is(err, storage.ErrChatNotFound), errors.Is(err, storage.ErrNotFound),
		errors.Is(err, universe.ErrNotFound), errors.Is(err, backup.ErrNotFound):
		writeJSON(w, http.StatusNotFound, errorBody{Error: "not found", Code: apperr.CodeNotFound})
	case errors.Is(err, backup.ErrInvalidName):
		writeJSON(w, http.StatusBadRequest, errorBody{Error: err.Error(), Code: apperr.CodeValidation})
	case errors.Is(err, storage.ErrInUse):
		writeJSON(w, http.StatusConflict, errorBody{Error: err.Error(), Code: apperr.CodeInUse})
	case errors.Is(err, universe.ErrExists):
		writeJSON(w, http.StatusConflict, errorBody{Error: err.Error(), Code: apperr.CodeConflict})
	case errors.Is(err, bundle.ErrInvalidArchive):
		writeJSON(w, http.StatusBadRequest, errorBody{Error: err.Error(), Code: apperr.CodeValidation})
	case errors.Is(err, apperr.ErrBusy):
		writeJSON(w, http.StatusConflict, errorBody{Error: err.Error(), Code: apperr.CodeBusy})
	case errors.Is(err, apperr.ErrConflict):
		writeJSON(w, http.StatusConflict, errorBody{Error: err.Error(), Code: apperr.CodeConflict})
	case errors.Is(err, apperr.ErrJobNotFound):
		writeJSON(w, http.StatusNotFound, errorBody{Error: err.Error(), Code: apperr.CodeJobNotFound})
	case errors.Is(err, apperr.ErrUpstream):
		// The provider failed us; the caller did nothing wrong. The message
		// carries the provider's own explanation.
		writeJSON(w, http.StatusBadGateway, errorBody{Error: err.Error(), Code: apperr.CodeUpstream})
	case errors.Is(err, apperr.ErrNotConfigured):
		// A missing precondition the user fixes in settings; the UI routes
		// this code to the connection guide.
		writeJSON(w, http.StatusBadRequest, errorBody{Error: err.Error(), Code: apperr.CodeNotConfigured})
	case errors.Is(err, apperr.ErrGenerateRequired):
		// Continue is not valid on a user-row tail; the client runs generate.
		writeJSON(w, http.StatusBadRequest, errorBody{Error: err.Error(), Code: apperr.CodeGenerateRequired})
	case errors.Is(err, apperr.ErrValidation):
		writeJSON(w, http.StatusBadRequest, errorBody{Error: err.Error(), Code: apperr.CodeValidation})
	default:
		log.Printf("httpapi: %v", err)
		writeJSON(w, http.StatusInternalServerError, errorBody{Error: "internal error", Code: apperr.CodeInternal})
	}
}

type errorBody struct {
	Error string `json:"error"`
	Code  string `json:"code"`
}
