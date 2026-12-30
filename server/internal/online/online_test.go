package online

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func names(f OnlineFile) (out []string) {
	for _, m := range f.Models {
		out = append(out, m.Name)
	}
	return out
}

// The shipped file is the one other copies are compared with, so it must parse
// whole and say enough.
func TestShippedFile(t *testing.T) {
	dir := filepath.Join("..", "..", "defaults")
	raw, err := os.ReadFile(filepath.Join(dir, FileName))
	if err != nil {
		t.Fatal(err)
	}
	file, err := parse(raw)
	if err != nil || file.Updated == "" || len(file.Models) == 0 {
		t.Fatalf("file = %+v, %v", file, err)
	}
	for _, m := range file.Models {
		if (m.Where != "local" && m.Where != "provider") || m.Note == "" || m.Where == "local" && (m.Size == "" || m.Link == "") {
			t.Errorf("model says too little: %+v", m)
		}
		for _, job := range m.For {
			if job != "reword" && job != "summary" && job != "music" {
				t.Errorf("%s: unknown job %q", m.Name, job)
			}
		}
	}
}

func TestCurrent(t *testing.T) {
	defaults, data := t.TempDir(), t.TempDir()
	ship := func(text string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(defaults, FileName), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	ship(`{"version":1,"updated":"2026-01-01","models":[{"name":"Shipped","for":["reword"]}]}`)
	var calls atomic.Int32
	var answer atomic.Value
	answer.Store(`not json`)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		_, _ = w.Write([]byte(answer.Load().(string)))
	}))
	defer server.Close()
	now := time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }
	s := New(data, defaults, server.URL, server.Client(), clock)
	expect := func(want string, wantCalls int32) {
		t.Helper()
		if got := names(s.Current()); len(got) != 1 || got[0] != want {
			t.Fatalf("models = %v, want %s", got, want)
		}
		s.wait.Wait()
		if calls.Load() != wantCalls {
			t.Fatalf("calls = %d, want %d", calls.Load(), wantCalls)
		}
	}
	expect("Shipped", 1) // a bad download changes nothing
	expect("Shipped", 1) // and is not repeated at once
	answer.Store(`{"version":1,"updated":"2026-01-20","later":{"x":1},"models":[
		{"name":"Online","for":["reword"],"link":"javascript:alert(1)","new":true},{"name":""}]}`)
	now = now.Add(retryAfter)
	expect("Shipped", 2) // the answer does not wait for the download
	expect("Online", 2)
	if link := s.Current().Models[0].Link; link != "" {
		t.Fatalf("link = %q", link)
	}

	s = New(data, defaults, server.URL, server.Client(), clock)
	expect("Online", 2) // kept over a restart
	answer.Store(`{"version":2,"updated":"2027-01-01","models":[{"name":"Future","for":["reword"]}]}`)
	now = now.Add(keepFor)
	expect("Online", 3)
	expect("Online", 3) // a format it does not know is left alone

	ship(`{"version":1,"updated":"2026-03-01","models":[{"name":"Updated app","for":["reword"]}]}`)
	s = New(data, defaults, "", nil, clock)
	expect("Updated app", 3) // a newer shipped file wins, and no source means offline
}
