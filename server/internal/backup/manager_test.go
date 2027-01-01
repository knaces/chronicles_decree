package backup

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

func testClock() time.Time {
	return time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
}

func newTestManager(dataDir string, systemDB *storage.DB, profiles ProfileSnapshotter, opts Options) *Manager {
	if opts.Clock == nil {
		fixed := testClock()
		opts.Clock = func() time.Time { return fixed }
	}
	return New(dataDir, systemDB, profiles, opts)
}

type fixture struct {
	dataDir  string
	systemDB *storage.DB
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	ctx := context.Background()
	dataDir := t.TempDir()
	sys, err := storage.Open(ctx, filepath.Join(dataDir, systemFile), storage.System)
	if err != nil {
		t.Fatalf("open system db: %v", err)
	}
	t.Cleanup(func() { _ = sys.Close() })
	if err := sys.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES ('backup_test','"live"',1,1,1)`)
		return err
	}); err != nil {
		t.Fatalf("write system config: %v", err)
	}

	userDir := filepath.Join(dataDir, "users", "acct1")
	if err := os.MkdirAll(userDir, 0o755); err != nil {
		t.Fatalf("mkdir user: %v", err)
	}
	pdb, err := storage.Open(ctx, filepath.Join(userDir, "profile.db"), storage.Profile)
	if err != nil {
		t.Fatalf("open profile db: %v", err)
	}
	if err := pdb.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO seed_marker (catalog_hash, skipped_at) VALUES ('fixture', 1)`)
		return err
	}); err != nil {
		t.Fatalf("write profile db: %v", err)
	}
	if err := pdb.Close(); err != nil {
		t.Fatalf("close profile db: %v", err)
	}
	if err := os.WriteFile(filepath.Join(userDir, "secret.key"), []byte("fixture-secret-key"), 0o600); err != nil {
		t.Fatalf("write secret key: %v", err)
	}
	chatsDir := filepath.Join(userDir, "chats")
	if err := os.MkdirAll(chatsDir, 0o755); err != nil {
		t.Fatalf("mkdir chats: %v", err)
	}
	cdb, err := storage.Open(ctx, filepath.Join(chatsDir, "Chat_1.db"), storage.Chat)
	if err != nil {
		t.Fatalf("open chat db: %v", err)
	}
	if err := cdb.Close(); err != nil {
		t.Fatalf("close chat db: %v", err)
	}
	shared := filepath.Join(dataDir, "shared")
	if err := os.MkdirAll(shared, 0o755); err != nil {
		t.Fatalf("mkdir shared: %v", err)
	}
	if err := os.WriteFile(filepath.Join(shared, "note.txt"), []byte("original"), 0o644); err != nil {
		t.Fatalf("write note: %v", err)
	}
	return &fixture{dataDir: dataDir, systemDB: sys}
}

func hashBytes(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func manifestPaths(manifest Manifest) []string {
	out := make([]string, len(manifest.Files))
	for i, entry := range manifest.Files {
		out[i] = entry.Path
	}
	return out
}

func containsPath(manifest Manifest, p string) bool {
	for _, entry := range manifest.Files {
		if entry.Path == p {
			return true
		}
	}
	return false
}

func entryOf(t *testing.T, manifest Manifest, p string) FileEntry {
	t.Helper()
	for _, entry := range manifest.Files {
		if entry.Path == p {
			return entry
		}
	}
	t.Fatalf("manifest has no entry %q", p)
	return FileEntry{}
}

func mutateManifest(t *testing.T, dir string, fn func(*Manifest)) {
	t.Helper()
	path := filepath.Join(dir, manifestName)
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read manifest raw: %v", err)
	}
	var manifest Manifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		t.Fatalf("unmarshal manifest raw: %v", err)
	}
	fn(&manifest)
	if err := writeManifest(dir, manifest); err != nil {
		t.Fatalf("writeManifest: %v", err)
	}
}

func refreshManifestEntry(t *testing.T, dir, rel string) {
	t.Helper()
	size, sum, err := hashFile(filepath.Join(dir, filepath.FromSlash(rel)))
	if err != nil {
		t.Fatalf("hash %s: %v", rel, err)
	}
	manifest, err := readManifest(dir)
	if err != nil {
		t.Fatalf("readManifest: %v", err)
	}
	found := false
	for i := range manifest.Files {
		if manifest.Files[i].Path == rel {
			manifest.Files[i].Size = size
			manifest.Files[i].SHA256 = sum
			found = true
		}
	}
	if !found {
		t.Fatalf("manifest has no entry %q", rel)
	}
	if err := writeManifest(dir, manifest); err != nil {
		t.Fatalf("writeManifest: %v", err)
	}
}

func addManifestEntry(t *testing.T, dir, rel string, data []byte) {
	t.Helper()
	full := filepath.Join(dir, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		t.Fatalf("mkdir for %s: %v", rel, err)
	}
	if err := os.WriteFile(full, data, 0o644); err != nil {
		t.Fatalf("write %s: %v", rel, err)
	}
	manifest, err := readManifest(dir)
	if err != nil {
		t.Fatalf("readManifest: %v", err)
	}
	manifest.Files = append(manifest.Files, FileEntry{Path: rel, Size: int64(len(data)), SHA256: hashBytes(data)})
	sort.Slice(manifest.Files, func(i, j int) bool { return manifest.Files[i].Path < manifest.Files[j].Path })
	if err := writeManifest(dir, manifest); err != nil {
		t.Fatalf("writeManifest: %v", err)
	}
}

func upgradeBackupSystemSchema(t *testing.T, dir string, version int64) {
	t.Helper()
	ctx := context.Background()
	path := filepath.Join(dir, systemFile)
	db, err := storage.Open(ctx, path, storage.System)
	if err != nil {
		t.Fatalf("open backup system db: %v", err)
	}
	if err := db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO schema_migration (version, applied_at) VALUES (?, ?)`, version, 1)
		return err
	}); err != nil {
		_ = db.Close()
		t.Fatalf("insert newer schema version: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("close backup system db: %v", err)
	}
	_ = os.Remove(path + "-wal")
	_ = os.Remove(path + "-shm")
	refreshManifestEntry(t, dir, systemFile)
}

func readSystemConfigValue(t *testing.T, dbPath, key string) (string, bool) {
	t.Helper()
	ctx := context.Background()
	db, err := storage.Open(ctx, dbPath, storage.System)
	if err != nil {
		t.Fatalf("open system db %s: %v", dbPath, err)
	}
	defer db.Close()
	var value string
	err = db.Read(ctx, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT value_json FROM system_config WHERE key = ?`, key).Scan(&value)
	})
	if errors.Is(err, storage.ErrNoRows) {
		return "", false
	}
	if err != nil {
		t.Fatalf("read system_config: %v", err)
	}
	return value, true
}

func profileHasSeedMarker(t *testing.T, dbPath, hash string) bool {
	t.Helper()
	ctx := context.Background()
	db, err := storage.Open(ctx, dbPath, storage.Profile)
	if err != nil {
		t.Fatalf("open profile db %s: %v", dbPath, err)
	}
	defer db.Close()
	var count int
	if err := db.Read(ctx, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT COUNT(*) FROM seed_marker WHERE catalog_hash = ?`, hash).Scan(&count)
	}); err != nil {
		t.Fatalf("read seed_marker: %v", err)
	}
	return count == 1
}

func TestCreateListGetDeleteNamesCollisionsManifest(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	now := testClock()
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{
		AppVersion: "test-1.0",
		Clock:      func() time.Time { return now },
	})

	b1, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create 1: %v", err)
	}
	if b1.Name != "20260102-030405" {
		t.Fatalf("b1.Name = %q", b1.Name)
	}
	if b1.CreatedAt != testClock().UnixMilli() {
		t.Fatalf("b1.CreatedAt = %d, want %d", b1.CreatedAt, testClock().UnixMilli())
	}
	b2, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create 2: %v", err)
	}
	if b2.Name != "20260102-030405-2" {
		t.Fatalf("b2.Name = %q, want collision suffix", b2.Name)
	}
	now = now.Add(time.Second)
	b3, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create 3: %v", err)
	}
	if b3.Name != "20260102-030406" {
		t.Fatalf("b3.Name = %q", b3.Name)
	}

	list, err := m.List()
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(list) != 3 {
		t.Fatalf("List len = %d, want 3", len(list))
	}
	if list[0].Name != b3.Name || list[1].Name != b2.Name || list[2].Name != b1.Name {
		t.Fatalf("List order = %q, %q, %q", list[0].Name, list[1].Name, list[2].Name)
	}

	summary, manifest, err := m.Get(b1.Name)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if summary.Name != b1.Name || summary.Files != len(manifest.Files) || summary.Files == 0 {
		t.Fatalf("summary = %+v manifest files=%d", summary, len(manifest.Files))
	}
	if manifest.Format != Format || manifest.Version != Version {
		t.Fatalf("manifest format/version = %q/%d", manifest.Format, manifest.Version)
	}
	if manifest.CreatedAt != testClock().UnixMilli() || manifest.AppVersion != "test-1.0" {
		t.Fatalf("manifest created/appversion = %d/%q", manifest.CreatedAt, manifest.AppVersion)
	}
	for i := 1; i < len(manifest.Files); i++ {
		if manifest.Files[i-1].Path >= manifest.Files[i].Path {
			t.Fatalf("manifest files not strictly sorted: %q then %q", manifest.Files[i-1].Path, manifest.Files[i].Path)
		}
	}
	for _, want := range []string{
		"App_Core.db",
		"shared/note.txt",
		"users/acct1/profile.db",
		"users/acct1/secret.key",
		"users/acct1/chats/Chat_1.db",
	} {
		if !containsPath(manifest, want) {
			t.Fatalf("manifest missing %q: %v", want, manifestPaths(manifest))
		}
	}
	var total int64
	for _, entry := range manifest.Files {
		p := filepath.Join(m.Root(), b1.Name, filepath.FromSlash(entry.Path))
		size, sum, err := hashFile(p)
		if err != nil {
			t.Fatalf("hash backup file %s: %v", entry.Path, err)
		}
		if size != entry.Size || sum != entry.SHA256 {
			t.Fatalf("manifest entry %s mismatch: manifest %d/%s actual %d/%s", entry.Path, entry.Size, entry.SHA256, size, sum)
		}
		total += size
	}
	if summary.Bytes != total {
		t.Fatalf("summary bytes = %d, want %d", summary.Bytes, total)
	}

	for _, bad := range []string{"", ".", "..", "../escape", `a\b`, ".hidden", "a/b", "a:b"} {
		if _, _, err := m.Get(bad); !errors.Is(err, ErrInvalidName) || !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("Get(%q) = %v, want ErrInvalidName validation", bad, err)
		}
		if err := m.Delete(bad); !errors.Is(err, ErrInvalidName) || !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("Delete(%q) = %v, want ErrInvalidName validation", bad, err)
		}
		if _, err := m.StageRestore(ctx, bad); !errors.Is(err, ErrInvalidName) || !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("StageRestore(%q) = %v, want ErrInvalidName validation", bad, err)
		}
	}
	if _, _, err := m.Get("20990101-000000"); !errors.Is(err, ErrNotFound) || !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Get(missing) = %v, want ErrNotFound", err)
	}
	if _, err := m.StageRestore(ctx, "20990101-000000"); !errors.Is(err, ErrNotFound) || !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("StageRestore(missing) = %v, want ErrNotFound", err)
	}

	if err := m.Delete(b1.Name); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, _, err := m.Get(b1.Name); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Get after delete = %v, want ErrNotFound", err)
	}
	if err := m.Delete(b1.Name); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Delete missing = %v, want ErrNotFound", err)
	}
}

func TestCreateExcludesArtifactsAndTempFiles(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{})
	decoys := []string{
		filepath.Join(f.dataDir, "backups", "decoy", "file.txt"),
		filepath.Join(f.dataDir, "cache", "cached.bin"),
		filepath.Join(f.dataDir, "restore.pending.json"),
		filepath.Join(f.dataDir, "restore.state.json"),
		filepath.Join(f.dataDir, "restore.failed.json"),
		filepath.Join(f.dataDir, ".restore-staging", "staged.txt"),
		filepath.Join(f.dataDir, ".restore-old-1", "old.txt"),
		filepath.Join(f.dataDir, "temp.tmp"),
		filepath.Join(f.dataDir, "shared", "nested.tmp"),
		filepath.Join(f.dataDir, "shared", "real.txt"),
	}
	for _, p := range decoys {
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatalf("mkdir for %s: %v", p, err)
		}
		if err := os.WriteFile(p, []byte("decoy"), 0o644); err != nil {
			t.Fatalf("write %s: %v", p, err)
		}
	}

	created, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	manifest, err := readManifest(filepath.Join(m.Root(), created.Name))
	if err != nil {
		t.Fatalf("readManifest: %v", err)
	}
	for _, p := range manifestPaths(manifest) {
		for _, forbidden := range []string{"backups/", "cache/", "restore.pending.json", "restore.state.json", "restore.failed.json", ".restore-"} {
			if strings.HasPrefix(p, forbidden) || p == forbidden {
				t.Fatalf("manifest included excluded path %q", p)
			}
		}
		if strings.HasSuffix(p, ".tmp") {
			t.Fatalf("manifest included temp path %q", p)
		}
		if p == "backups/decoy/file.txt" || p == "cache/cached.bin" {
			t.Fatalf("manifest included decoy %q", p)
		}
	}
	for _, want := range []string{"shared/real.txt", "shared/note.txt", "users/acct1/secret.key"} {
		if !containsPath(manifest, want) {
			t.Fatalf("manifest missing %q: %v", want, manifestPaths(manifest))
		}
	}
	// The snapshot tree itself must not contain sidecars or excluded decoys.
	err = filepath.WalkDir(filepath.Join(m.Root(), created.Name), func(p string, d os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() {
			return nil
		}
		name := d.Name()
		if strings.HasSuffix(name, "-wal") || strings.HasSuffix(name, "-shm") {
			return errors.New("snapshot contains sidecar " + name)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("snapshot tree check: %v", err)
	}
}

type failingProfiles struct {
	err error
}

func (f failingProfiles) SnapshotProfile(ctx context.Context, accountID, destPath string) error {
	return f.err
}

func TestCreateCleansUpPartialOnFailure(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	boom := errors.New("profile snapshot failed")
	m := newTestManager(f.dataDir, f.systemDB, failingProfiles{err: boom}, Options{})
	if _, err := m.Create(ctx); err == nil || !errors.Is(err, boom) {
		t.Fatalf("Create = %v, want wrapped failure", err)
	}
	entries, err := os.ReadDir(m.Root())
	if err != nil {
		t.Fatalf("read backups root: %v", err)
	}
	if len(entries) != 0 {
		names := make([]string, 0, len(entries))
		for _, e := range entries {
			names = append(names, e.Name())
		}
		t.Fatalf("partial backup left behind: %v", names)
	}
}

type recordingProfiles struct {
	accounts []string
	dests    []string
	content  []byte
}

func (r *recordingProfiles) SnapshotProfile(ctx context.Context, accountID, destPath string) error {
	r.accounts = append(r.accounts, accountID)
	r.dests = append(r.dests, destPath)
	return os.WriteFile(destPath, r.content, 0o600)
}

type dbProfileSnapshotter map[string]*storage.DB

func (s dbProfileSnapshotter) SnapshotProfile(ctx context.Context, accountID, destPath string) error {
	db := s[accountID]
	if db == nil {
		return errors.New("no open profile db for " + accountID)
	}
	return db.SnapshotTo(ctx, destPath)
}

// databaseBytes is the file of a new, closed database.
func databaseBytes(t *testing.T, tier storage.Tier) []byte {
	t.Helper()
	file := filepath.Join(t.TempDir(), "new.db")
	db, err := storage.Open(context.Background(), file, tier)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestCreateProfileSnapshotterAndChatHook(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	profileBytes, chatBytes := databaseBytes(t, storage.Profile), databaseBytes(t, storage.Chat)
	profiles := &recordingProfiles{content: profileBytes}
	var chatAccount, chatPath, chatDest string
	var chatCalled bool
	chatHook := func(ctx context.Context, accountID, liveChatPath, destPath string) error {
		chatCalled = true
		chatAccount = accountID
		chatPath = liveChatPath
		chatDest = destPath
		return os.WriteFile(destPath, chatBytes, 0o644)
	}
	m := newTestManager(f.dataDir, f.systemDB, profiles, Options{ChatSnapshot: chatHook})
	created, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if len(profiles.accounts) != 1 || profiles.accounts[0] != "acct1" {
		t.Fatalf("profile snapshot calls = %v", profiles.accounts)
	}
	if filepath.Base(profiles.dests[0]) != "profile.db" || filepath.Base(filepath.Dir(profiles.dests[0])) != "acct1" {
		t.Fatalf("profile snapshot dest = %q", profiles.dests[0])
	}
	if !chatCalled || chatAccount != "acct1" {
		t.Fatalf("chat hook called=%v account=%q", chatCalled, chatAccount)
	}
	if chatPath != filepath.Join(f.dataDir, "users", "acct1", "chats", "Chat_1.db") {
		t.Fatalf("chat hook live path = %q", chatPath)
	}
	if filepath.Base(chatDest) != "Chat_1.db" {
		t.Fatalf("chat hook dest = %q", chatDest)
	}
	_, manifest, err := m.Get(created.Name)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	profileEntry := entryOf(t, manifest, "users/acct1/profile.db")
	if profileEntry.SHA256 != hashBytes(profileBytes) {
		t.Fatalf("profile manifest hash = %s", profileEntry.SHA256)
	}
	chatEntry := entryOf(t, manifest, "users/acct1/chats/Chat_1.db")
	if chatEntry.SHA256 != hashBytes(chatBytes) {
		t.Fatalf("chat manifest hash = %s", chatEntry.SHA256)
	}
	backupDir := filepath.Join(m.Root(), created.Name)
	body, err := os.ReadFile(filepath.Join(backupDir, "users", "acct1", "profile.db"))
	if err != nil || !bytes.Equal(body, profileBytes) {
		t.Fatalf("snapshot profile content differs: %v", err)
	}
	body, err = os.ReadFile(filepath.Join(backupDir, "users", "acct1", "chats", "Chat_1.db"))
	if err != nil || !bytes.Equal(body, chatBytes) {
		t.Fatalf("snapshot chat content differs: %v", err)
	}
}

func TestCreateSnapshotReadableWithWAL(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	// The system DB handle stays open with committed WAL content.
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{})
	created, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	backupDir := filepath.Join(m.Root(), created.Name)
	value, ok := readSystemConfigValue(t, filepath.Join(backupDir, systemFile), "backup_test")
	if !ok || value != `"live"` {
		t.Fatalf("snapshot system value = %q ok=%v, want live", value, ok)
	}
	if !profileHasSeedMarker(t, filepath.Join(backupDir, "users", "acct1", "profile.db"), "fixture") {
		t.Fatal("snapshot profile missing fixture marker")
	}
	cdb, err := storage.Open(ctx, filepath.Join(backupDir, "users", "acct1", "chats", "Chat_1.db"), storage.Chat)
	if err != nil {
		t.Fatalf("open snapshot chat db: %v", err)
	}
	if err := cdb.Close(); err != nil {
		t.Fatalf("close snapshot chat db: %v", err)
	}
}

func TestCreateOpenProfileSnapshotTo(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	sys, err := storage.Open(ctx, filepath.Join(dataDir, systemFile), storage.System)
	if err != nil {
		t.Fatalf("open system db: %v", err)
	}
	t.Cleanup(func() { _ = sys.Close() })

	userDir := filepath.Join(dataDir, "users", "acct2")
	if err := os.MkdirAll(userDir, 0o755); err != nil {
		t.Fatalf("mkdir user: %v", err)
	}
	pdb, err := storage.Open(ctx, filepath.Join(userDir, "profile.db"), storage.Profile)
	if err != nil {
		t.Fatalf("open profile db: %v", err)
	}
	t.Cleanup(func() { _ = pdb.Close() })
	if err := pdb.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO seed_marker (catalog_hash, skipped_at) VALUES ('open-profile', 1)`)
		return err
	}); err != nil {
		t.Fatalf("write open profile: %v", err)
	}

	m := newTestManager(dataDir, sys, dbProfileSnapshotter{"acct2": pdb}, Options{})
	created, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	snapshot := filepath.Join(m.Root(), created.Name, "users", "acct2", "profile.db")
	if !profileHasSeedMarker(t, snapshot, "open-profile") {
		t.Fatal("snapshot profile missing open-profile marker")
	}
}

func TestCreateCorruptBackupSkipped(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{})
	valid, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	foreign := filepath.Join(m.Root(), "foreign")
	if err := os.MkdirAll(foreign, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(foreign, "manifest.json"), []byte("{not json"), 0o644); err != nil {
		t.Fatal(err)
	}
	broken := filepath.Join(m.Root(), "corrupt")
	if err := os.MkdirAll(broken, 0o755); err != nil {
		t.Fatal(err)
	}
	badManifest := `{"format":"other","version":1,"created_at":1,"files":[]}`
	if err := os.WriteFile(filepath.Join(broken, "manifest.json"), []byte(badManifest), 0o644); err != nil {
		t.Fatal(err)
	}
	empty := filepath.Join(m.Root(), "empty")
	if err := os.MkdirAll(empty, 0o755); err != nil {
		t.Fatal(err)
	}
	// Dot-prefixed temp directories are skipped as well.
	if err := os.MkdirAll(filepath.Join(m.Root(), ".creating-stale"), 0o755); err != nil {
		t.Fatal(err)
	}

	list, err := m.List()
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(list) != 1 || list[0].Name != valid.Name {
		t.Fatalf("List = %+v, want only %q", list, valid.Name)
	}
	if _, _, err := m.Get("foreign"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Get(foreign) = %v, want validation error", err)
	}
	if _, _, err := m.Get("empty"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Get(empty) = %v, want ErrNotFound", err)
	}
	if _, _, err := m.Get("corrupt"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Get(corrupt) = %v, want validation error", err)
	}
}

func TestSnapshotManifestJSON(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{AppVersion: "v"})
	created, err := m.Create(ctx)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	raw, err := os.ReadFile(filepath.Join(m.Root(), created.Name, manifestName))
	if err != nil {
		t.Fatalf("read manifest.json: %v", err)
	}
	var manifest Manifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		t.Fatalf("unmarshal manifest: %v", err)
	}
	if manifest.Format != "chronicles-decree-backup" || manifest.Version != Version {
		t.Fatalf("manifest header = %q/%d, want %q/%d", manifest.Format, manifest.Version, Format, Version)
	}
	if manifest.Files[0].Path != "App_Core.db" {
		t.Fatalf("first manifest entry = %q, want App_Core.db", manifest.Files[0].Path)
	}
}

// One damaged chat must not cost everything else its backup.
func TestCreateKeepsADamagedChatAsItIs(t *testing.T) {
	f := newFixture(t)
	junk := []byte(strings.Repeat("not a database ", 20))
	rel := filepath.Join("users", "acct1", "chats", "Chat_damaged.db")
	if err := os.WriteFile(filepath.Join(f.dataDir, rel), junk, 0o644); err != nil {
		t.Fatal(err)
	}
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{})
	created, err := m.Create(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(filepath.Join(m.Root(), created.Name, rel)); err != nil || string(got) != string(junk) {
		t.Errorf("damaged chat in the backup = %q, %v", got, err)
	}
}
