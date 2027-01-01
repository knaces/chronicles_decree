package space

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/compress"
	"chronicles-decree/server/internal/compressor"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
)

const (
	// compressionLeaseOwner is the server engine's lease owner id.
	compressionLeaseOwner     = "server"
	compressionLeaseMaxTTL    = 5 * time.Minute
	compressionLeaseMinTTL    = time.Second
	compressionCleanupTimeout = 5 * time.Second
	// browserReadinessTTL is how long a browser claim poll marks its
	// session ready; the scan tick defers to a ready browser session.
	browserReadinessTTL = 2 * time.Minute
	// browserClaimCap bounds claims leased to a browser per claim poll.
	browserClaimCap = 8
	// browserSessionCap bounds readiness bookkeeping per open space.
	browserSessionCap = 256
	// CompressionSessionIDMaxBytes bounds the lease-owner suffix accepted by
	// both the HTTP route and direct Space callers.
	CompressionSessionIDMaxBytes = 128
)

// compressionWorker is the per-space compression coordinator. It owns the
// periodic runner, the coalesced wake subscriber over profile/chat commit
// notifications, and the scan/write adapter over chat manager wrappers.
type compressionWorker struct {
	sp      *Space
	runner  *compressor.Runner
	logf    func(string, ...any)
	resolve func(ctx context.Context) (compressor.Config, error)
	callLLM func(ctx context.Context, req generation.AuxChatRequest) (generation.AuxChatResult, error)

	wakeStop func()
	wakeDone <-chan struct{}

	closeOnce sync.Once
	closeErr  error
}

// startCompressionWorker builds and starts the per-space compression worker
// when runtime dependencies are available. A nil AppValues disables the
// worker; missing profile/chat dependencies also leave it disabled.
func startCompressionWorker(sp *Space, opts Options) *compressionWorker {
	if sp == nil || sp.Chat == nil || sp.Chats == nil || sp.Profile == nil || opts.AppValues == nil {
		return nil
	}
	w := &compressionWorker{sp: sp}
	w.callLLM = func(ctx context.Context, req generation.AuxChatRequest) (generation.AuxChatResult, error) {
		if sp.Generation == nil {
			return generation.AuxChatResult{}, apperr.NotConfigured("generation manager is not configured")
		}
		return sp.Generation.RunAuxiliaryChat(ctx, req)
	}
	resolve := func(ctx context.Context) (compressor.Config, error) {
		appValues, err := opts.AppValues(ctx)
		if err != nil {
			return compressor.Config{}, err
		}
		snap, err := sp.Profile.Get(ctx)
		if err != nil {
			return compressor.Config{}, err
		}
		return compressor.ConfigFromEffective(appValues, snap.Values)
	}
	w.resolve = resolve
	sp.compressionResolve = resolve
	w.runner = compressor.NewRunner(resolve, opts.SidecarAvailable, w.ScanCompression, sp.clock, w.log)
	w.wakeStop, w.wakeDone = startCompressionWake(sp.Notify, w.runner)
	w.runner.Start()
	return w
}

// EnqueueCompression wakes the per-space compression runner for a coalesced
// scan. The wake is global and coalesced; chatID is accepted for the wake
// contract and future selection. Nil-safe and never calls a provider.
func (s *Space) EnqueueCompression(chatID string) {
	if s == nil || s.compression == nil || s.compression.runner == nil {
		return
	}
	s.compression.runner.Enqueue(chatID)
}

// ClearCompressionTurn clears one turn's compressed state and lease through
// the chat manager owner wrapper. It works without a started compression
// worker. Missing chats/data return typed NotFound; nil space returns
// NotConfigured.
func (s *Space) ClearCompressionTurn(ctx context.Context, chatID, turnID string) (bool, error) {
	if s == nil || s.Chat == nil {
		return false, apperr.NotConfigured("compression is not configured")
	}
	return s.Chat.ClearCompressed(ctx, chatID, turnID)
}

// ClearChatCompression clears stored compression state and leases for every
// turn in a chat through the chat manager owner wrappers, returning the number
// of turns whose state changed. It lists stored turns (never raw SQL), checks
// ctx per turn, and never calls a provider. Missing chats/data return typed
// NotFound; nil space returns NotConfigured.
func (s *Space) ClearChatCompression(ctx context.Context, chatID string) (int, error) {
	if s == nil || s.Chat == nil {
		return 0, apperr.NotConfigured("compression is not configured")
	}
	turns, err := s.Chat.StoredCompressionTurns(ctx, chatID)
	if err != nil {
		return 0, err
	}
	changedCount := 0
	for _, turnID := range turns {
		if err := ctx.Err(); err != nil {
			return changedCount, err
		}
		changed, err := s.Chat.ClearCompressed(ctx, chatID, turnID)
		if err != nil {
			return changedCount, err
		}
		if changed {
			changedCount++
		}
	}
	return changedCount, nil
}

// now returns the worker clock (space clock, else wall time).
func (w *compressionWorker) now() time.Time {
	if w != nil && w.sp != nil && w.sp.clock != nil {
		return w.sp.clock()
	}
	return time.Now()
}

// markSpaceBrowserClaim records a claim on the space fallback map (used when
// markSpaceBrowserClaim records one browser session's claim poll time.
func (s *Space) markSpaceBrowserClaim(sessionID string, now time.Time) {
	if s == nil || !validBrowserSessionID(sessionID) {
		return
	}
	s.browserMu.Lock()
	defer s.browserMu.Unlock()
	if s.browserSessions == nil {
		s.browserSessions = make(map[string]time.Time)
	}
	markBrowserSession(s.browserSessions, sessionID, now)
}

func validBrowserSessionID(sessionID string) bool {
	return sessionID != "" && len(sessionID) <= CompressionSessionIDMaxBytes && strings.TrimSpace(sessionID) == sessionID
}

// markBrowserSession prunes expired entries and evicts the oldest readiness
// record when the bounded map is full. The caller holds the owning mutex.
func markBrowserSession(sessions map[string]time.Time, sessionID string, now time.Time) {
	for id, at := range sessions {
		if now.Sub(at) >= browserReadinessTTL {
			delete(sessions, id)
		}
	}
	if _, exists := sessions[sessionID]; !exists && len(sessions) >= browserSessionCap {
		var oldestID string
		var oldest time.Time
		for id, at := range sessions {
			if oldestID == "" || at.Before(oldest) {
				oldestID, oldest = id, at
			}
		}
		delete(sessions, oldestID)
	}
	sessions[sessionID] = now
}

func (s *Space) spaceBrowserReady(now time.Time) bool {
	if s == nil {
		return false
	}
	s.browserMu.Lock()
	defer s.browserMu.Unlock()
	for id, at := range s.browserSessions {
		if now.Sub(at) >= browserReadinessTTL {
			delete(s.browserSessions, id)
		}
	}
	return len(s.browserSessions) > 0
}

// browserReadyNow reports readiness for this open space, pruning stale entries.
func (s *Space) browserReadyNow(now time.Time) bool {
	return s.spaceBrowserReady(now)
}

// markBrowserClaim records a claim poll on the owning readiness map.
func (s *Space) markBrowserClaim(sessionID string, now time.Time) {
	if s == nil {
		return
	}
	s.markSpaceBrowserClaim(sessionID, now)
}

func (s *Space) spaceNow() time.Time {
	if s != nil && s.clock != nil {
		return s.clock()
	}
	return time.Now()
}

// CompressionBrowserSettings is the browser engine policy served by a claim.
type CompressionBrowserSettings struct {
	Rate            float64  `json:"rate"`
	Model           string   `json:"model"`
	Quantize        string   `json:"quantize"`
	ForceTokens     []string `json:"force_tokens"`
	DropConsecutive bool     `json:"drop_consecutive"`
}

// CompressionClaim is one leased candidate handed to a browser session.
type CompressionClaim struct {
	ChatID     string `json:"chat_id"`
	TurnID     string `json:"turn_id"`
	Text       string `json:"text"`
	LeaseToken string `json:"lease_token"`
	ExpiresAt  int64  `json:"expires_at"`
	// KeepWords are the chat's persona and party name words, kept on top of
	// the settings' force tokens.
	KeepWords []string `json:"keep_words"`
}

// CompressionClaimResult is the claim route result: Enabled false (with no
// claims) tells the browser to stop polling because its engine is off. While a
// higher-priority server engine is working, Enabled stays true with no claims,
// so the browser keeps polling and can take over when the sidecar goes down.
type CompressionClaimResult struct {
	Enabled  bool                       `json:"enabled"`
	Settings CompressionBrowserSettings `json:"settings"`
	Claims   []CompressionClaim         `json:"claims"`
}

// ClaimCompression leases eligible candidates to one browser session. It
// resolves the same effective config as the scan worker, requires browser
// to be the first usable engine, marks the session ready, then leases up to
// min(MaxPerScan, browserClaimCap) candidates oldest-first per chat with
// owner browser:<sessionID>. Live foreign leases conflict and are skipped;
// the write itself stays on the chat WriteCompressed CAS path.
func (s *Space) ClaimCompression(ctx context.Context, sessionID string) (CompressionClaimResult, error) {
	sessionID = strings.TrimSpace(sessionID)
	if !validBrowserSessionID(sessionID) {
		return CompressionClaimResult{Claims: []CompressionClaim{}}, apperr.Validation("invalid compression session", "session_id must be non-empty and at most 128 bytes")
	}
	if s == nil || s.Chat == nil || s.Chats == nil || s.Profile == nil || s.compressionResolve == nil {
		return CompressionClaimResult{Claims: []CompressionClaim{}}, apperr.NotConfigured("compression is not configured")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	cfg, err := s.compressionResolve(ctx)
	if err != nil {
		return CompressionClaimResult{Claims: []CompressionClaim{}}, err
	}
	if !cfg.EngineEnabled("browser") {
		return CompressionClaimResult{Enabled: false, Claims: []CompressionClaim{}}, nil
	}
	now := s.spaceNow()
	s.markBrowserClaim(sessionID, now)
	settings := CompressionBrowserSettings{
		Rate:            cfg.Browser.Rate,
		Model:           cfg.Browser.Model,
		Quantize:        cfg.Browser.Quantize,
		ForceTokens:     append([]string(nil), cfg.Browser.ForceTokens...),
		DropConsecutive: cfg.Browser.DropConsecutive,
	}
	if settings.ForceTokens == nil {
		settings.ForceTokens = []string{}
	}
	capN := cfg.MaxPerScan
	if capN <= 0 || capN > browserClaimCap {
		capN = browserClaimCap
	}
	result := CompressionClaimResult{Enabled: true, Settings: settings, Claims: []CompressionClaim{}}
	if !compressor.BrowserMayClaim(cfg, true) {
		// The server engine comes first: claim only while it cannot work, and
		// no other engine stands before the browser.
		if ready, _ := s.serverCompressionReady(ctx, cfg); ready || !compressor.BrowserMayClaim(cfg, false) {
			return result, nil
		}
	}
	owner := "browser:" + sessionID
	chats, err := s.Chat.List(ctx)
	if err != nil {
		if cerr := ctx.Err(); cerr != nil {
			return result, cerr
		}
		return result, err
	}
	for _, ch := range chats {
		if len(result.Claims) >= capN {
			break
		}
		if err := ctx.Err(); err != nil {
			return result, err
		}
		chatID := ch.ID
		path, perr := s.Chats.Path(chatID)
		if perr != nil {
			continue
		}
		info, serr := os.Stat(path)
		if serr != nil {
			continue
		}
		if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
			continue
		}
		cands, serr := s.Chat.ScanCompressed(ctx, chatID, compress.ScanPolicy{
			KeepTurns:  cfg.KeepTurns,
			MinChars:   cfg.MinChars,
			MaxPerScan: cfg.MaxPerScan,
		})
		if serr != nil {
			if cerr := ctx.Err(); cerr != nil {
				return result, cerr
			}
			continue
		}
		var names []string // read once, when the chat has something to claim
		for _, cand := range cands {
			if len(result.Claims) >= capN {
				break
			}
			if cand.CompressedText != "" || cand.Leased || strings.TrimSpace(cand.Text) == "" {
				continue
			}
			if err := ctx.Err(); err != nil {
				return result, err
			}
			lease, aerr := s.Chat.AcquireCompressionLease(ctx, chatID, cand.TurnID, owner, compressionLeaseMaxTTL.Milliseconds())
			if aerr != nil {
				if apperr.Is(aerr, apperr.CodeConflict) {
					continue
				}
				if cerr := ctx.Err(); cerr != nil {
					return result, cerr
				}
				continue
			}
			if names == nil {
				names = s.nameWords(ctx, chatID)
			}
			result.Claims = append(result.Claims, CompressionClaim{
				ChatID:     chatID,
				TurnID:     cand.TurnID,
				Text:       cand.Text,
				LeaseToken: lease.Token,
				ExpiresAt:  lease.ExpiresAt,
				KeepWords:  names,
			})
		}
	}
	return result, nil
}

// nameWords is what compression keeps of the chat's persona and party names, as
// they are now: stored compressed text is not redone when they change. A roster
// that cannot be read costs the safeguard, not the compression.
func (s *Space) nameWords(ctx context.Context, chatID string) []string {
	if s.Party == nil {
		return []string{}
	}
	names, err := s.Party.Names(ctx, chatID)
	if err != nil {
		if ctx.Err() == nil {
			log.Printf("compression: names of chat %s: %v", chatID, err)
		}
		return []string{}
	}
	return compressor.NameWords(names)
}

// serverCompressionReady reports whether this space's server engine can
// compress right now, with the reason when it cannot.
func (s *Space) serverCompressionReady(ctx context.Context, cfg compressor.Config) (bool, string) {
	if s.compression == nil {
		return false, ""
	}
	return s.compression.runner.ServerReady(ctx, cfg)
}

// CompressionPreview is one text compressed for review.
type CompressionPreview struct {
	Text  string
	Model string
}

// PreviewCompression compresses text with the first method of the profile's list
// that runs on the server and can work now, the sidecar or a chat model, and
// stores nothing: the caller shows the result and saves it only if the user
// wants it. Only chat history is compressed on its own.
func (s *Space) PreviewCompression(ctx context.Context, text string) (CompressionPreview, error) {
	if s == nil || s.compressionResolve == nil {
		return CompressionPreview{}, apperr.NotConfigured("compression is not configured")
	}
	cfg, err := s.compressionResolve(ctx)
	if err != nil {
		return CompressionPreview{}, err
	}
	problem := "no compression method that runs on the server is turned on"
	for _, engine := range cfg.Engines {
		switch {
		case !engine.Enabled:
		case engine.ID == "server" && cfg.Rate > 0:
			ready, reason := s.serverCompressionReady(ctx, cfg)
			if ready {
				return s.previewWithSidecar(ctx, cfg, text)
			}
			problem = "server compression cannot run: " + reason
		case engine.ID == "llm" && s.compression != nil:
			if cfg.LLM.ConnectionID != "" {
				return s.previewWithLLM(ctx, cfg, text)
			}
			problem = "the LLM compression method has no connection"
		}
	}
	return CompressionPreview{}, apperr.NotConfigured(problem)
}

// previewWithLLM always drops filler only: a reference text must keep its facts
// and wording, whatever the profile does with chat turns. A failure here is
// shown to the user and does not pause the background engine.
func (s *Space) previewWithLLM(ctx context.Context, cfg compressor.Config, text string) (CompressionPreview, error) {
	call, model := s.compression.llmCall(ctx, "", cfg.LLM.ConnectionID)
	cfg.LLM.Mode = "trim"
	out, err := compressor.NewLLMProvider(cfg.LLM, nil, call).Compress(ctx, text, 0)
	var typed *apperr.Error
	var upstream *api.UpstreamError
	switch {
	case err == nil && len(out) < len(text):
		return CompressionPreview{Text: out, Model: model}, nil
	case err == nil:
		return CompressionPreview{}, apperr.New(apperr.CodeUpstream, "the model found nothing to shorten in this text", nil)
	case ctx.Err() != nil:
		return CompressionPreview{}, ctx.Err()
	case errors.Is(err, compressor.ErrNoRoom):
		return CompressionPreview{}, apperr.Busy("the compression connection is busy; try again shortly")
	case errors.Is(err, compressor.ErrUnavailable):
		return CompressionPreview{}, apperr.NotConfigured("the LLM compression method's connection cannot be used")
	case errors.As(err, &typed):
		return CompressionPreview{}, err
	case errors.As(err, &upstream):
		// The call failed, so there is no text to judge: say what to check.
		return CompressionPreview{}, apperr.New(apperr.CodeUpstream, "the compression connection failed: "+
			upstream.Message+"; check its API address, endpoint mode and model", nil)
	}
	return CompressionPreview{}, apperr.New(apperr.CodeUpstream, "the shortened text was not usable: "+err.Error(), nil)
}

func (s *Space) previewWithSidecar(ctx context.Context, cfg compressor.Config, text string) (CompressionPreview, error) {
	out, err := compressor.NewServerProvider(cfg).Compress(ctx, text, cfg.Rate)
	switch {
	case errors.Is(err, compressor.ErrUnavailable):
		return CompressionPreview{}, apperr.Busy("the compression model is not ready yet; try again shortly")
	case err != nil:
		if cerr := ctx.Err(); cerr != nil {
			return CompressionPreview{}, cerr
		}
		return CompressionPreview{}, apperr.New(apperr.CodeUpstream, "the compression sidecar could not compress this text", nil)
	}
	return CompressionPreview{Text: out, Model: cfg.Model}, nil
}

// ServerCompressionReady reports whether the server engine could compress for
// this space right now, whether or not the profile uses it.
func (s *Space) ServerCompressionReady(ctx context.Context) bool {
	if s == nil || s.compressionResolve == nil {
		return false
	}
	cfg, err := s.compressionResolve(ctx)
	if err != nil {
		return false
	}
	ready, _ := s.serverCompressionReady(ctx, cfg)
	return ready
}

// CompressionEngineAggregate is the cross-space per-engine compression state
// (enabled = engine enabled in at least one open space's effective config;
// BrowserReady = any session within the readiness TTL in any open space;
// ServerReason = why an enabled server engine cannot compress, empty when every
// space that enables it can).
type CompressionEngineAggregate struct {
	ServerEnabled  bool
	ServerReason   string
	BrowserEnabled bool
	BrowserReady   bool
}

// CompressionEngineAggregate folds every open space's effective compression
// config and browser readiness into one aggregate for the status surface.
func (m *Manager) CompressionEngineAggregate(ctx context.Context) CompressionEngineAggregate {
	var agg CompressionEngineAggregate
	if m == nil {
		return agg
	}
	if ctx == nil {
		ctx = context.Background()
	}
	m.mu.Lock()
	ids := make([]string, 0, len(m.spaces))
	for id := range m.spaces {
		ids = append(ids, id)
	}
	m.mu.Unlock()
	for _, id := range ids {
		sp, release, err := m.BeginUse(ctx, id)
		if err != nil {
			continue
		}
		if sp.compressionResolve != nil {
			if cfg, cerr := sp.compressionResolve(ctx); cerr == nil {
				if cfg.EngineEnabled("server") {
					agg.ServerEnabled = true
					if ready, reason := sp.serverCompressionReady(ctx, cfg); !ready {
						agg.ServerReason = reason
					}
				}
				if cfg.EngineEnabled("browser") {
					agg.BrowserEnabled = true
				}
			}
		}
		if sp.browserReadyNow(sp.spaceNow()) {
			agg.BrowserReady = true
		}
		release()
	}
	return agg
}

// ScanCompression is the compressor.ScanFunc implementation: it scans each
// registered chat with an existing database file (never creating or migrating
// files), leases eligible candidates oldest-first, calls the provider with no
// chat session held, CAS-writes compressed text with the model name, and
// releases every acquired lease even on cancellation or error. Per-chat and
// per-candidate failures are logged and skipped; parent context cancellation
// returns ctx.Err().
func (w *compressionWorker) ScanCompression(ctx context.Context, cfg compressor.Config, p compressor.Provider) error {
	if w == nil || w.sp == nil || w.sp.Chat == nil || w.sp.Chats == nil {
		return apperr.NotConfigured("compression is not configured")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	// Resolve the tick's engine set once; candidates are offered to enabled
	// engines in registry priority order. A ready browser session includes
	// the browser defer marker so unclaimed candidates stay for its poll.
	engines := compressor.EnginesFor(cfg, p, w.sp.browserReadyNow(w.now()))
	paidOnly := len(engines) > 0 && !slices.ContainsFunc(engines, func(e compressor.Engine) bool { return e.ID != "llm" })
	usesLLM := slices.ContainsFunc(engines, func(e compressor.Engine) bool { return e.ID == "llm" })
	chats, err := w.sp.Chat.List(ctx)
	if err != nil {
		if cerr := ctx.Err(); cerr != nil {
			return cerr
		}
		return err
	}
	for _, ch := range chats {
		if err := ctx.Err(); err != nil {
			return err
		}
		chatID := ch.ID
		path, perr := w.sp.Chats.Path(chatID)
		if perr != nil {
			w.log("compression: skip chat %s: %v", chatID, perr)
			continue
		}
		info, serr := os.Stat(path)
		if serr != nil {
			if os.IsNotExist(serr) {
				continue
			}
			w.log("compression: stat chat %s: %v", chatID, serr)
			continue
		}
		if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
			w.log("compression: skip chat %s: %s is not a regular file", chatID, path)
			continue
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		policy := compress.ScanPolicy{
			Skip:       w.runner.Skip(cfg),
			KeepTurns:  cfg.KeepTurns,
			MinChars:   cfg.MinChars,
			MaxPerScan: cfg.MaxPerScan,
		}
		var paid map[string]bool // rows worth a paid call
		if usesLLM && w.sp.Scroll != nil {
			paid = w.sp.Scroll.CompressibleRows(chatID)
			policy.Before = cfg.LLM.ContextRows
		}
		if paidOnly {
			if len(paid) == 0 {
				continue
			}
			policy.Only = paid
			policy.MinChars = max(cfg.MinChars, cfg.LLM.MinChars)
		}
		cands, serr := w.sp.Chat.ScanCompressed(ctx, chatID, policy)
		if serr != nil {
			if cerr := ctx.Err(); cerr != nil {
				return cerr
			}
			if !chat.Skip(chatID, serr) {
				w.log("compression: scan chat %s: %v", chatID, serr)
			}
			continue
		}
		selected := make([]compress.Candidate, 0, len(cands))
		for _, cand := range cands {
			if cand.CompressedText != "" || cand.Leased || strings.TrimSpace(cand.Text) == "" {
				continue
			}
			selected = append(selected, cand)
			if cfg.MaxPerScan > 0 && len(selected) >= cfg.MaxPerScan {
				break
			}
		}
		for _, cand := range selected {
			if err := ctx.Err(); err != nil {
				return err
			}
			if err := w.compressCandidate(ctx, chatID, cand, cfg, enginesForRow(engines, cand, cfg, paid)); err != nil {
				if cerr := ctx.Err(); cerr != nil {
					return cerr
				}
				if errors.Is(err, compressor.ErrUnavailable) || errors.Is(err, compressor.ErrNoRoom) {
					// Every other candidate would fail the same way; the runner
					// logged a failure and retries after a pause.
					return nil
				}
				w.log("compression: chat %s turn %s: %v", chatID, cand.TurnID, err)
			}
		}
	}
	return nil
}

// enginesForRow leaves the llm engine out for a row that is short or that no
// coming prompt would read in compressed form.
func enginesForRow(engines []compressor.Engine, cand compress.Candidate, cfg compressor.Config, paid map[string]bool) []compressor.Engine {
	if paid[cand.TurnID] && utf8.RuneCountInString(cand.Text) >= cfg.LLM.MinChars {
		return engines
	}
	return slices.DeleteFunc(slices.Clone(engines), func(e compressor.Engine) bool { return e.ID == "llm" })
}

// llmProvider builds the llm engine for one turn and names the model it calls.
// The call goes through the shared limits of its connection, is dropped when
// there is no room, and is recorded in the chat's usage as "compression".
func (w *compressionWorker) llmProvider(ctx context.Context, chatID string, cand compress.Candidate, cfg compressor.Config) (compressor.Provider, string) {
	call, model := w.llmCall(ctx, chatID, cfg.LLM.ConnectionID)
	return w.runner.Guard("llm", cfg, compressor.NewLLMProvider(cfg.LLM, cand.Before, call)), model
}

// llmCall sends one text to the llm engine's connection; chatID is empty for a
// text that belongs to no chat.
func (w *compressionWorker) llmCall(ctx context.Context, chatID, connectionID string) (compressor.LLMCall, string) {
	snap, err := resolveProviderConnection(ctx, w.sp.Providers, connectionID)
	return func(ctx context.Context, instruction, text string) (string, bool, error) {
		if err != nil {
			return "", false, fmt.Errorf("%w: the connection of the llm compression engine: %w", compressor.ErrUnavailable, err)
		}
		// End before the lease does, or the answer could not be stored.
		ctx, cancel := context.WithTimeout(ctx, compressionLeaseMaxTTL-10*time.Second)
		defer cancel()
		out, err := w.callLLM(ctx, generation.AuxChatRequest{
			ChatID:   chatID,
			Purpose:  "compression",
			Target:   &generation.ResolvedConnection{ConnectionID: snap.ID, Snapshot: snap},
			Messages: []api.Message{{Role: "system", Content: instruction}, {Role: "user", Content: text}},
		})
		if apperr.Is(err, apperr.CodeBusy) {
			return "", false, compressor.ErrNoRoom
		}
		return out.Text, !provider.OutputCapped(out.FinishReason), err
	}, snap.Model
}

// compressCandidate offers one candidate to the tick's engines in registry
// priority order. An engine claims the candidate only on a free or expired
// lease; a live lease held by another owner conflicts and stops the offer
// entirely (silent skip, never preempted). The first successful claim wins:
// provider errors release the lease and return the error without falling
// through to the next engine.
func (w *compressionWorker) compressCandidate(
	ctx context.Context,
	chatID string,
	cand compress.Candidate,
	cfg compressor.Config,
	engines []compressor.Engine,
) error {
	ttl, model := compressionLeaseTTL(cfg.Timeout), cfg.Model
	for _, engine := range engines {
		if engine.ID == "llm" {
			engine.Provider, model = w.llmProvider(ctx, chatID, cand, cfg)
			ttl = compressionLeaseMaxTTL
		}
		if engine.Provider == nil {
			// Browser defer marker: leave the candidate unleased for
			// the browser claim poll instead of claiming it here.
			return nil
		}
		lease, err := w.sp.Chat.AcquireCompressionLease(ctx, chatID, cand.TurnID, engine.Owner, ttl.Milliseconds())
		if err != nil {
			if apperr.Is(err, apperr.CodeConflict) {
				return nil
			}
			return err
		}
		return w.compressWithLease(ctx, chatID, cand, cfg, engine, model, lease)
	}
	return nil
}

// compressWithLease runs one claiming engine's provider without holding a
// chat session, CAS-writes the result with its model name, and releases the
// lease with an uncanceled cleanup context.
func (w *compressionWorker) compressWithLease(
	ctx context.Context,
	chatID string,
	cand compress.Candidate,
	cfg compressor.Config,
	engine compressor.Engine,
	model string,
	lease compress.Lease,
) error {
	defer func() {
		releaseCtx, cancel := context.WithTimeout(context.Background(), compressionCleanupTimeout)
		defer cancel()
		if rerr := w.sp.Chat.ReleaseCompressionLease(releaseCtx, chatID, cand.TurnID, lease.Token); rerr != nil {
			w.log("compression: release lease chat %s turn %s: %v", chatID, cand.TurnID, rerr)
		}
	}()
	p := engine.Provider
	if err := ctx.Err(); err != nil {
		return err
	}
	// No chat session is held across the provider call: the lease wrappers
	// release their sessions before returning.
	compressed, err := p.Compress(compressor.WithKeepWords(ctx, w.sp.nameWords(ctx, chatID)), cand.Text, cfg.Rate)
	if err != nil {
		if cerr := ctx.Err(); cerr != nil {
			return cerr
		}
		return fmt.Errorf("provider %s: %w", p.Name(), err)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if strings.TrimSpace(compressed) == "" {
		return fmt.Errorf("provider %s returned empty compressed text", p.Name())
	}
	written, err := w.sp.Chat.WriteCompressed(ctx, chatID, cand.TurnID, cand.Text, compressed, lease.Token, model)
	if err != nil {
		if cerr := ctx.Err(); cerr != nil {
			return cerr
		}
		return err
	}
	if !written {
		// Stale source or lost lease: CAS rejected the write; no publish.
		return nil
	}
	return nil
}

// compressionLeaseTTL derives a bounded lease TTL from the provider timeout:
// twice the timeout, clamped to [1s, 5m].
func compressionLeaseTTL(timeout time.Duration) time.Duration {
	ttl := 2 * timeout
	if ttl <= 0 || ttl > compressionLeaseMaxTTL {
		ttl = compressionLeaseMaxTTL
	}
	if ttl < compressionLeaseMinTTL {
		ttl = compressionLeaseMinTTL
	}
	return ttl
}

// Close stops and joins the wake subscriber, then cancels and joins any
// in-flight scan with a bounded cleanup timeout. It is idempotent and
// nil-safe.
func (w *compressionWorker) Close() error {
	if w == nil {
		return nil
	}
	w.closeOnce.Do(func() {
		if w.wakeStop != nil {
			w.wakeStop()
		}
		if w.wakeDone != nil {
			timer := time.NewTimer(compressionCleanupTimeout)
			select {
			case <-w.wakeDone:
			case <-timer.C:
			}
			timer.Stop()
		}
		if w.runner != nil {
			ctx, cancel := context.WithTimeout(context.Background(), compressionCleanupTimeout)
			defer cancel()
			if err := w.runner.Close(ctx); err != nil {
				w.closeErr = fmt.Errorf("space: close compression worker: %w", err)
			}
		}
	})
	return w.closeErr
}

// log writes one worker diagnostic; nil logf defaults to the standard logger.
func (w *compressionWorker) log(format string, args ...any) {
	if w != nil && w.logf != nil {
		w.logf(format, args...)
		return
	}
	log.Printf(format, args...)
}

// startCompressionWake subscribes once per space to chat.TopicChanged and
// wakes the compression runner for wake-worthy mutations: profile changes and
// row append/edit/delete/reorder. ChangeCompression is ignored to avoid
// self-wake churn. The subscriber is non-blocking (runner wake is coalesced)
// and Close stops it by unsubscribing and waiting for the goroutine.
func startCompressionWake(bus *NotifyBus, runner *compressor.Runner) (func(), <-chan struct{}) {
	done := make(chan struct{})
	if bus == nil || runner == nil {
		close(done)
		return func() {}, done
	}
	events, unsub := bus.Subscribe(chat.TopicChanged)
	go func() {
		defer close(done)
		for ev := range events {
			change, ok := ev.Payload.(scroll.Change)
			if !ok {
				continue
			}
			switch change.Kind {
			case scroll.ChangeProfile,
				scroll.ChangeAppended,
				scroll.ChangeEdited,
				scroll.ChangeDeleted,
				scroll.ChangeReordered:
				runner.Enqueue("")
			}
		}
	}()
	var once sync.Once
	stop := func() {
		once.Do(func() { unsub() })
	}
	return stop, done
}
