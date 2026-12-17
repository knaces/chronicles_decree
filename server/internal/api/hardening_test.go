package api_test

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/api"
)

func TestStalledBodyAndStreamTimeouts(t *testing.T) {
	t.Parallel()
	// A handler that writes headers and then stalls until the client cancels.
	stall := func(contentType string, writePrefix string) *httptest.Server {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", contentType)
			w.WriteHeader(http.StatusOK)
			if writePrefix != "" {
				_, _ = io.WriteString(w, writePrefix)
			}
			if flusher, ok := w.(http.Flusher); ok {
				flusher.Flush()
			}
			<-r.Context().Done()
		}))
		t.Cleanup(srv.Close)
		return srv
	}

	client := api.NewClient(api.Options{IdleTimeout: 60 * time.Millisecond, OverallTimeout: 2 * time.Second})
	openAI := protocolByName(t, api.ProtocolOpenAI)

	t.Run("non-stream chat stalled body", func(t *testing.T) {
		srv := stall("application/json", `{"choices":[`)
		start := time.Now()
		_, err := client.Chat(context.Background(), openAI, apiEndpoint(srv.URL), api.Auth{}, nil,
			&api.Request{Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}}, nil)
		var ue *api.UpstreamError
		if !errors.As(err, &ue) || ue.Type != "timeout" {
			t.Fatalf("err = %v (%+v), want timeout", err, ue)
		}
		if elapsed := time.Since(start); elapsed > time.Second {
			t.Fatalf("stalled body took %s", elapsed)
		}
	})

	t.Run("models list stalled body", func(t *testing.T) {
		srv := stall("application/json", `{"data":[`)
		start := time.Now()
		_, err := client.ListModels(context.Background(), openAI, apiEndpoint(srv.URL), api.Auth{}, nil)
		var ue *api.UpstreamError
		if !errors.As(err, &ue) || ue.Type != "timeout" {
			t.Fatalf("err = %v (%+v), want timeout", err, ue)
		}
		if elapsed := time.Since(start); elapsed > time.Second {
			t.Fatalf("stalled models took %s", elapsed)
		}
	})

	t.Run("health stalled body", func(t *testing.T) {
		srv := stall("application/json", `{"data":[`)
		start := time.Now()
		health := client.CheckHealth(context.Background(), openAI, apiEndpoint(srv.URL), api.Auth{}, nil)
		if health.OK || !health.Reachable || health.Error == "" || !strings.Contains(health.Error, "timed out") {
			t.Fatalf("health = %+v, want timeout error", health)
		}
		if elapsed := time.Since(start); elapsed > time.Second {
			t.Fatalf("stalled health took %s", elapsed)
		}
	})

	t.Run("image stalled body", func(t *testing.T) {
		srv := stall("application/json", `{"data":[`)
		start := time.Now()
		_, err := client.GenerateImage(context.Background(), openAI, apiEndpoint(srv.URL), api.Auth{}, nil,
			&api.Request{Kind: "images", Model: "m", Typed: map[string]any{"prompt": "p"}})
		var ue *api.UpstreamError
		if !errors.As(err, &ue) || ue.Type != "timeout" {
			t.Fatalf("err = %v (%+v), want timeout", err, ue)
		}
		if elapsed := time.Since(start); elapsed > time.Second {
			t.Fatalf("stalled image took %s", elapsed)
		}
	})

	t.Run("stream stalled after first event", func(t *testing.T) {
		srv := stall("text/event-stream", "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n")
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		stream, err := client.OpenChat(ctx, openAI, apiEndpoint(srv.URL), api.Auth{}, nil,
			&api.Request{Stream: true, Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}})
		if err != nil {
			t.Fatalf("OpenChat: %v", err)
		}
		defer func() { _ = stream.Close() }()
		ev, err := stream.Next(ctx)
		if err != nil || ev.Kind != "text" || ev.Text != "hi" {
			t.Fatalf("first Next = %+v err=%v", ev, err)
		}
		start := time.Now()
		_, err = stream.Next(ctx)
		var ue *api.UpstreamError
		if !errors.As(err, &ue) || ue.Type != "timeout" {
			t.Fatalf("stalled stream err = %v (%+v), want timeout", err, ue)
		}
		if elapsed := time.Since(start); elapsed > time.Second {
			t.Fatalf("stalled stream took %s", elapsed)
		}
	})

	t.Run("overall timeout bounds trickling body", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusOK)
			flusher, _ := w.(http.Flusher)
			for i := 0; i < 100; i++ {
				select {
				case <-r.Context().Done():
					return
				case <-time.After(25 * time.Millisecond):
					_, _ = io.WriteString(w, " ")
					if flusher != nil {
						flusher.Flush()
					}
				}
			}
		}))
		t.Cleanup(srv.Close)
		slow := api.NewClient(api.Options{IdleTimeout: time.Hour, OverallTimeout: 120 * time.Millisecond})
		start := time.Now()
		_, err := slow.ListModels(context.Background(), openAI, apiEndpoint(srv.URL), api.Auth{}, nil)
		var ue *api.UpstreamError
		if !errors.As(err, &ue) || ue.Type != "timeout" {
			t.Fatalf("trickle err = %v (%+v), want timeout", err, ue)
		}
		if elapsed := time.Since(start); elapsed > 2*time.Second {
			t.Fatalf("overall timeout took %s", elapsed)
		}
	})
}

func TestSSEPartialTCPChunksCRLFCommentOnlyAndOversized(t *testing.T) {
	t.Parallel()
	client := api.NewClient(api.Options{IdleTimeout: 2 * time.Second, OverallTimeout: 5 * time.Second})
	openAI := protocolByName(t, api.ProtocolOpenAI)

	t.Run("partial tcp chunks split frames", func(t *testing.T) {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = ln.Close() })
		go func() {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			defer conn.Close()
			reader := bufio.NewReader(conn)
			for {
				line, err := reader.ReadString('\n')
				if err != nil || line == "\r\n" || line == "\n" {
					break
				}
			}
			chunks := []string{
				"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
				"data: {\"choices\":[{\"delta\":{\"con",
				"tent\":\"Hel\"}}]}\n\n",
				"data: {\"choices\":[{\"delta\":{\"content\":\"lo\"}}]}\r\n\r\n",
				"data: [DONE]\n\n",
			}
			for _, chunk := range chunks {
				_, _ = conn.Write([]byte(chunk))
				time.Sleep(15 * time.Millisecond)
			}
		}()
		stream, err := client.OpenChat(context.Background(), openAI,
			api.Endpoint{Mode: "api", BaseURL: "http://" + ln.Addr().String()}, api.Auth{}, nil,
			&api.Request{Stream: true, Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}})
		if err != nil {
			t.Fatalf("OpenChat: %v", err)
		}
		defer func() { _ = stream.Close() }()
		var text strings.Builder
		for {
			ev, nerr := stream.Next(context.Background())
			if errors.Is(nerr, io.EOF) {
				break
			}
			if nerr != nil {
				t.Fatalf("Next: %v", nerr)
			}
			if ev.Kind == "text" {
				text.WriteString(ev.Text)
			}
			if ev.Kind == "done" {
				break
			}
		}
		if text.String() != "Hello" || stream.FinalText != "Hello" {
			t.Fatalf("text=%q final=%q", text.String(), stream.FinalText)
		}
	})

	t.Run("comment-only non-sse rejected", func(t *testing.T) {
		srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, ": keepalive\n\n: another\n\n")
		})
		_, err := client.OpenChat(context.Background(), openAI, apiEndpoint(srv.URL), api.Auth{}, nil,
			&api.Request{Stream: true, Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}})
		var ue *api.UpstreamError
		if !errors.As(err, &ue) || ue.Type != "non_sse" || !ue.Retryable() {
			t.Fatalf("err = %v (%+v), want non_sse", err, ue)
		}
	})

	t.Run("oversized line rejected as read error", func(t *testing.T) {
		srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "data: \""+strings.Repeat("a", 4*1024*1024+2048)+"\"\n\n")
		})
		_, err := client.Chat(context.Background(), openAI, apiEndpoint(srv.URL), api.Auth{}, nil,
			&api.Request{Stream: true, Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}}, nil)
		var ue *api.UpstreamError
		if !errors.As(err, &ue) || ue.Type != "read" || !ue.Retryable() {
			t.Fatalf("err = %v (%+v), want retryable read error", err, ue)
		}
	})

	t.Run("finish reasons surface and tool calls fail explicitly", func(t *testing.T) {
		finishSrv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"length\"}]}\n\n")
			_, _ = io.WriteString(w, "data: [DONE]\n\n")
		})
		full, err := client.Chat(context.Background(), openAI, apiEndpoint(finishSrv.URL), api.Auth{}, nil,
			&api.Request{Stream: true, Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}},
			func(ev api.StreamEvent) error {
				if ev.Kind == "done" && ev.FinishReason != "length" {
					t.Errorf("done finish_reason = %q, want length", ev.FinishReason)
				}
				return nil
			})
		if err != nil || full != "ok" {
			t.Fatalf("finish stream full=%q err=%v", full, err)
		}
		for _, body := range []string{
			"data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\ndata: [DONE]\n\n",
			"data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"id\":\"t1\"}]}}]}\n\ndata: [DONE]\n\n",
			"data: {\"choices\":[{\"delta\":{\"function_call\":{\"name\":\"f\"}}}]}\n\ndata: [DONE]\n\n",
		} {
			srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = io.WriteString(w, body)
			})
			_, err := client.OpenChat(context.Background(), openAI, apiEndpoint(srv.URL), api.Auth{}, nil,
				&api.Request{Stream: true, Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}})
			var ue *api.UpstreamError
			if !errors.As(err, &ue) || ue.Code != "tool_calls" || ue.Type != "unsupported" || ue.Retryable() {
				t.Fatalf("tool call stream err = %v (%+v)", err, ue)
			}
		}
		nonStream := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"","tool_calls":[{"id":"t1"}]},"finish_reason":"tool_calls"}]}`)
		})
		_, err = client.Chat(context.Background(), openAI, apiEndpoint(nonStream.URL), api.Auth{}, nil,
			&api.Request{Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}}, nil)
		var ue *api.UpstreamError
		if !errors.As(err, &ue) || ue.Code != "tool_calls" || ue.Type != "unsupported" {
			t.Fatalf("tool call non-stream err = %v (%+v)", err, ue)
		}
	})
}

func TestMalformed200ModelsAndHealth(t *testing.T) {
	t.Parallel()
	client := api.NewClient(api.Options{})
	openAI := protocolByName(t, api.ProtocolOpenAI)
	for _, body := range []string{">", `{}`, `{"data":null}`, `{"data":"oops"}`, `{"data":{}}`, ``} {
		t.Run(fmt.Sprintf("models %q", body), func(t *testing.T) {
			srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, body)
			})
			if _, err := client.ListModels(context.Background(), openAI, apiEndpoint(srv.URL), api.Auth{}, nil); err == nil {
				t.Fatalf("malformed models body %q accepted", body)
			}
			health := client.CheckHealth(context.Background(), openAI, apiEndpoint(srv.URL), api.Auth{}, nil)
			if health.OK || !health.Reachable || health.Error == "" {
				t.Fatalf("malformed health body %q = %+v, want explicit failure", body, health)
			}
		})
	}
	kobold := protocolByName(t, api.ProtocolKoboldCpp)
	for _, body := range []string{">", `{}`, `{"result":""}`} {
		srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.WriteString(w, body)
		})
		if _, err := client.ListModels(context.Background(), kobold, apiEndpoint(srv.URL), api.Auth{}, nil); err == nil {
			t.Fatalf("malformed kobold models %q accepted", body)
		}
		health := client.CheckHealth(context.Background(), kobold, apiEndpoint(srv.URL), api.Auth{}, nil)
		if health.OK || health.Error == "" {
			t.Fatalf("malformed kobold health %q = %+v", body, health)
		}
	}
}

func TestRetryAfterBodyAndPastDate(t *testing.T) {
	t.Parallel()
	client := api.NewClient(api.Options{})
	openAI := protocolByName(t, api.ProtocolOpenAI)
	req := &api.Request{Stream: true, Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}}

	srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = io.WriteString(w, `{"error":{"message":"x","type":"rate_limit","code":429,"retry_after":5}}`)
	})
	_, err := client.OpenChat(context.Background(), openAI, apiEndpoint(srv.URL), api.Auth{}, nil, req)
	var ue *api.UpstreamError
	if !errors.As(err, &ue) || ue.RetryAfter != 5*time.Second || !ue.Retryable() {
		t.Fatalf("body retry_after err=%v ue=%+v", err, ue)
	}

	past := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Retry-After", time.Now().Add(-time.Hour).UTC().Format(http.TimeFormat))
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = io.WriteString(w, `{"error":{"message":"x","code":429}}`)
	})
	_, err = client.OpenChat(context.Background(), openAI, apiEndpoint(past.URL), api.Auth{}, nil, req)
	ue = nil
	if !errors.As(err, &ue) || ue.RetryAfter != 0 {
		t.Fatalf("past http-date err=%v ue=%+v", err, ue)
	}
}

func TestSanitizedUpstreamErrorsDoNotLeakBodyText(t *testing.T) {
	t.Parallel()
	const marker = "SENTINEL_RAW_PROVIDER_BODY_98765"
	client := api.NewClient(api.Options{})
	openAI := protocolByName(t, api.ProtocolOpenAI)
	req := &api.Request{Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}}

	htmlErr := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = io.WriteString(w, "<html>"+marker+"</html>")
	})
	_, err := client.Chat(context.Background(), openAI, apiEndpoint(htmlErr.URL), api.Auth{}, nil, req, nil)
	if err == nil || strings.Contains(err.Error(), marker) {
		t.Fatalf("status error leaked body marker: %v", err)
	}

	nonSSE := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = io.WriteString(w, "<html>"+marker+"</html>")
	})
	_, err = client.Chat(context.Background(), openAI, apiEndpoint(nonSSE.URL), api.Auth{}, nil,
		&api.Request{Stream: true, Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}}, nil)
	if err == nil || strings.Contains(err.Error(), marker) {
		t.Fatalf("non-SSE error leaked body marker: %v", err)
	}

	badJSON := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{"choices":`+marker)
	})
	_, err = client.ListModels(context.Background(), openAI, apiEndpoint(badJSON.URL), api.Auth{}, nil)
	if err == nil || strings.Contains(err.Error(), marker) {
		t.Fatalf("parse error leaked body marker: %v", err)
	}
	_, err = client.GenerateImage(context.Background(), openAI, apiEndpoint(badJSON.URL), api.Auth{}, nil,
		&api.Request{Kind: "images", Model: "m", Typed: map[string]any{"prompt": "p"}})
	if err == nil || strings.Contains(err.Error(), marker) {
		t.Fatalf("image parse error leaked body marker: %v", err)
	}

	inBand := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "data: {\"error\":{\"message\":\""+marker+"\",\"type\":\"bad_request\"}}\n\n")
	})
	_, err = client.OpenChat(context.Background(), openAI, apiEndpoint(inBand.URL), api.Auth{}, nil,
		&api.Request{Stream: true, Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}})
	if err == nil || strings.Contains(err.Error(), marker) {
		t.Fatalf("in-band error leaked body marker: %v", err)
	}
}
