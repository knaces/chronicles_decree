package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/httpapi"
	"chronicles-decree/server/src/lorebookmgr"
	"chronicles-decree/server/src/promptbook"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/secrets"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/universe"
	"chronicles-decree/server/src/user"
)

func main() {
	log.SetFlags(log.LstdFlags | log.Lmsgprefix)
	log.SetPrefix("[chronicles] ")

	var (
		listenAddr   = flag.String("listen", "127.0.0.1:8080", "HTTP listen address")
		dataDir      = flag.String("data", "data", "directory holding App_Core.db and Chat_[ID].db files")
		univRoot     = flag.String("universe-root", "", "root of universe template folders (default: <exe dir>/templates/universe)")
		webuiDir     = flag.String("webui-root", "", "root of the built webui (default: <exe dir>/webui)")
		defaultsPath = flag.String("defaults", "", "path to defaults.json (default: <exe dir>/templates/defaults.json)")
	)
	flag.Parse()

	// Consolidated defaults: base prompts + bootstrap app values. The
	// explicit -listen flag wins; otherwise app.listen/app.port apply.
	dPath := *defaultsPath
	if dPath == "" {
		dPath = defaults.Path()
	}
	appDefaults, err := defaults.Load(dPath)
	if err != nil {
		log.Printf("defaults: %v (using built-in fallbacks)", err)
	}
	listenSet := false
	flag.Visit(func(f *flag.Flag) {
		if f.Name == "listen" {
			listenSet = true
		}
	})
	if !listenSet {
		*listenAddr = net.JoinHostPort(appDefaults.App.Listen, strconv.Itoa(appDefaults.App.Port))
	}

	// Bootstrap config split (see AGENTS.md): flags carry only what is
	// needed before App_Core.db opens; everything else lives in the DB.
	store, err := storage.Open(*dataDir)
	if err != nil {
		log.Fatalf("open storage: %v", err)
	}

	// Universe templates: read/ingest only; a missing root boots empty.
	universes := universe.New(*univRoot)
	if err := universes.Load(); err != nil {
		log.Printf("universe templates loaded with errors: %v", err)
	}

	// User layer: single local profile (identity + attachment slot).
	users := user.New(store)

	// Secrets: AES-256-GCM with a master key file in the data dir.
	secretsMgr, err := secrets.New(store, filepath.Join(*dataDir, "secret.key"))
	if err != nil {
		log.Fatalf("secrets: %v", err)
	}

	// ScrollCache Engine: read-only window tracker per session.
	apis := api.New(store)
	apis.SecretChecker = secretsMgr
	secretsMgr.References = apis
	promptbooks := promptbook.New(store)
	characters := character.New(store)
	scrollEngine := scroll.New(store, universes, apis, users, promptbooks, characters)
	lorebookManager := lorebookmgr.New(store, universes)
	scrollEngine.SetLorebooks(lorebookManager)
	chats := chat.New(store, universes, apis, scrollEngine)
	chats.SetDefaults(appDefaults.User)
	client := api.NewClient()
	chats.SetReplyDeps(client, secretsMgr)
	chats.SetCharacterDeps(characters, users)
	if n, err := chats.RecoverInterruptedImages(context.Background()); err != nil {
		log.Printf("recover interrupted images: %v", err)
	} else if n > 0 {
		log.Printf("marked %d interrupted images as failed", n)
	}

	mux := http.NewServeMux()
	deps := httpapi.Deps{
		Store: store, Universes: universes, Chats: chats,
		APIs: apis, Secrets: secretsMgr, Users: users,
		Promptbook: promptbooks, Characters: characters, Client: client,
		Defaults: appDefaults, Lorebooks: lorebookManager,
	}
	if err := deps.Validate(); err != nil {
		log.Fatalf("%v", err)
	}
	httpapi.Mount(mux, deps)
	httpapi.MountStatic(mux, webuiRoot(*webuiDir))

	srv := &http.Server{
		Addr:              *listenAddr,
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

	log.Printf("listening on http://%s (data dir: %s)", *listenAddr, *dataDir)
	serveErr := srv.ListenAndServe()
	if serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
		log.Printf("serve: %v", serveErr)
	}

	// Stop timers/jobs before closing storage; in-flight requests have
	// already drained via srv.Shutdown.
	closeCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	chats.Close(closeCtx)
	if err := store.Close(); err != nil {
		log.Printf("storage close: %v", err)
	}
	if serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
		os.Exit(1)
	}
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
