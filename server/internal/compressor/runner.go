package compressor

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"log"
	"sync"
	"time"
)

const (
	defaultTickInterval = 30 * time.Second
	// failureLimit is how many failures in a row pause the server engine.
	failureLimit = 3
	// notReadyPause is the wait after a 503 while the sidecar loads.
	notReadyPause = 15 * time.Second
	// The pause after other failures doubles between these bounds.
	minFailurePause = time.Minute
	maxFailurePause = 10 * time.Minute
	// The wait before one failed text is tried again doubles between these.
	minTextPause = 10 * time.Minute
	maxTextPause = 24 * time.Hour
)

// AvailableFunc reports whether the sidecar at endpoint is alive and ready,
// with the reason when it is not.
type AvailableFunc func(ctx context.Context, endpoint string) (bool, string)

// ScanFunc is the injected scan/write port implemented by W3 compress + W4 chat
// rows. The runner owns only scheduling, config resolution, and server engine
// availability; scan selection, leases, and CAS writes stay in ScanFunc.
type ScanFunc func(ctx context.Context, cfg Config, p Provider) error

// Runner runs the periodic background compression loop.
type Runner struct {
	cfg       func(context.Context) (Config, error)
	available AvailableFunc
	scan      ScanFunc
	clock     func() time.Time
	logf      func(string, ...any)
	tickEvery time.Duration

	mu      sync.Mutex
	running bool
	started bool
	closed  bool
	fail    failureState
	texts   map[[sha256.Size]byte]textFailure
	wake    chan struct{}
	done    chan struct{}
	cancel  context.CancelFunc
	wg      sync.WaitGroup
}

// NewRunner builds a compression worker runner. cfg is read before every
// scan; available reports sidecar health; scan implements the lease/CAS scan
// port and runs only while the server engine is usable.
func NewRunner(
	cfg func(context.Context) (Config, error),
	available AvailableFunc,
	scan ScanFunc,
	clock func() time.Time,
	logf func(string, ...any),
) *Runner {
	if clock == nil {
		clock = time.Now
	}
	if logf == nil {
		logf = func(format string, args ...any) { log.Printf(format, args...) }
	}
	if cfg == nil {
		cfg = func(context.Context) (Config, error) {
			return Config{}, errors.New("compressor: config resolver is not configured")
		}
	}
	return &Runner{
		cfg:       cfg,
		available: available,
		scan:      scan,
		clock:     clock,
		logf:      logf,
		tickEvery: defaultTickInterval,
		wake:      make(chan struct{}, 1),
		done:      make(chan struct{}),
	}
}

// Start launches the periodic background loop. Disabled/off configs are a
// no-op per tick; it never blocks boot.
func (r *Runner) Start() {
	if r == nil {
		return
	}
	r.mu.Lock()
	if r.started || r.closed {
		r.mu.Unlock()
		return
	}
	r.started = true
	ctx, cancel := context.WithCancel(context.Background())
	r.cancel = cancel
	r.wg.Add(1)
	r.mu.Unlock()
	go r.loop(ctx)
}

func (r *Runner) loop(ctx context.Context) {
	defer r.wg.Done()
	r.tick(ctx)
	interval := r.tickEvery
	if interval <= 0 {
		interval = defaultTickInterval
	}
	timer := time.NewTimer(interval)
	defer timer.Stop()
	for {
		select {
		case <-r.done:
			return
		case <-ctx.Done():
			return
		case <-r.wake:
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
			timer.Reset(interval)
			r.tick(ctx)
		case <-timer.C:
			timer.Reset(interval)
			r.tick(ctx)
		}
	}
}

// tick runs one scan if the server engine is enabled and usable and no previous
// scan is in flight. Without a usable sidecar it does nothing: candidates stay
// unleased for the browser engine or a later tick.
func (r *Runner) tick(ctx context.Context) {
	if r == nil {
		return
	}
	if ctx == nil {
		ctx = context.Background()
	}
	cfg, err := r.cfg(ctx)
	if err != nil {
		r.logf("compressor: config unavailable: %v", err)
		return
	}
	if !cfg.EngineEnabled("server") || cfg.Rate <= 0 {
		return
	}
	r.mu.Lock()
	if r.running || r.closed {
		r.mu.Unlock()
		return
	}
	r.running = true
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		r.running = false
		r.mu.Unlock()
	}()

	if r.scan == nil {
		return
	}
	if ready, _ := r.ServerReady(ctx, cfg); !ready {
		return
	}
	provider := &guardedProvider{Provider: NewServerProvider(cfg), runner: r, cfg: cfg}
	if err := r.scan(ctx, cfg, provider); err != nil && !errors.Is(err, context.Canceled) {
		r.logf("compressor: scan: %v", err)
	}
}

// Close stops the loop and cancels an in-flight scan wait. It returns promptly
// or when ctx expires; it never deadlocks shutdown.
func (r *Runner) Close(ctx context.Context) error {
	if r == nil {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return nil
	}
	r.closed = true
	cancel := r.cancel
	close(r.done)
	r.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	finished := make(chan struct{})
	go func() {
		r.wg.Wait()
		close(finished)
	}()
	select {
	case <-finished:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// Enqueue wakes the loop for an immediate scan (coalesced). Account-specific
// selection stays in ScanFunc/W3.
func (r *Runner) Enqueue(accountID string) {
	if r == nil {
		return
	}
	_ = accountID
	select {
	case <-r.done:
		return
	default:
	}
	select {
	case r.wake <- struct{}{}:
	default:
	}
}

// ServerReady reports whether the server engine can compress right now, with
// the reason when it cannot: a pause after failures, else sidecar health.
func (r *Runner) ServerReady(ctx context.Context, cfg Config) (bool, string) {
	if r == nil || r.available == nil {
		return false, "the compression sidecar is not configured"
	}
	if reason := r.pauseReason(cfg); reason != "" {
		return false, reason
	}
	return r.available(ctx, cfg.Endpoint)
}

// engineKey identifies the sidecar settings a pause belongs to, so a changed
// endpoint or model is tried at once.
func engineKey(cfg Config) string {
	return cfg.Endpoint + "\x00" + cfg.Model + "\x00" + cfg.Quantize
}

func (r *Runner) pauseReason(cfg Config) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.fail.key != engineKey(cfg) || !r.clock().Before(r.fail.until) {
		return ""
	}
	return r.fail.reason
}

// failureState tracks consecutive server engine failures for one engineKey.
type failureState struct {
	key    string
	streak int
	pause  time.Duration
	until  time.Time
	reason string // also the last logged reason
}

func (r *Runner) recordSuccess() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.fail = failureState{}
}

// recordFailure decides whether err pauses the server engine. An unavailable
// sidecar pauses at once; other errors may belong to one text, so they pause
// only after failureLimit in a row. The returned error wraps ErrUnavailable
// when paused, which ends the scan.
func (r *Runner) recordFailure(cfg Config, err error) error {
	r.mu.Lock()
	if key := engineKey(cfg); r.fail.key != key {
		r.fail = failureState{key: key}
	}
	f := &r.fail
	if !errors.Is(err, ErrUnavailable) {
		if f.streak++; f.streak < failureLimit {
			r.mu.Unlock()
			return err
		}
		err = fmt.Errorf("%w: %w", ErrUnavailable, err)
	}
	wait := notReadyPause
	// A 503 keeps the streak: a model that cannot load alternates between 503
	// while it tries and the failure itself.
	if !errors.Is(err, errNotReady) {
		f.pause = min(max(f.pause*2, minFailurePause), maxFailurePause)
		wait = f.pause
		f.streak = 0
	}
	f.until = r.clock().Add(wait)
	changed := f.reason != err.Error()
	f.reason = err.Error()
	r.mu.Unlock()
	if changed {
		r.logf("%v; turns stay uncompressed and are retried", err)
	}
	return err
}

// textFailure delays one text that failed, so it cannot hold back the texts
// behind it in every scan.
type textFailure struct {
	pause time.Duration
	until time.Time
}

func textKey(cfg Config, text string) [sha256.Size]byte {
	return sha256.Sum256([]byte(engineKey(cfg) + "\x00" + text))
}

func (r *Runner) noteText(cfg Config, text string, failed bool) {
	key := textKey(cfg, text)
	r.mu.Lock()
	defer r.mu.Unlock()
	if !failed {
		delete(r.texts, key)
		return
	}
	if r.texts == nil {
		r.texts = map[[sha256.Size]byte]textFailure{}
	}
	f := r.texts[key]
	f.pause = min(max(f.pause*2, minTextPause), maxTextPause)
	f.until = r.clock().Add(f.pause)
	r.texts[key] = f
}

// Skip reports whether text failed recently and has to wait; scans leave such
// texts out before they apply their row limit.
func (r *Runner) Skip(cfg Config) func(text string) bool {
	return func(text string) bool {
		if r == nil {
			return false
		}
		r.mu.Lock()
		defer r.mu.Unlock()
		f, ok := r.texts[textKey(cfg, text)]
		return ok && r.clock().Before(f.until)
	}
}

// errNotShorter reports output that saves nothing; the text stays as it is.
var errNotShorter = errors.New("compressed text is not shorter than its source")

// guardedProvider reports each call's outcome to the runner.
type guardedProvider struct {
	Provider
	runner *Runner
	cfg    Config
}

func (p *guardedProvider) Compress(ctx context.Context, text string, rate float64) (string, error) {
	out, err := p.Provider.Compress(ctx, text, rate)
	if err == nil {
		p.runner.recordSuccess()
		if len(out) >= len(text) {
			p.runner.noteText(p.cfg, text, true)
			return text, errNotShorter
		}
		p.runner.noteText(p.cfg, text, false)
		return out, nil
	}
	if ctx.Err() != nil {
		return text, err
	}
	if !errors.Is(err, ErrUnavailable) {
		p.runner.noteText(p.cfg, text, true)
	}
	return text, p.runner.recordFailure(p.cfg, err)
}
