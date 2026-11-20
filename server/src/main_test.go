package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestTLSEnabled(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	cert := filepath.Join(dir, "cert.pem")
	key := filepath.Join(dir, "key.pem")
	for _, file := range []string{cert, key} {
		if err := os.WriteFile(file, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	if enabled, err := tlsEnabled("", " "); enabled || err != nil {
		t.Fatalf("empty config = %v, %v", enabled, err)
	}
	if _, err := tlsEnabled(cert, ""); err == nil {
		t.Fatal("cert without key must be an error")
	}
	if _, err := tlsEnabled("", key); err == nil {
		t.Fatal("key without cert must be an error")
	}
	if _, err := tlsEnabled(filepath.Join(dir, "missing.pem"), key); err == nil {
		t.Fatal("missing cert file must be an error")
	}
	if enabled, err := tlsEnabled(cert, key); !enabled || err != nil {
		t.Fatalf("valid config = %v, %v", enabled, err)
	}
	if got := serveScheme(true); got != "https" {
		t.Fatalf("tls scheme = %q", got)
	}
	if got := serveScheme(false); got != "http" {
		t.Fatalf("plain scheme = %q", got)
	}
}
