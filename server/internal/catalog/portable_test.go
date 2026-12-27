package catalog_test

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/quickreply"
	"chronicles-decree/server/internal/secrets"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

type portableSpace struct {
	catalog *catalog.Service
	quick   *quickreply.Manager
	prov    *provider.Manager
	sec     *secrets.Manager
}

func newPortableSpace(t *testing.T) portableSpace {
	t.Helper()
	dir := t.TempDir()
	db, err := storage.Open(context.Background(), filepath.Join(dir, "profile.db"), storage.Profile)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	sec, err := secrets.New(db, filepath.Join(dir, "key"), nil)
	if err != nil {
		t.Fatal(err)
	}
	prov := provider.New(db, sec, nil, nil, nil, nil)
	quick := quickreply.New(db, nil, quickreply.Hooks{})
	svc, err := catalog.New(catalog.Deps{
		DB:           db,
		Universes:    universe.New(db, nil, universe.Hooks{}),
		Characters:   character.New(db, nil, character.Hooks{}),
		Lorebooks:    lorebook.New(db, nil, lorebook.Hooks{}),
		Promptbook:   promptbook.New(db, nil, promptbook.Hooks{}),
		QuickReplies: quick,
		Providers:    prov,
		DefaultsRoot: dir,
	})
	if err != nil {
		t.Fatal(err)
	}
	return portableSpace{catalog: svc, quick: quick, prov: prov, sec: sec}
}

func importOne(t *testing.T, s portableSpace, b bundle.JSONBundle, mode library.Mode) catalog.ImportResult {
	t.Helper()
	res, err := s.catalog.ImportBundle(context.Background(), b, mode, catalog.Source{})
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func TestQuickReplyBundleRoundTrip(t *testing.T) {
	ctx := context.Background()
	source, target := newPortableSpace(t), newPortableSpace(t)
	entry, err := source.quick.Create(ctx, quickreply.Input{Name: "Greet", Text: "hello", Shortcut: "/hi"})
	if err != nil {
		t.Fatal(err)
	}
	out, _, err := source.catalog.ExportJSON(ctx, bundle.KindQuickReply, entry.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := target.quick.Create(ctx, quickreply.Input{Name: "Other", Text: "x", Shortcut: "/hi"}); err != nil {
		t.Fatal(err)
	}
	res := importOne(t, target, out, library.ModeSkip)
	if res.Tally.Added != 1 || len(res.Unresolved) != 1 {
		t.Fatalf("first import = %+v", res)
	}
	if res = importOne(t, target, out, library.ModeSkip); res.Tally.Duplicate != 1 {
		t.Fatalf("second import = %+v", res)
	}
}

func TestConnectionBundleKeepsSecretsLocal(t *testing.T) {
	ctx := context.Background()
	source, target := newPortableSpace(t), newPortableSpace(t)
	if _, err := source.sec.Set(ctx, "main", "sk-supersecretvalue123456", ""); err != nil {
		t.Fatal(err)
	}
	apiRow, err := source.prov.CreateAPI(ctx, provider.APIInput{
		Name: "api", Protocol: "openai", BaseURL: "https://example.test/v1", EndpointMode: "api",
		AuthMode: "bearer", SecretName: "main",
		ExtraHeaders: map[string]string{"X-Api-Key": "sk-headersecret123456", "X-Title": "app"},
	})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := source.prov.CreateConnection(ctx, provider.ConnectionInput{
		Name: "main", Type: "chat", APIID: apiRow.ID, Model: "m", ContextSize: 8000,
		Options: json.RawMessage(`{"max_tokens":100,"extra_params":{"api_key":"sk-paramsecret123456"}}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	out, _, err := source.catalog.ExportJSON(ctx, bundle.KindConnection, conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if body := string(out.Items[0]); strings.Contains(body, "secretvalue") || strings.Contains(body, "headersecret") ||
		strings.Contains(body, "paramsecret") || !strings.Contains(body, `"secret_name":"main"`) {
		t.Fatalf("export = %s", body)
	}
	res := importOne(t, target, out, library.ModeSkip)
	if res.Tally.Added != 1 || len(res.Unresolved) != 3 {
		t.Fatalf("import = %+v", res)
	}
	apis, err := target.prov.ListAPIs(ctx)
	if err != nil || len(apis) != 1 || apis[0].SecretName != "" || apis[0].ExtraHeaders["X-Title"] != "app" {
		t.Fatalf("apis = %+v, %v", apis, err)
	}
	if res = importOne(t, target, out, library.ModeSkip); res.Tally.Duplicate != 1 {
		t.Fatalf("reimport = %+v", res)
	}
	if res = importOne(t, source, out, library.ModeSkip); res.Tally.Duplicate != 1 {
		t.Fatalf("self import = %+v", res)
	}
}
