package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/auth"
	"chronicles-decree/server/src/backup"
	"chronicles-decree/server/src/bootstrap"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/companion"
	"chronicles-decree/server/src/compressor"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/httpapi"
	"chronicles-decree/server/src/modelinfo"
	"chronicles-decree/server/src/space"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/universe"
)

// buildVersion is overridden with -ldflags "-X main.buildVersion=...".
var buildVersion = "dev"

// envString returns the trimmed environment value, or def when unset.
func envString(key, def string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return def
}

// envInt returns the parsed environment value, or def when unset/invalid.
func envInt(key string, def int) int {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return def
}

func main() {
	log.SetFlags(log.LstdFlags | log.Lmsgprefix)
	log.SetPrefix("[chronicles] ")
	startedAt := time.Now()
	step := func(format string, args ...any) {
		log.Printf("startup: %s (%s)", fmt.Sprintf(format, args...),
			time.Since(startedAt).Round(time.Millisecond))
	}
	step("booting %s", buildVersion)

	var (
		listenAddr   = flag.String("listen", envString("CHRONICLES_LISTEN", ""), "HTTP listen address (host:port); overrides -port and config")
		port         = flag.Int("port", envInt("CHRONICLES_PORT", 0), "HTTP port override (uses the configured/default host)")
		dataDir      = flag.String("data", envString("CHRONICLES_DATA", "data"), "data directory (App_Core.db + users/<id>/profile.db)")
		univRoot     = flag.String("universe-root", envString("CHRONICLES_UNIVERSE_ROOT", ""), "root of read-only universe templates (default: <exe dir>/defaults/universe)")
		charRoot     = flag.String("character-root", envString("CHRONICLES_CHARACTER_ROOT", ""), "root of character templates seeded into each profile (default: <exe dir>/defaults/character)")
		webuiDir     = flag.String("webui-root", envString("CHRONICLES_WEBUI_ROOT", ""), "root of the built webui (default: <exe dir>/webui)")
		uiDefault    = flag.String("ui-default", "default", "UI folder served by the / redirect")
		defaultsPath = flag.String("defaults", envString("CHRONICLES_DEFAULTS", ""), "defaults directory with defines/ and configs/ (default: <exe dir>/defaults)")
		tlsCert      = flag.String("tls-cert", envString("CHRONICLES_TLS_CERT", ""), "TLS certificate (PEM); with -tls-key serves HTTPS")
		tlsKey       = flag.String("tls-key", envString("CHRONICLES_TLS_KEY", ""), "TLS private key (PEM); required with -tls-cert")
		showVersion  = flag.Bool("version", false, "print the build version and exit")

		setupCompanion  = flag.Bool("companion-setup", false, "create or repair the compression companion venv, then exit")
		setupCheckOnly  = flag.Bool("companion-setup-check", false, "report companion interpreter/venv status, then exit")
		setupVenv       = flag.String("companion-venv", "", "companion venv path (default: <companion dir>/.venv)")
		setupCUDA       = flag.Bool("companion-cuda", false, "install CUDA torch wheels instead of the CPU index")
		setupUV         = flag.Bool("companion-uv", false, "let uv download a managed Python 3.12")
		setupForce      = flag.Bool("companion-force", false, "recreate an existing companion venv")
		setupSkipVerify = flag.Bool("companion-skip-verify", false, "skip the final import check during setup")
	)
	flag.Parse()
	if *showVersion {
		fmt.Println(buildVersion)
		return
	}
	if *setupCompanion || *setupCheckOnly {
		script := companion.Path()
		err := companion.RunSetup(context.Background(), script, companion.SetupOptions{
			VEnv:       *setupVenv,
			CUDA:       *setupCUDA,
			UseUV:      *setupUV,
			Force:      *setupForce,
			Check:      *setupCheckOnly,
			SkipVerify: *setupSkipVerify,
		}, os.Stdout)
		if err != nil {
			fmt.Fprintf(os.Stderr, "companion setup: %v\n", err)
			os.Exit(1)
		}
		return
	}
	useTLS, err := tlsEnabled(*tlsCert, *tlsKey)
	if err != nil {
		log.Fatalf("tls: %v", err)
	}

	dPath := *defaultsPath
	if dPath == "" {
		dPath = defaults.Path()
	}
	// Shipped defaults are strict, so a bad shipped value fails startup
	// instead of reaching runtime. A deployment may layer config overrides
	// under <data>/defaults/configs without touching the package.
	overrideDir := filepath.Join(*dataDir, "defaults", "configs")
	appDefaults, err := defaults.LoadWithOverride(dPath, overrideDir)
	if err != nil {
		log.Fatalf("defaults: %v", err)
	}
	// The profile seed catalog is required: profiles materialize these values
	// at creation and there is no silent Go fallback (Plan 1 C1).
	if !appDefaults.Profile.HasAny() {
		log.Fatalf("defaults: missing profile seed catalog (expected %s)",
			filepath.Join(dPath, "configs", "profile.json"))
	}
	step("defaults loaded from %s", dPath)
	compressor.SetCompanionEndpoint(
		appDefaults.App.Companion.Listen, appDefaults.App.Companion.Port)

	// A staged restore is applied before any database handle opens.
	if err := backup.ApplyPending(*dataDir); err != nil {
		log.Fatalf("restore: %v", err)
	}
	step("opening databases in %s", *dataDir)
	system, authManager, err := bootstrap.PrepareWithOptions(*dataDir,
		bootstrap.Options{
			Storage: storage.Options{
				Synchronous:   appDefaults.App.SQLite.Synchronous,
				BusyTimeoutMS: appDefaults.App.SQLite.BusyTimeoutMS,
				CacheSizeKiB:  appDefaults.App.SQLite.CacheSizeKiB,
				TempStore:     appDefaults.App.SQLite.TempStore,
				MmapSizeMB:    appDefaults.App.SQLite.MmapSizeMB,
			},
			ResetPreAuth: appDefaults.App.Debug.ResetPreAuth,
		})
	if err != nil {
		log.Fatalf("bootstrap: %v", err)
	}
	step("databases ready")
	catalog := modelinfo.New(*dataDir)
	catalog.Start()
	defer catalog.Close()
	step("model catalog started")
	var companionSupervisor *companion.Supervisor
	if appDefaults.App.Companion.AutoLaunch {
		script := companion.Path()
		// Pick an interpreter that can actually import llmlingua: on Windows the
		// py launcher can point a version flag at another install, and newer
		// Python releases often have no torch/llmlingua wheels yet.
		interp := companion.ResolvePython(script, companion.PythonConfig{
			Python: appDefaults.App.Companion.Python,
			VEnv:   appDefaults.App.Companion.Venv,
		})
		if script == "" {
			log.Printf("companion: compressor_server.py not found; autolaunch cannot start")
		} else {
			log.Printf("companion: script %s", script)
		}
		args := ""
		if len(interp.Args) > 0 {
			args = " " + strings.Join(interp.Args, " ")
		}
		log.Printf("companion: interpreter %s%s", interp.Path, args)
		if interp.Note != "" {
			log.Printf("companion: %s", interp.Note)
		}
		companionSupervisor = companion.New(companion.Config{
			Enabled:    true,
			Host:       appDefaults.App.Companion.Listen,
			Port:       appDefaults.App.Companion.Port,
			Script:     script,
			Python:     interp.Path,
			PythonArgs: interp.Args,
		}, log.Printf)
		companionSupervisor.Start()
		step("compression companion supervisor started")
	} else {
		step("compression companion autolaunch disabled")
	}

	listenSet := false
	flag.Visit(func(f *flag.Flag) {
		if f.Name == "listen" {
			listenSet = true
		}
	})
	if listenSet && *port != 0 {
		log.Fatalf("-listen and -port cannot be combined; put the port in -listen")
	}
	addr := resolveListen(listenAddr, *port, appDefaults, system)

	client := api.NewClient()
	templateRoot := *univRoot
	if strings.TrimSpace(templateRoot) == "" {
		templateRoot = universe.DefaultRoot()
	}
	characterRoot := *charRoot
	if strings.TrimSpace(characterRoot) == "" {
		characterRoot = character.DefaultRoot()
	}
	spaces := space.NewManager(*dataDir, templateRoot, characterRoot, appDefaults, client)
	backups := backup.New(*dataDir)
	step("profile manager ready (templates: %s / %s)", templateRoot, characterRoot)

	mux := http.NewServeMux()
	httpapi.MountGlobal(mux, httpapi.GlobalDeps{
		System: system, Auth: authManager, Spaces: spaces, Backups: backups, Catalog: catalog,
		Defaults: appDefaults, StaticRoot: webuiRoot(*webuiDir), UIDefault: *uiDefault,
		Version: buildVersion, Listen: hostOf(addr), Port: portOf(addr),
	})
	step("routes mounted")

	srv := &http.Server{
		Addr:              addr,
		Handler:           httpapi.Wrap(mux),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    1 << 20,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	go func() {
		<-ctx.Done()
		log.Printf("shutting down (15s grace)...")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			log.Printf("http shutdown: %v", err)
		}
	}()

	log.Printf("listening on %s://%s (data dir: %s, auth: %s, startup %s)",
		serveScheme(useTLS), addr, *dataDir, authMode(authManager),
		time.Since(startedAt).Round(time.Millisecond))
	if !useTLS {
		// The most common load failure is opening https:// on the plain HTTP
		// port: the TLS handshake hits HTTP bytes (SSL_ERROR_RX_RECORD_TOO_LONG).
		log.Printf("plain HTTP only: open http://%s, or pass -tls-cert/-tls-key to serve HTTPS", addr)
	}
	var serveErr error
	if useTLS {
		serveErr = srv.ListenAndServeTLS(*tlsCert, *tlsKey)
	} else {
		serveErr = srv.ListenAndServe()
	}
	if serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
		log.Printf("serve: %v", serveErr)
	}

	closeCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if companionSupervisor != nil {
		companionSupervisor.Close()
	}
	spaces.Close(closeCtx)
	if err := system.Close(); err != nil {
		log.Printf("system storage close: %v", err)
	}
	if serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
		os.Exit(1)
	}
}

func resolveListen(listenFlag *string, portFlag int, appDefaults defaults.Defaults, system *storage.SystemStore) string {
	if strings.TrimSpace(*listenFlag) != "" {
		return *listenFlag
	}
	host := appDefaults.App.Listen
	if host == "" {
		host = "127.0.0.1"
	}
	port := appDefaults.App.Port
	if stored, _ := system.GetConfig(context.Background(), "system.listen"); strings.TrimSpace(stored) != "" {
		host = stored
	}
	if raw, _ := system.GetConfig(context.Background(), "system.port"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil {
			port = n
		}
	}
	if portFlag > 0 {
		port = portFlag
	}
	if _, _, err := net.SplitHostPort(host); err == nil {
		return host
	}
	return net.JoinHostPort(host, strconv.Itoa(port))
}

func authMode(m *auth.Manager) string {
	mode, err := m.Mode(context.Background())
	if err != nil {
		return "unknown"
	}
	return mode
}

func hostOf(addr string) string {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return addr
	}
	return host
}

func portOf(addr string) int {
	_, port, err := net.SplitHostPort(addr)
	if err != nil {
		return 0
	}
	n, _ := strconv.Atoi(port)
	return n
}

// tlsEnabled reports whether the server should serve HTTPS. Both files are
// required together: silently falling back to plain HTTP when only one is set
// would look exactly like the SSL_ERROR_RX_RECORD_TOO_LONG load failure.
func tlsEnabled(cert, key string) (bool, error) {
	cert = strings.TrimSpace(cert)
	key = strings.TrimSpace(key)
	switch {
	case cert == "" && key == "":
		return false, nil
	case cert == "" || key == "":
		return false, errors.New("-tls-cert and -tls-key must be set together")
	}
	for _, file := range []string{cert, key} {
		if _, err := os.Stat(file); err != nil {
			return false, fmt.Errorf("tls file: %w", err)
		}
	}
	return true, nil
}

// serveScheme is the URL scheme for the startup log line.
func serveScheme(useTLS bool) string {
	if useTLS {
		return "https"
	}
	return "http"
}

// webuiRoot resolves the built UI root: explicit flag wins, otherwise
// <exe dir>/webui (the build step copies webui/ next to the binary).
func webuiRoot(flagValue string) string {
	if flagValue != "" {
		return flagValue
	}
	exe, err := os.Executable()
	if err != nil {
		return "webui"
	}
	return filepath.Join(filepath.Dir(exe), "webui")
}
