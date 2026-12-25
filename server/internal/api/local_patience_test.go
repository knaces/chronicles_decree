package api

import (
	"net/http"
	"testing"
	"time"
)

func TestLocalGenerationCallsWaitLonger(t *testing.T) {
	c := NewClient(Options{})
	for _, tc := range []struct {
		method, url string
		want        time.Duration
	}{
		{http.MethodPost, "http://127.0.0.1:5001/v1/chat/completions", localSilence},
		{http.MethodPost, "http://192.168.1.20:8080/v1/chat/completions", localSilence},
		{http.MethodPost, "http://100.90.1.2:8080/v1", localSilence},
		{http.MethodPost, "http://[::1]:8080/v1", localSilence},
		{http.MethodPost, "http://gpu-box:8080/v1", localSilence},
		{http.MethodPost, "http://host.docker.internal:8080/v1", localSilence},
		{http.MethodGet, "http://127.0.0.1:5001/v1/models", DefaultIdleTimeout},
		{http.MethodPost, "https://api.example.com/v1/chat/completions", DefaultIdleTimeout},
		{http.MethodPost, "http://8.8.8.8/v1", DefaultIdleTimeout},
	} {
		req, err := http.NewRequest(tc.method, tc.url, nil)
		if err != nil {
			t.Fatal(err)
		}
		if got := c.idleTimeout(&http.Response{Request: req}); got != tc.want {
			t.Errorf("%s %s waits %s, want %s", tc.method, tc.url, got, tc.want)
		}
	}
	if c := NewClient(Options{IdleTimeout: time.Second}); c.local != nil {
		t.Error("explicit bounds apply to every host")
	}
}
