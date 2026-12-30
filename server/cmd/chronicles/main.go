// Command chronicles runs the Chronicles Decree API server: flags/env/system
// config precedence, wiring, HTTP listen, graceful shutdown, and clean soft
// restart (rebuilding the stack from the current system config).
package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"chronicles-decree/server/internal/auth"
	"chronicles-decree/server/internal/backup"
	"chronicles-decree/server/internal/companion"
	"chronicles-decree/server/internal/compressor"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/homeaccess"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/modelinfo"
	"chronicles-decree/server/internal/online"
	"chronicles-decree/server/internal/publiclink"
	"chronicles-decree/server/internal/space"
	"chronicles-decree/server/internal/statichost"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/syscontrol"
	"chronicles-decree/server/internal/tokenizer"
	"chronicles-decree/server/internal/vectors"
)

// version is stamped via -ldflags "-X main.version=...".
var version = "dev"

// shippedUI is the folder of the interface a release comes with.
const shippedUI = "nuxtui"

const (
	envData           = "CHRONICLES_DATA"
	envListen         = "CHRONICLES_LISTEN"
	envTrustedProxies = "CHRONICLES_TRUSTED_PROXIES"
	envDefaults       = "CHRONICLES_DEFAULTS"
	envThemes         = "CHRONICLES_THEMES"
	envDefaultTheme   = "CHRONICLES_DEFAULT_THEME"
	envStaticFallback = "CHRONICLES_STATIC_FALLBACK"
	envPort           = "CHRONICLES_PORT"
	envCompanionAuto  = "CHRONICLES_COMPANION_AUTOLAUNCH"
	envCompanionPort  = "CHRONICLES_COMPANION_PORT"
	// envACMEDirectory asks another certificate authority than Let's Encrypt,
	// such as its staging one.
	envACMEDirectory = "CHRONICLES_ACME_DIRECTORY"
	shutdownTimeout  = 10 * time.Second
	// defaultSpaceIdleTTL is the production idle space sweep threshold.
	// space.Options{} with a zero IdleTTL disables sweeping (tests rely on it).
	defaultSpaceIdleTTL = 30 * time.Minute
)

type options struct {
	dataDir           string
	listen            string
	listenSet         bool
	trustedProxies    []string
	trustedProxiesSet bool
	defaultsDir       string
	themesDir         string
	// startUI is empty while the settings decide.
	startUI             string
	staticFallback      bool
	showVersion         bool
	companionSetup      bool
	companionSetupCheck bool
	companionForce      bool
	companionInApp      bool
	companionRemove     bool
	companionNode       string
	// Zero and nil leave the configured value in place.
	port                int
	companionAutolaunch *bool
	companionPort       int
}

// listenFixed says what of the address this run takes from its options, so the
// settings cannot change it.
func (o options) listenFixed() string {
	switch {
	case o.listenSet:
		return httpapi.ListenFixedAddress
	case o.port != 0:
		return httpapi.ListenFixedPort
	}
	return ""
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "chronicles-decree:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	opts, err := parseOptions(args)
	if err != nil {
		return err
	}
	if opts.showVersion {
		fmt.Println(version)
		return nil
	}
	if opts.companionRemove {
		if err := companion.RunRemove(companion.ResolveScript(opts.dataDir), opts.dataDir, os.Stdout); err != nil {
			return fmt.Errorf("companion remove: %w", err)
		}
		return nil
	}
	if opts.companionSetup || opts.companionSetupCheck || opts.companionForce || opts.companionInApp {
		script := companion.ResolveScript(opts.dataDir)
		setupOpts := companion.SetupOptions{
			Node:    opts.companionNode,
			DataDir: opts.dataDir,
			Port:    opts.companionPort,
			Force:   opts.companionForce,
			Check:   opts.companionSetupCheck,
			InApp:   opts.companionInApp,
		}
		if err := companion.RunSetup(context.Background(), script, setupOpts, os.Stdout); err != nil {
			return fmt.Errorf("companion setup: %w", err)
		}
		return nil
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	// Read once: a soft restart keeps running this code even when the file on
	// disk is already the next build.
	exe, err := os.Executable()
	if err != nil {
		return fmt.Errorf("locate executable: %w", err)
	}
	exeHash, err := hashFile(exe)
	if err != nil {
		return fmt.Errorf("read executable: %w", err)
	}
	for reload := false; ; reload = true {
		restart, err := runOnce(ctx, opts, version, exeHash, reload)
		if err != nil {
			return err
		}
		if !restart {
			return nil
		}
		if ctx.Err() != nil {
			return nil
		}
	}
}

// runOnce builds and serves one server stack. It returns restart=true after a
// clean soft restart (the caller rebuilds from the current system config) and
// false after an external signal. On a reload, a staged restore that cannot be
// applied leaves the server running on the data it had; every exit path closes the opened resources.
func runOnce(ctx context.Context, opts options, version, exeHash string, reload bool) (restart bool, retErr error) {
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	clock := time.Now

	// 1. Shipped defaults load first and fail loud.
	defs, err := defaults.Load(opts.defaultsDir)
	if err != nil {
		return false, err
	}
	if err := space.ValidateShippedTemplates(defs); err != nil {
		return false, err
	}
	appCatalog, ok := defs.Catalog("app")
	if !ok {
		return false, errors.New("defaults: app catalog missing")
	}

	// 2. Data directory and pending restore: ApplyPending must run before any
	// storage handle opens.
	if err := os.MkdirAll(opts.dataDir, 0o755); err != nil {
		return false, fmt.Errorf("create data directory %q: %w", opts.dataDir, err)
	}
	restoreError := ""
	if err := backup.ApplyPending(ctx, opts.dataDir); err != nil {
		if !reload || !backup.LiveDataIntact(opts.dataDir) {
			return false, fmt.Errorf("apply pending restore: %w", err)
		}
		restoreError = err.Error()
		logger.Error("the staged restore was not applied; the server continues with its previous data", "error", err)
	}

	var (
		sysDB     *storage.DB
		modelInfo *modelinfo.Service
		compMgr   *companion.Manager
		spaceMgr  *space.Manager
		home      *homeaccess.Manager
		sys       *syscontrol.Manager
		edge      *httpapi.Server
	)
	var cleanupOnce sync.Once
	var cleanupErr error
	cleanup := func(cctx context.Context) error {
		cleanupOnce.Do(func() {
			var errs []error
			home.Close(cctx)
			if spaceMgr != nil {
				if err := spaceMgr.Close(cctx); err != nil {
					errs = append(errs, fmt.Errorf("close spaces: %w", err))
				}
			}
			if compMgr != nil {
				if err := compMgr.Close(cctx); err != nil {
					errs = append(errs, fmt.Errorf("close companion: %w", err))
				}
			}
			if modelInfo != nil {
				modelInfo.Close()
			}
			if sysDB != nil {
				if err := sysDB.Close(); err != nil {
					errs = append(errs, fmt.Errorf("close system database: %w", err))
				}
			}
			cleanupErr = errors.Join(errs...)
		})
		return cleanupErr
	}
	defer func() {
		cctx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
		defer cancel()
		if cerr := cleanup(cctx); cerr != nil {
			retErr = errors.Join(retErr, cerr)
		}
	}()

	// 3. System database.
	sysDB, err = storage.Open(ctx, filepath.Join(opts.dataDir, "App_Core.db"), storage.System)
	if err != nil {
		return false, fmt.Errorf("open system database: %w", err)
	}

	// 4. System config, resolver (application = defaults <- system <- flags/env).
	sysCfg := config.NewSystemConfig(sysDB, clock, appCatalog.Schema)
	// Flags and environment override the configuration for this run only.
	overrides := map[string]any{}
	if opts.listenSet {
		overrides["server.listen"] = opts.listen
	}
	if opts.companionAutolaunch != nil {
		overrides["companion.autolaunch"] = *opts.companionAutolaunch
	}
	if opts.companionPort != 0 {
		overrides["companion.port"] = float64(opts.companionPort)
	}
	if opts.trustedProxiesSet {
		proxies := make([]any, 0, len(opts.trustedProxies))
		for _, entry := range opts.trustedProxies {
			proxies = append(proxies, entry)
		}
		overrides["http.trusted_proxies"] = proxies
	}
	resolver := config.NewResolver(defs, sysCfg, overrides)
	// -port replaces only the port, so it needs the resolved address first.
	listenAddress := func(ctx context.Context) (string, error) {
		values, err := resolver.Application(ctx)
		if err != nil {
			return "", fmt.Errorf("resolve application config: %w", err)
		}
		address, _ := configString(values, "server.listen")
		if strings.TrimSpace(address) == "" {
			return "", errors.New("application config: server.listen is not configured")
		}
		if opts.port != 0 {
			return withPort(address, opts.port)
		}
		return address, nil
	}
	appValues, err := resolver.Application(ctx)
	if err != nil {
		return false, fmt.Errorf("resolve application config: %w", err)
	}
	listenAddr, err := listenAddress(ctx)
	if err != nil {
		return false, err
	}
	trustedProxy, err := httpapi.ProxyTrustFromValues(appValues)
	if err != nil {
		return false, fmt.Errorf("application config: %w", err)
	}

	// 5. Auth manager with policy from resolved application config. Auth mode
	// is derived from account rows, never configured.
	authMgr, err := auth.Open(sysDB, policyFromApp(appValues), clock)
	if err != nil {
		return false, fmt.Errorf("open auth manager: %w", err)
	}
	// System config patch validators run inside the patch transaction:
	// http.trusted_proxies is validated before commit.
	sysCfg.AddPatchValidator(func(_ context.Context, _ storage.Tx, _, prospective map[string]any) error {
		if raw, ok := config.GetPath(prospective, "http.trusted_proxies"); ok {
			if err := httpapi.ValidateTrustedProxiesValue(raw); err != nil {
				return err
			}
		}
		return httpapi.ValidateUISettings(prospective)
	})

	// 6. Shared model info/tokenizer services, space manager, companion,
	// backup, and runtime status/control.
	modelInfo = modelinfo.New(opts.dataDir, http.DefaultClient, clock)
	modelInfo.Start()
	tokFactory := tokenizer.NewFactory()
	// Load the table most models use now, so the first message after a start
	// does not wait for it.
	tokFactory.ReadyDefault()
	vectorService := vectors.NewService(filepath.Join(opts.dataDir, "vectors"), clock)
	spaceMgr = space.NewManager(opts.dataDir, defs, clock, space.Options{
		IdleTTL:          defaultSpaceIdleTTL,
		ModelInfo:        modelInfo,
		Tokenizer:        tokFactory,
		ShowProviderText: authMgr.MayViewProviderText,
		MediaLimit:       authMgr.MediaLimit,
		AppValues: func(ctx context.Context) (map[string]any, error) {
			return resolver.Application(ctx)
		},
		SidecarAvailable: func(ctx context.Context, endpoint string) (bool, string) {
			return compMgr.Available(ctx, endpoint)
		},
		Vectors: vectorService,
		Companion: func(model string) vectors.Embedder {
			return compMgr.Embedder(model)
		},
	})

	compCfg, err := companion.ConfigFromValues(appValues, opts.dataDir)
	if err != nil {
		return false, fmt.Errorf("companion config: %w", err)
	}
	compMgr = companion.New(compCfg, clock, func(format string, args ...any) {
		logger.Info(fmt.Sprintf(format, args...))
	})
	compMgr.Start()

	home, err = homeaccess.New(ctx, sysDB, homeaccess.Options{
		DataDir:       opts.dataDir,
		Clock:         clock,
		Logger:        logger,
		NewServer:     func() *http.Server { return newHTTPServer(edge.Handler()) },
		LocalPort:     func() int { return loopbackPort(sys.Listen()) },
		ACMEDirectory: strings.TrimSpace(os.Getenv(envACMEDirectory)),
	})
	if err != nil {
		return false, fmt.Errorf("open home access: %w", err)
	}

	backupMgr := backup.New(opts.dataDir, sysDB, spaceMgr, backup.Options{
		AppVersion:    version,
		Clock:         clock,
		ChatSnapshot:  spaceMgr.SnapshotChat,
		DatabaseCheck: spaceMgr.CheckDatabase,
	})
	sys = syscontrol.New(version, listenAddr, clock)
	sys.SetRestoreError(restoreError)
	sys.SetCompanionStatus(compMgr.Status)
	sys.SetCompressionStatus(func() syscontrol.CompressionStatus {
		values, err := resolver.Application(context.Background())
		if err != nil {
			return syscontrol.CompressionStatus{}
		}
		agg := spaceMgr.CompressionEngineAggregate(context.Background())
		return compressionStatus(values, compMgr, agg)
	})
	sys.SetPendingRestore(func() (any, bool, error) {
		p, ok, err := backupMgr.Pending()
		if err != nil || !ok {
			return nil, false, err
		}
		return p, true, nil
	})
	if _, pending, err := backupMgr.Pending(); err != nil {
		return false, fmt.Errorf("read pending restore: %w", err)
	} else if pending {
		sys.MarkRestartRequired("restore_pending")
	}

	// 7. Static host and HTTP edge.
	staticHost := statichost.New(statichost.Config{
		Root:     opts.themesDir,
		Default:  shippedUI,
		Fallback: opts.staticFallback,
	})
	edge = httpapi.NewServer(httpapi.Deps{
		Auth:         authMgr,
		Spaces:       spaceMgr,
		SystemConfig: sysCfg,
		Resolver:     resolver,
		Defaults:     defs,
		Static:       staticHost,
		ShippedUI:    shippedUI,
		StartUI:      opts.startUI,
		ModelInfo:    modelInfo,
		Online:       online.New(opts.dataDir, opts.defaultsDir, online.Source, http.DefaultClient, clock),
		Backup:       backupMgr,
		Links:        publiclink.New(sysDB, clock),
		SysControl:   sys,
		Companion:    compMgr,
		HomeAccess:   home,
		Prompt:       httpapi.DefaultPromptDeps(),
		Version:      version,
		Clock:        clock,
		Logger:       logger,
		TrustedProxy: func(remoteIP string) bool {
			return (trustedProxy != nil && trustedProxy(remoteIP)) || home.TrustsProxy(remoteIP)
		},
		ConfigEffects: config.DefaultAppConfigEffects(),
		ListenAddress: listenAddress,
		ListenFixed:   opts.listenFixed(),
		DataDir:       opts.dataDir,
	})

	// 8. Listen and serve.
	httpSrv := newHTTPServer(edge.Handler())
	door := newListener(httpSrv, logger)
	bound, err := door.bind(listenAddr)
	if err != nil {
		return false, err
	}
	// Only the process that owns the address records its build: a second one
	// started beside an older server must not mark the update as done while that
	// server still signs people in. Nothing is answered before Serve.
	build, err := buildID(exeHash, filepath.Join(opts.themesDir, shippedUI, "index.html"))
	if err != nil {
		return false, errors.Join(err, door.ln.Close())
	}
	if ended, err := authMgr.EndSessionsOnUpdate(ctx, build); err != nil {
		return false, errors.Join(fmt.Errorf("end sessions after an update: %w", err), door.ln.Close())
	} else if ended {
		logger.Info("server updated: everyone signs in again", "build", build)
	}
	sys.SetListen(bound.String())
	sys.SetRelisten(func(ctx context.Context) error {
		address, err := listenAddress(ctx)
		if err != nil {
			return err
		}
		now, err := door.move(address)
		if now != nil {
			sys.SetListen(now.String())
		}
		return err
	})
	door.serve()
	home.Start()
	idleCtx, stopIdle := context.WithCancel(ctx)
	defer stopIdle()
	go endIdleSessions(idleCtx, edge, logger)
	logger.Info("chronicles server listening",
		"addr", bound.String(),
		"data", opts.dataDir,
		"defaults", opts.defaultsDir,
		"themes", opts.themesDir,
		"version", version,
	)

	if hasAccounts, err := authMgr.HasAccounts(ctx); err == nil && !hasAccounts {
		logger.Info("no account yet: a browser on another machine, or on a container port, needs this setup code to create the first one",
			"setup_code", authMgr.SetupCode())
	}

	var (
		serveErr   error
		restarting bool
	)
	select {
	case <-ctx.Done():
	case <-sys.RestartRequested():
		restarting = true
	case serveErr = <-door.failed:
	}

	// 9. Graceful shutdown: stop accepting, cancel request contexts (ends
	// long-lived streams), drain requests, then cleanup closes spaces (which
	// stop compression workers first), companion, model info, and the
	// checkpointed system database.
	var shutdownErrs []error
	if serveErr != nil {
		shutdownErrs = append(shutdownErrs, fmt.Errorf("serve: %w", serveErr))
	}
	homeCtx, cancelHome := context.WithTimeout(context.Background(), shutdownTimeout)
	home.Close(homeCtx)
	cancelHome()
	if err := shutdownHTTP(httpSrv, shutdownTimeout, logger); err != nil {
		shutdownErrs = append(shutdownErrs, fmt.Errorf("shutdown http server: %w", err))
	}
	if restarting {
		logger.Info("chronicles server restart requested")
	} else {
		logger.Info("chronicles server shutting down")
	}
	return restarting, errors.Join(shutdownErrs...)
}

// buildID names what this server runs: its executable and the UI entry page,
// which names the hashes of every other UI file. A missing entry page is left
// out (the static host reports it).
func buildID(exeHash, uiEntry string) (string, error) {
	ui, err := hashFile(uiEntry)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return "", fmt.Errorf("read UI entry page: %w", err)
	}
	sum := sha256.Sum256([]byte(exeHash + ui))
	return hex.EncodeToString(sum[:])[:16], nil
}

func hashFile(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// newHTTPServer builds the listener server. Request contexts derive from a base
// context that Shutdown cancels: http.Server.Shutdown alone never ends
// streaming responses.
func newHTTPServer(handler http.Handler) *http.Server {
	base, cancel := context.WithCancel(context.Background())
	srv := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
		BaseContext:       func(net.Listener) context.Context { return base },
	}
	srv.RegisterOnShutdown(cancel)
	return srv
}

// shutdownHTTP drains srv for up to timeout and then closes the remaining
// connections. A drain timeout is logged, not returned, so it never blocks a
// restart or fails the exit.
func shutdownHTTP(srv *http.Server, timeout time.Duration, logger *slog.Logger) error {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	err := srv.Shutdown(ctx)
	if errors.Is(err, context.DeadlineExceeded) {
		logger.Warn("requests still active after shutdown timeout; closing connections", "timeout", timeout)
		err = srv.Close()
	}
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

// compressionStatus builds the server-engine summary status plus the per-engine
// rows (ordered server, then browser) from the cross-space aggregate. The server
// engine is ready when the administrator offers it, its sidecar answers ready,
// and no open space has paused it after failures; otherwise Reason says why not.
// Browser ready is aggregate session readiness.
func compressionStatus(values map[string]any, comp *companion.Manager, agg space.CompressionEngineAggregate) syscontrol.CompressionStatus {
	enabled := false
	if v, ok := config.GetPath(values, "compression.server.enabled"); ok {
		if b, ok := v.(bool); ok {
			enabled = b
		}
	}
	endpoint, _ := configString(values, "compression.server.endpoint")
	var endpointErr error
	if endpoint == "" {
		endpoint, endpointErr = compressor.CompanionEndpointFromApp(values)
	}
	ready, reason := false, ""
	switch {
	case !enabled:
		reason = "server compression is turned off"
	case endpointErr != nil:
		reason = endpointErr.Error()
	default:
		ready, reason = comp.Available(context.Background(), endpoint)
		if ready && agg.ServerReason != "" {
			ready, reason = false, agg.ServerReason
		}
	}
	return syscontrol.CompressionStatus{
		Enabled: enabled,
		Ready:   ready,
		Reason:  reason,
		Engines: []syscontrol.CompressionEngineStatus{
			{ID: "server", Enabled: agg.ServerEnabled, Ready: agg.ServerEnabled && ready},
			{ID: "browser", Enabled: agg.BrowserEnabled, Ready: agg.BrowserReady},
		},
	}
}

// loopbackPort is the port of a listen address that answers on 127.0.0.1, else 0.
func loopbackPort(address string) int {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return 0
	}
	ip := net.ParseIP(host)
	if host != "" && (ip == nil || !(ip.IsUnspecified() || ip.Equal(net.IPv4(127, 0, 0, 1)))) {
		return 0
	}
	n, _ := strconv.Atoi(port)
	return n
}

// withPort replaces the port of a host:port listen address.
func withPort(address string, port int) (string, error) {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return "", fmt.Errorf("listen address %q: %w", address, err)
	}
	return net.JoinHostPort(host, strconv.Itoa(port)), nil
}

// resolvePort reads an optional port from a flag or the environment; 0 means unset.
func resolvePort(flagName string, visited map[string]bool, flagVal, envName string) (int, error) {
	value := strings.TrimSpace(resolveString(flagName, visited, flagVal, envName, ""))
	if value == "" {
		return 0, nil
	}
	port, err := strconv.Atoi(value)
	if err != nil || port < 1 || port > 65535 {
		return 0, fmt.Errorf("invalid -%s / %s value %q: want a port from 1 to 65535", flagName, envName, value)
	}
	return port, nil
}

// parseOptions resolves flags over env over built-in defaults.
func parseOptions(args []string) (options, error) {
	fs := flag.NewFlagSet("chronicles-decree", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)

	dataFlag := fs.String("data", "", "data directory")
	listenFlag := fs.String("listen", "", "listen address (host:port)")
	portFlag := fs.String("port", "", "listen port, keeping the host of the listen address")
	companionAutoFlag := fs.Bool("companion-autolaunch", true, "start and watch the compression sidecar; =false only connects to one already running")
	companionPortFlag := fs.String("companion-port", "", "compression sidecar port")
	trustedProxiesFlag := fs.String("trusted-proxies", "", "comma-separated trusted proxy IPs/CIDRs for forwarded headers")
	defaultsFlag := fs.String("defaults", "", "shipped defaults directory")
	themesFlag := fs.String("themes", "", "themes root directory")
	defaultThemeFlag := fs.String("default-theme", "", "interface folder to start with, in place of the one in the settings")
	staticFallbackFlag := fs.Bool("static-fallback", true, "serve index.html for non-asset HTML navigation")
	versionFlag := fs.Bool("version", false, "print version and exit")
	companionSetupFlag := fs.Bool("companion-setup", false, "install the optional compression sidecar (needs Node.js) and exit")
	companionSetupCheckFlag := fs.Bool("companion-setup-check", false, "report whether the compression sidecar is set up and exit")
	companionNodeFlag := fs.String("companion-node", "", "node executable the companion setup uses (default: found on PATH)")
	companionForceFlag := fs.Bool("companion-force", false, "reinstall the compression sidecar packages")

	companionInAppFlag := fs.Bool("companion-in-app", false, "install the sidecar into the app folder instead of your user folder, for a service or a portable copy")
	companionRemoveFlag := fs.Bool("companion-remove", false, "remove the installed sidecar packages and models and exit")

	if err := fs.Parse(args); err != nil {
		return options{}, err
	}
	visited := map[string]bool{}
	fs.Visit(func(f *flag.Flag) { visited[f.Name] = true })

	var opts options
	opts.showVersion = *versionFlag
	opts.companionSetup = *companionSetupFlag
	opts.companionSetupCheck = *companionSetupCheckFlag
	opts.companionForce = *companionForceFlag
	opts.companionInApp = *companionInAppFlag
	opts.companionRemove = *companionRemoveFlag
	opts.companionNode = strings.TrimSpace(*companionNodeFlag)

	opts.dataDir = resolveString("data", visited, *dataFlag, envData, defaultDataDir())
	opts.defaultsDir = resolveString("defaults", visited, *defaultsFlag, envDefaults, defaultDir("defaults"))
	opts.themesDir = resolveString("themes", visited, *themesFlag, envThemes, defaultDir("themes"))
	opts.startUI = strings.TrimSpace(resolveString("default-theme", visited, *defaultThemeFlag, envDefaultTheme, ""))

	listenVal := resolveString("listen", visited, *listenFlag, envListen, "")
	if strings.TrimSpace(listenVal) != "" {
		opts.listen = listenVal
		opts.listenSet = true
	}

	proxiesVal := resolveString("trusted-proxies", visited, *trustedProxiesFlag, envTrustedProxies, "")
	if visited["trusted-proxies"] || strings.TrimSpace(proxiesVal) != "" {
		entries := []string{}
		if strings.TrimSpace(proxiesVal) != "" {
			for _, part := range strings.Split(proxiesVal, ",") {
				if trimmed := strings.TrimSpace(part); trimmed != "" {
					entries = append(entries, trimmed)
				}
			}
		}
		opts.trustedProxies = entries
		opts.trustedProxiesSet = true
	}

	fallback, err := resolveBool("static-fallback", visited, *staticFallbackFlag, envStaticFallback, true)
	if err != nil {
		return options{}, err
	}
	opts.staticFallback = fallback

	_, autoInEnv := os.LookupEnv(envCompanionAuto)
	if visited["companion-autolaunch"] || (autoInEnv && strings.TrimSpace(os.Getenv(envCompanionAuto)) != "") {
		auto, err := resolveBool("companion-autolaunch", visited, *companionAutoFlag, envCompanionAuto, true)
		if err != nil {
			return options{}, err
		}
		opts.companionAutolaunch = &auto
	}
	// A -listen flag names its port and wins over the environment.
	if visited["port"] || !visited["listen"] {
		if opts.port, err = resolvePort("port", visited, *portFlag, envPort); err != nil {
			return options{}, err
		}
	}
	if opts.companionPort, err = resolvePort("companion-port", visited, *companionPortFlag, envCompanionPort); err != nil {
		return options{}, err
	}
	return opts, nil
}

func resolveString(flagName string, visited map[string]bool, flagVal, envName, fallback string) string {
	if visited[flagName] {
		return flagVal
	}
	if v, ok := os.LookupEnv(envName); ok && strings.TrimSpace(v) != "" {
		return v
	}
	return fallback
}

func resolveBool(flagName string, visited map[string]bool, flagVal bool, envName string, fallback bool) (bool, error) {
	if visited[flagName] {
		return flagVal, nil
	}
	if v, ok := os.LookupEnv(envName); ok && strings.TrimSpace(v) != "" {
		b, err := strconv.ParseBool(strings.TrimSpace(v))
		if err != nil {
			return false, fmt.Errorf("invalid %s value %q: %w", envName, v, err)
		}
		return b, nil
	}
	return fallback, nil
}

func executableDir() string {
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	return filepath.Dir(exe)
}

// defaultDataDir prefers <exe dir>/data and falls back to ./data.
func defaultDataDir() string {
	if dir := executableDir(); dir != "" {
		return filepath.Join(dir, "data")
	}
	return filepath.Join(".", "data")
}

// defaultDir prefers <exe dir>/<name> when that directory exists, else
// ./<name> (development runs from the server module root, where defaults/
// lives beside the Go module).
func defaultDir(name string) string {
	if dir := executableDir(); dir != "" {
		candidate := filepath.Join(dir, name)
		if info, err := os.Stat(candidate); err == nil && info.IsDir() {
			return candidate
		}
	}
	return filepath.Join(".", name)
}

func policyFromApp(values map[string]any) auth.Policy {
	var p auth.Policy
	if n, ok := configInt(values, "auth.access_ttl_seconds"); ok && n > 0 {
		p.AccessTTL = time.Duration(n) * time.Second
	}
	if n, ok := configInt(values, "auth.refresh_ttl_seconds"); ok && n > 0 {
		p.RefreshTTL = time.Duration(n) * time.Second
	}
	if n, ok := configInt(values, "auth.refresh_grace_seconds"); ok && n >= 0 {
		p.Grace = time.Duration(n) * time.Second
		p.GraceSet = true
	}
	if n, ok := configInt(values, "auth.invite_ttl_seconds"); ok && n > 0 {
		p.InviteTTL = time.Duration(n) * time.Second
	}
	if n, ok := configInt(values, "auth.password_min_length"); ok && n > 0 {
		p.PasswordMinLength = int(n)
	}
	if n, ok := configInt(values, "auth.throttle.max_attempts"); ok && n > 0 {
		p.Throttle.MaxAttempts = int(n)
	}
	if n, ok := configInt(values, "auth.throttle.window_seconds"); ok && n > 0 {
		p.Throttle.Window = time.Duration(n) * time.Second
	}
	if n, ok := configInt(values, "auth.throttle.lockout_seconds"); ok && n > 0 {
		p.Throttle.Lockout = time.Duration(n) * time.Second
	}
	// PBKDF2Iterations stays zero so auth.Open applies its production default.
	return p
}

func configString(values map[string]any, path string) (string, bool) {
	v, ok := config.GetPath(values, path)
	if !ok || v == nil {
		return "", false
	}
	s, ok := v.(string)
	return s, ok
}

func configInt(values map[string]any, path string) (int64, bool) {
	v, ok := config.GetPath(values, path)
	if !ok || v == nil {
		return 0, false
	}
	switch n := v.(type) {
	case int:
		return int64(n), true
	case int64:
		return n, true
	case float64:
		if math.IsNaN(n) || math.IsInf(n, 0) || math.Trunc(n) != n {
			return 0, false
		}
		return int64(n), true
	default:
		return 0, false
	}
}

// endIdleSessions looks every minute for sessions nobody uses any more.
func endIdleSessions(ctx context.Context, edge *httpapi.Server, logger *slog.Logger) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := edge.EndIdleSessions(ctx); err != nil && ctx.Err() == nil {
				logger.Warn("idle sessions not ended", "error", err)
			}
		}
	}
}
