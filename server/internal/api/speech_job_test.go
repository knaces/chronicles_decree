package api

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// NanoGPT answers ElevenLabs speech with a ticket instead of sound.
func TestSpeechTicketIsWaitedFor(t *testing.T) {
	pause := speechJobPause
	speechJobPause = time.Millisecond
	defer func() { speechJobPause = pause }()
	asked := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path != "/api/tts/status" {
			_, _ = io.WriteString(w, `{"status":"pending","runId":"run-1","cost":0.004998,"paymentSource":"USD","isApiRequest":true}`)
			return
		}
		q := r.URL.Query()
		if q.Get("runId") != "run-1" || q.Get("model") != "m" || q.Get("cost") != "0.004998" || q.Get("isApiRequest") != "true" {
			t.Errorf("status query = %s", r.URL.RawQuery)
		}
		if asked++; asked == 1 {
			_, _ = io.WriteString(w, `{"status":"pending"}`)
			return
		}
		_, _ = io.WriteString(w, `{"status":"completed","audioUrl":"https://example.com/a.mp3"}`)
	}))
	defer srv.Close()
	protocol := &openAIProtocol{kind: openAINanoGPT}
	got, err := NewClient(Options{}).GenerateSpeech(context.Background(), protocol, Endpoint{Mode: "api", BaseURL: srv.URL}, Auth{}, nil,
		&Request{Kind: "speech", Model: "m"})
	if err != nil || got.URL != "https://example.com/a.mp3" || got.ResponseID != "run-1" {
		t.Fatalf("speech = %+v, err %v", got, err)
	}
}
