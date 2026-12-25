package compressor

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func simulate(t *testing.T, texts []string, h http.HandlerFunc, dur time.Duration) (calls map[string]int, logs *runnerLog) {
	calls = map[string]int{}
	logs = &runnerLog{}
	done := map[string]bool{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req llmRequest
		json.NewDecoder(r.Body).Decode(&req)
		calls[req.Text]++
		r.Header.Set("X-Text", req.Text)
		h(w, r)
	}))
	defer srv.Close()
	now := time.Unix(1700000000, 0)
	cfg := enabledCfg()
	cfg.Endpoint = srv.URL
	cfg.MaxPerScan = 4
	var r *Runner
	// same selection and error handling as ScanCompression
	scan := func(ctx context.Context, cfg Config, p Provider) error {
		n := 0
		for _, tx := range texts {
			if done[tx] || r.Skip(cfg)(tx) {
				continue
			}
			if n++; n > cfg.MaxPerScan {
				break
			}
			_, err := p.Compress(ctx, tx, cfg.Rate)
			if errors.Is(err, ErrUnavailable) {
				return nil
			}
			if err == nil {
				done[tx] = true
			} else {
				logs.logf("turn: %v", err)
			}
		}
		return nil
	}
	r = NewRunner(func(context.Context) (Config, error) { return cfg, nil }, sidecarUp, scan, func() time.Time { return now }, logs.logf)
	for e := time.Duration(0); e < dur; e += 30 * time.Second {
		r.tick(context.Background())
		now = now.Add(30 * time.Second)
	}
	return
}

func TestLoadFailureBacksOff(t *testing.T) {
	loads, state := 0, 0
	_, logs := simulate(t, []string{"a", "b"}, func(w http.ResponseWriter, r *http.Request) {
		// models.ts: first request starts a load (503); once it failed the next reports it (500)
		if state == 0 {
			state = 1
			loads++
			w.WriteHeader(503)
			io.WriteString(w, `{"error":"loading model x"}`)
			return
		}
		state = 0
		w.WriteHeader(500)
		io.WriteString(w, `{"error":"loading x failed: fetch failed"}`)
	}, time.Hour)
	if loads > 15 || len(logs.lines) > 15 {
		t.Fatalf("model load attempts in one hour: %d, log lines %d", loads, len(logs.lines))
	}
}

func TestFailingTextsDoNotStarveOthers(t *testing.T) {
	calls, _ := simulate(t, []string{"p1", "p2", "p3", "good"}, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Text") != "good" {
			io.WriteString(w, `{"text":""}`)
			return
		}
		io.WriteString(w, `{"text":"ok"}`)
	}, 24*time.Hour)
	if calls["good"] == 0 {
		t.Fatalf("in 24h the good row was never offered: %v", calls)
	}
}

func TestOutputNotShorterIsDeferred(t *testing.T) {
	calls, _ := simulate(t, []string{"same"}, func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, `{"text":"same"}`) }, time.Hour)
	if calls["same"] > 4 {
		t.Fatalf("a text that cannot shrink was sent %d times in an hour", calls["same"])
	}
}

func TestExpandNegationsCannot(t *testing.T) {
	if got := expandNegations("Mira cannot open it. CANNOT, Cannot."); got != "Mira can not open it. CAN NOT, Can not." {
		t.Fatal(got)
	}
}
