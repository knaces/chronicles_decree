// Background server-side compression worker.
//
// One coordinator per profile space: chat mutations enqueue a chat id, the
// worker scans its turns oldest-first, skips compressed/newest rows, asks the
// configured provider, and writes chatlog.compressed_text. It never blocks
// the Scroll and never touches the prompt path.
package compressor

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/src/companion"
	"chronicles-decree/server/src/storage"
)

// ErrUnavailable reports a missing compression service.
var ErrUnavailable = errors.New("compressor unavailable")

// Service owns the per-space compression queue.
type Service struct {
	store  *storage.Manager
	config func(context.Context) Config
	logf   func(string, ...any)

	ctx    context.Context
	cancel context.CancelFunc

	// healthCheck probes the companion (default: HTTP /health). Cached for
	// 30s so a missing companion costs one short probe, not one per turn.
	healthCheck func(context.Context, string) bool

	// leases reports a UI edit lease for one turn (nil = no leases).
	leases func(chatID, turnID int64) bool

	mu      sync.Mutex
	pending map[int64]bool
	health  map[string]healthState
	active  map[int64]activeCall
	signal  chan struct{}
	stop    chan struct{}
	once    sync.Once
	wg      sync.WaitGroup
}

// activeCall is the provider call currently running for one chat.
type activeCall struct {
	turnID int64
	cancel context.CancelFunc
}

type healthState struct {
	checked time.Time
	ok      bool
	logged  bool
}

// New builds a service. config is read before each scan so settings changes
// apply without a restart; logf may be nil.
func New(store *storage.Manager, config func(context.Context) Config, logf func(string, ...any)) *Service {
	if logf == nil {
		logf = func(string, ...any) {}
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &Service{
		store: store, config: config, logf: logf,
		ctx: ctx, cancel: cancel,
		healthCheck: checkCompanionHTTP,
		pending:     map[int64]bool{}, health: map[string]healthState{},
		active: map[int64]activeCall{},
		signal: make(chan struct{}, 1), stop: make(chan struct{}),
	}
}

// SetLeaseChecker wires the chat manager's edit-lease lookup. Scans skip a
// leased turn and do not start a provider call for it.
func (s *Service) SetLeaseChecker(fn func(chatID, turnID int64) bool) {
	if s == nil {
		return
	}
	s.leases = fn
}

// CancelTurn aborts an in-flight compression call for one turn, when that
// turn is the chat's current call. Starting an edit lease uses it.
func (s *Service) CancelTurn(chatID, turnID int64) {
	if s == nil {
		return
	}
	s.mu.Lock()
	call, ok := s.active[chatID]
	if ok && call.turnID == turnID && call.cancel != nil {
		call.cancel()
	}
	s.mu.Unlock()
}

func (s *Service) isLeased(chatID, turnID int64) bool {
	return s.leases != nil && s.leases(chatID, turnID)
}

func (s *Service) setActive(chatID, turnID int64, cancel context.CancelFunc) {
	s.mu.Lock()
	s.active[chatID] = activeCall{turnID: turnID, cancel: cancel}
	s.mu.Unlock()
}

func (s *Service) clearActive(chatID, turnID int64) {
	s.mu.Lock()
	if call, ok := s.active[chatID]; ok && call.turnID == turnID {
		delete(s.active, chatID)
	}
	s.mu.Unlock()
}

// Start launches the background loop.
func (s *Service) Start() {
	s.wg.Add(1)
	go s.loop()
}

// Close stops the loop and waits for the current scan.
func (s *Service) Close() {
	s.once.Do(func() {
		s.cancel()
		close(s.stop)
	})
	s.wg.Wait()
}

// Compress runs one manual preview through the configured provider. It does
// not write anything; callers decide whether to accept the result.
func (s *Service) Compress(ctx context.Context, text string, rate float64) (string, error) {
	if s == nil {
		return text, ErrUnavailable
	}
	if rate <= 0 || rate >= 1 {
		rate = 0.65
	}
	return s.providerFor(s.config(ctx)).Compress(ctx, text, rate)
}

// Enqueue asks for a scan of one chat (coalesced).
func (s *Service) Enqueue(chatID int64) {
	if s == nil || chatID <= 0 {
		return
	}
	s.mu.Lock()
	s.pending[chatID] = true
	s.mu.Unlock()
	select {
	case s.signal <- struct{}{}:
	default:
	}
}

func (s *Service) loop() {
	defer s.wg.Done()
	for {
		select {
		case <-s.stop:
			return
		case <-s.signal:
			s.drain()
		}
	}
}

func (s *Service) drain() {
	for {
		s.mu.Lock()
		var chatID int64
		for id := range s.pending {
			chatID = id
			break
		}
		if chatID == 0 {
			s.mu.Unlock()
			return
		}
		delete(s.pending, chatID)
		s.mu.Unlock()

		cfg := s.config(s.ctx)
		if !cfg.Enabled {
			continue
		}
		s.scan(chatID, cfg)
	}
}

func (s *Service) scan(chatID int64, cfg Config) {
	if !cfg.Enabled {
		return
	}
	ctx := s.ctx
	turns, err := s.store.ListChatTurns(ctx, chatID)
	if err != nil {
		s.logf("compressor: chat %d turns: %v", chatID, err)
		return
	}
	limit := len(turns) - cfg.KeepTurns
	if limit > len(turns) {
		limit = len(turns)
	}
	if limit <= 0 {
		return
	}
	provider := s.providerFor(cfg)
	done := 0
	for i := 0; i < limit; i++ {
		if done >= cfg.MaxPerScan {
			// More work may remain; rescan on the next background tick.
			time.AfterFunc(2*time.Second, func() { s.Enqueue(chatID) })
			return
		}
		turn := turns[i]
		if turn.Compressed || strings.TrimSpace(turn.Text) == "" ||
			len([]rune(turn.Text)) < cfg.MinChars {
			continue
		}
		if s.isLeased(chatID, turn.ID) {
			continue
		}
		callCtx, cancel := context.WithTimeout(ctx, cfg.Timeout)
		s.setActive(chatID, turn.ID, cancel)
		out, err := provider.Compress(callCtx, turn.Text, cfg.Rate)
		s.clearActive(chatID, turn.ID)
		cancel()
		if err != nil {
			if !errors.Is(err, context.Canceled) {
				s.logf("compressor: chat %d turn %d: %v", chatID, turn.ID, err)
			}
			continue
		}
		if strings.TrimSpace(out) == "" || out == turn.Text {
			continue
		}
		// A lease can start while the provider call is in flight; never write
		// into a post the user is editing.
		if s.isLeased(chatID, turn.ID) {
			continue
		}
		written, err := s.store.SetCompressedTextIfUnchanged(ctx, chatID, turn.ID, turn.Text, out)
		if err != nil {
			s.logf("compressor: chat %d turn %d write: %v", chatID, turn.ID, err)
			continue
		}
		if !written {
			continue // text edited or another writer won the race
		}
		done++
	}
	if done == 0 {
		return
	}
}

// providerFor selects the real provider for a scan: explicit heuristic, the
// Python companion when its /health probe succeeds, or the pure-Go fallback.
// The probe result is cached for 30s.
func (s *Service) providerFor(cfg Config) Provider {
	mode := strings.ToLower(strings.TrimSpace(cfg.Provider))
	if mode == "heuristic" || cfg.Endpoint == "" {
		return Heuristic{}
	}
	if mode != "auto" && mode != "llmlingua2" && mode != "llmlingua" {
		return Heuristic{}
	}
	if s.healthCheck == nil || !s.companionHealthy(cfg.Endpoint) {
		return Heuristic{}
	}
	return NewLLMLingua(cfg.Endpoint, llmOptions(cfg))
}

func (s *Service) companionHealthy(endpoint string) bool {
	now := time.Now()
	s.mu.Lock()
	if st, ok := s.health[endpoint]; ok && now.Sub(st.checked) < 30*time.Second {
		s.mu.Unlock()
		return st.ok
	}
	s.mu.Unlock()

	ctx, cancel := context.WithTimeout(s.ctx, 1500*time.Millisecond)
	defer cancel()
	healthy := s.healthCheck(ctx, endpoint)
	s.mu.Lock()
	prev := s.health[endpoint]
	state := healthState{checked: now, ok: healthy, logged: prev.logged}
	logDown := !healthy && !prev.logged
	if logDown {
		state.logged = true
	}
	s.health[endpoint] = state
	s.mu.Unlock()
	if logDown {
		s.logf("compressor: companion unavailable at %s; using heuristic", endpoint)
	}
	return healthy
}

// checkCompanionHTTP probes GET <endpoint-host>/health with a short timeout.
// A companion that answers but reports `ready: false` (for example a missing
// llmlingua install) is alive but unusable, so the heuristic is used without
// treating the sidecar as down.
func checkCompanionHTTP(ctx context.Context, endpoint string) bool {
	u, err := url.Parse(endpoint)
	if err != nil || u.Host == "" {
		return false
	}
	u.Path = "/health"
	u.RawQuery = ""
	health := companion.Probe(ctx, &http.Client{Timeout: 2 * time.Second}, u.String())
	return health.Alive && health.Ready
}
