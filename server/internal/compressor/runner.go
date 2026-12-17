package compressor

import (
	"context"
	"errors"
	"log"
	"sync"
	"time"
)

const defaultTickInterval = 30 * time.Second

// ScanFunc is the injected scan/write port implemented by W3 compress + W4 chat
// rows. The runner owns only scheduling, config/provider selection, and
// failover logging; scan selection, leases, and CAS writes stay in ScanFunc.
type ScanFunc func(ctx context.Context, cfg Config, p Provider) error

// Runner runs the periodic background compression loop.
type Runner struct {
	cfg       func(context.Context) (Config, error)
	healthy   func(context.Context) bool
	scan      ScanFunc
	clock     func() time.Time
	logf      func(string, ...any)
	tickEvery time.Duration

	mu      sync.Mutex
	running bool
	started bool
	closed  bool
	wake    chan struct{}
	done    chan struct{}
	cancel  context.CancelFunc
	wg      sync.WaitGroup
}

// NewRunner builds a compression worker runner. cfg is read before every
// scan; healthy reports companion health (Manager.Healthy); scan implements the
// lease/CAS scan port.
func NewRunner(
	cfg func(context.Context) (Config, error),
	healthy func(context.Context) bool,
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
		healthy:   healthy,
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

// tick runs one scan if enabled and no previous scan is in flight.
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
	if !cfg.Enabled || cfg.Rate <= 0 {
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

	healthy := false
	if r.healthy != nil {
		healthy = r.healthy(ctx)
	}
	provider := SelectProvider(cfg, healthy)
	if provider != nil && provider.Name() != "heuristic" {
		provider = &failoverProvider{primary: provider, logf: r.logf}
	}
	if r.scan == nil {
		return
	}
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

// failoverProvider logs a provider error and falls back to the pure-Go
// heuristic for that call.
type failoverProvider struct {
	primary Provider
	logf    func(string, ...any)

	mu       sync.Mutex
	fellBack bool
}

func (p *failoverProvider) Name() string {
	if p == nil || p.primary == nil {
		return "heuristic"
	}
	p.mu.Lock()
	fellBack := p.fellBack
	p.mu.Unlock()
	if fellBack {
		return "heuristic"
	}
	return p.primary.Name()
}

func (p *failoverProvider) Compress(ctx context.Context, text string, rate float64) (string, error) {
	if p == nil || p.primary == nil {
		return Heuristic{}.Compress(ctx, text, rate)
	}
	p.mu.Lock()
	p.fellBack = false
	p.mu.Unlock()
	out, err := p.primary.Compress(ctx, text, rate)
	if err == nil {
		return out, nil
	}
	if ctx != nil && ctx.Err() != nil {
		return text, err
	}
	if p.logf != nil {
		p.logf("compressor: provider %s failed: %v; using heuristic", p.primary.Name(), err)
	}
	p.mu.Lock()
	p.fellBack = true
	p.mu.Unlock()
	return Heuristic{}.Compress(ctx, text, rate)
}
