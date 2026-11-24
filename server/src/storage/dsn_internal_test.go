package storage

import (
	"net/url"
	"strings"
	"testing"
)

// TestSQLiteDSNPragmas pins A-15: the project pragmas ride on the DSN so every
// pooled connection gets them, not just the first one.
func TestSQLiteDSNPragmas(t *testing.T) {
	t.Parallel()
	opts, err := normalizeOptions(Options{
		BusyTimeoutMS: 4321,
		CacheSizeKiB:  2048,
		MmapSizeMB:    32,
		Synchronous:   "full",
	})
	if err != nil {
		t.Fatalf("normalizeOptions: %v", err)
	}
	dsn := sqliteDSN("demo.db", opts)
	parts := strings.SplitN(dsn, "?", 2)
	if len(parts) != 2 || parts[0] != "demo.db" {
		t.Fatalf("dsn = %q", dsn)
	}
	q, err := url.ParseQuery(parts[1])
	if err != nil {
		t.Fatalf("parse dsn query: %v", err)
	}
	joined := strings.Join(q["_pragma"], ";")
	for _, want := range []string{
		"busy_timeout(4321)",
		"foreign_keys(1)",
		"synchronous(FULL)",
		"cache_size(-2048)",
		"temp_store(MEMORY)",
		"mmap_size(33554432)",
		"journal_mode(WAL)",
	} {
		if !strings.Contains(joined, want) {
			t.Fatalf("pragmas %q missing %q", joined, want)
		}
	}
}
