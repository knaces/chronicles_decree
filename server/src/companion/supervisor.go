// Package companion supervises the optional Python LLMLingua-2 process.
//
// The Go server and the companion talk over a loopback HTTP port. When
// autolaunch is enabled, this supervisor starts the companion with the
// configured host/port, probes /health periodically, and restarts it after a
// crash or a long unhealthy period. When autolaunch is disabled the server
// still uses an externally managed companion if one is listening.
package companion

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// shutdownGrace bounds the graceful /shutdown wait before the child is killed.
const shutdownGrace = 5 * time.Second

// Restart pacing: exponential backoff from 2s up to 30s, then a slow retry
// once a companion has failed several starts in a row (a missing dependency or
// a broken venv cannot be fixed by restarting faster).
const (
	maxBackoff            = 30 * time.Second
	slowBackoff           = 5 * time.Minute
	slowBackoffAfterFails = 5
)

// Config is the companion process configuration (from defaults/configs/app.json app.companion).
type Config struct {
	Enabled bool
	Host    string
	Port    int
	Script  string
	Python  string
	// PythonArgs are leading arguments for the interpreter (for example the
	// Windows launcher's `-3.12`). Resolved by ResolvePython.
	PythonArgs    []string
	Interval      time.Duration
	HealthTimeout time.Duration
	StartupGrace  time.Duration
}

// Dir returns the directory holding compressor_server.py: the packaged
// <exe>/companion folder first, then a source checkout's companion/. Setup,
// interpreter discovery, and the supervisor share this resolution so a venv
// is always written and read in the same place.
func Dir() string {
	var candidates []string
	if exe, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(exe), "companion"))
	}
	candidates = append(candidates,
		filepath.Join(".", "companion"),
		filepath.Join("..", "companion"),
		filepath.Join("..", "..", "companion"),
		filepath.Join("..", "..", "..", "companion"),
	)
	for _, dir := range candidates {
		if info, err := os.Stat(filepath.Join(dir, "compressor_server.py")); err == nil && !info.IsDir() {
			return dir
		}
	}
	return ""
}

// Path returns the packaged or checkout compressor_server.py script.
func Path() string {
	if dir := Dir(); dir != "" {
		return filepath.Join(dir, "compressor_server.py")
	}
	return ""
}

// Python resolves the interpreter: explicit config, a companion venv, then
// python3/python on PATH.
//
// Deprecated: use ResolvePython, which also verifies that the interpreter can
// import llmlingua and carries launcher arguments.
func Python(script, override string) string {
	return ResolvePython(script, PythonConfig{Python: override}).Path
}

// Endpoint returns the loopback URL the Go workers should probe.
func Endpoint(host string, port int) string {
	host = strings.TrimSpace(host)
	if host == "" || host == "0.0.0.0" || host == "::" || host == "[::]" {
		host = "127.0.0.1"
	}
	if port <= 0 {
		port = 8099
	}
	return "http://" + host + ":" + strconv.Itoa(port)
}

// Supervisor owns the companion child process.
type Supervisor struct {
	cfg           Config
	logf          func(string, ...any)
	client        *http.Client
	probe         func(context.Context, string) Health
	shutdownToken string
	mu            sync.Mutex
	cmd           *exec.Cmd
	exited        chan struct{}
	job           *processJob
	lastRun       time.Time
	backoff       time.Duration
	failures      int
	unready       bool
	missing       bool
	stopping      bool
	done          chan struct{}
	once          sync.Once
	wg            sync.WaitGroup
}

// New builds a supervisor. logf defaults to log.Printf.
func New(cfg Config, logf func(string, ...any)) *Supervisor {
	if logf == nil {
		logf = func(format string, args ...any) { fmt.Printf(format+"\n", args...) }
	}
	if cfg.Interval <= 0 {
		cfg.Interval = 5 * time.Second
	}
	if cfg.HealthTimeout <= 0 {
		cfg.HealthTimeout = 2 * time.Second
	}
	if cfg.StartupGrace <= 0 {
		cfg.StartupGrace = 15 * time.Second
	}
	s := &Supervisor{
		cfg: cfg, logf: logf,
		client:        &http.Client{Timeout: cfg.HealthTimeout},
		shutdownToken: newShutdownToken(),
		done:          make(chan struct{}),
	}
	s.probe = s.probeHTTP
	return s
}

// newShutdownToken gives this server instance the only key that can stop the
// companion it launched; external sidecars leave /shutdown disabled.
func newShutdownToken() string {
	var buf [16]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 16)
	}
	return hex.EncodeToString(buf[:])
}

// Start launches the supervision loop.
func (s *Supervisor) Start() {
	if s == nil || !s.cfg.Enabled {
		return
	}
	go s.loop()
}

// Close stops and reaps the child: it asks the companion to exit via
// /shutdown (authenticated with this instance's token), waits briefly, then
// kills it and releases the process job. External companions are never
// touched because we only act when this supervisor launched a child.
func (s *Supervisor) Close() {
	if s == nil {
		return
	}
	s.once.Do(func() {
		s.mu.Lock()
		s.stopping = true
		cmd := s.cmd
		exited := s.exited
		job := s.job
		s.cmd = nil
		s.exited = nil
		s.job = nil
		s.mu.Unlock()
		close(s.done)
		if cmd != nil && cmd.Process != nil {
			s.requestShutdown()
			if exited != nil {
				select {
				case <-exited:
				case <-time.After(shutdownGrace):
				}
			}
			_ = cmd.Process.Kill()
		}
		if job != nil {
			job.Close()
		}
	})
	s.wg.Wait()
}

// requestShutdown posts to the companion's /shutdown endpoint. Failures are
// expected for older companions (no endpoint); the kill fallback covers them.
func (s *Supervisor) requestShutdown() {
	ctx, cancel := context.WithTimeout(context.Background(), s.cfg.HealthTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		Endpoint(s.cfg.Host, s.cfg.Port)+"/shutdown", nil)
	if err != nil {
		return
	}
	req.Header.Set("X-Shutdown-Token", s.shutdownToken)
	res, err := s.client.Do(req)
	if err != nil {
		return
	}
	_ = res.Body.Close()
}

func (s *Supervisor) loop() {
	for {
		select {
		case <-s.done:
			return
		default:
		}
		status := s.healthNow()
		if status.Alive {
			wasUnready := s.markAlive(status)
			if status.Ready {
				if wasUnready {
					s.logf("companion: ready")
				}
			} else if !wasUnready {
				detail := status.Detail
				if detail == "" {
					detail = "llmlingua is unavailable"
				}
				s.logf("companion: running but not ready: %s (using the heuristic)", detail)
			}
			s.sleep()
			continue
		}
		s.mu.Lock()
		running := s.cmd != nil
		started := s.lastRun
		grace := s.cfg.StartupGrace
		s.mu.Unlock()
		if running {
			if !started.IsZero() && time.Since(started) > grace {
				s.kill()
			}
		} else {
			s.backoffStep()
			s.mu.Lock()
			backoff := s.backoff
			s.mu.Unlock()
			if backoff == 0 || s.canLaunch(backoff) {
				s.launch()
			}
		}
		s.sleep()
	}
}

// markAlive clears failure state and reports whether the companion was
// previously known to be running-but-not-ready (so the caller can log the
// transition exactly once).
func (s *Supervisor) markAlive(status Health) (wasUnready bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	wasUnready = s.unready
	s.backoff = 0
	s.failures = 0
	s.missing = false
	s.unready = !status.Ready
	return wasUnready
}

func (s *Supervisor) sleep() {
	select {
	case <-s.done:
	case <-time.After(s.cfg.Interval):
	}
}

func (s *Supervisor) canLaunch(backoff time.Duration) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.lastRun.IsZero() || time.Since(s.lastRun) >= backoff
}

// backoffStep grows the restart delay and, after repeated failures, slows to a
// five-minute retry with a single log line so a broken companion cannot flood
// the log with restart noise.
func (s *Supervisor) backoffStep() {
	s.mu.Lock()
	s.failures++
	failures := s.failures
	switch {
	case failures >= slowBackoffAfterFails:
		s.backoff = slowBackoff
	case s.backoff == 0:
		s.backoff = 2 * time.Second
	case s.backoff < maxBackoff:
		s.backoff *= 2
		if s.backoff > maxBackoff {
			s.backoff = maxBackoff
		}
	}
	s.mu.Unlock()
	if failures == slowBackoffAfterFails {
		s.logf("companion: %d failed starts in a row; retrying every %s (check the companion log above)",
			failures, slowBackoff)
	}
}

// healthNow probes liveness + readiness.
func (s *Supervisor) healthNow() Health {
	ctx, cancel := context.WithTimeout(context.Background(), s.cfg.HealthTimeout)
	defer cancel()
	return s.probe(ctx, Endpoint(s.cfg.Host, s.cfg.Port)+"/health")
}

func (s *Supervisor) probeHTTP(ctx context.Context, url string) Health {
	return Probe(ctx, s.client, url)
}

func (s *Supervisor) launch() {
	if s.stopped() {
		return
	}
	if s.cfg.Script == "" {
		s.mu.Lock()
		if !s.missing {
			s.missing = true
			s.logf("companion: autolaunch enabled but compressor_server.py was not found")
		}
		s.mu.Unlock()
		return
	}
	args := append([]string{}, s.cfg.PythonArgs...)
	args = append(args, s.cfg.Script,
		"--host", s.cfg.Host,
		"--port", strconv.Itoa(s.cfg.Port),
		"--shutdown-token", s.shutdownToken,
	)
	cmd := exec.Command(s.cfg.Python, args...)
	cmd.Env = append(os.Environ(), "PYTHONUNBUFFERED=1")
	cmd.Stdout = logWriter{logf: s.logf, prefix: "companion: "}
	cmd.Stderr = logWriter{logf: s.logf, prefix: "companion: "}
	if err := cmd.Start(); err != nil {
		s.logf("companion: start failed (%s): %v", s.cfg.Python, err)
		s.mu.Lock()
		s.backoff = 30 * time.Second
		s.lastRun = time.Now()
		s.mu.Unlock()
		return
	}
	// Bind the child to a kill-on-close job so it cannot outlive this process,
	// even when the server is terminated without running shutdown code.
	job, err := newProcessJob()
	if err != nil {
		s.logf("companion: process job unavailable: %v", err)
		job = nil
	} else if err := job.Assign(cmd.Process.Pid); err != nil {
		s.logf("companion: process job assign failed: %v", err)
		job.Close()
		job = nil
	}
	exited := make(chan struct{})
	s.mu.Lock()
	if s.stopping {
		// Close won the race after this launch started; do not publish the
		// child, just stop it and reap it here.
		s.mu.Unlock()
		if job != nil {
			job.Close()
		} else if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		_ = cmd.Wait()
		return
	}
	s.cmd = cmd
	s.job = job
	s.exited = exited
	s.lastRun = time.Now()
	s.mu.Unlock()
	s.logf("companion: started pid %d on %s", cmd.Process.Pid, Endpoint(s.cfg.Host, s.cfg.Port))
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		err := cmd.Wait()
		s.mu.Lock()
		if s.cmd == cmd {
			s.cmd = nil
			s.exited = nil
		}
		if s.job == job {
			s.job = nil
		}
		s.mu.Unlock()
		if job != nil {
			job.Close()
		}
		close(exited)
		if !s.stopped() {
			s.logf("companion: exited: %v", err)
		}
	}()
}

func (s *Supervisor) kill() {
	s.mu.Lock()
	cmd := s.cmd
	job := s.job
	s.cmd = nil
	s.job = nil
	s.mu.Unlock()
	if cmd != nil && cmd.Process != nil {
		s.logf("companion: unhealthy; restarting pid %d", cmd.Process.Pid)
		_ = cmd.Process.Kill()
	}
	if job != nil {
		job.Close()
	}
}

func (s *Supervisor) stopped() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.stopping
}

type logWriter struct {
	logf   func(string, ...any)
	prefix string
}

func (w logWriter) Write(p []byte) (int, error) {
	scanner := bufio.NewScanner(strings.NewReader(string(p)))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line != "" {
			w.logf("%s%s", w.prefix, line)
		}
	}
	return len(p), nil
}
