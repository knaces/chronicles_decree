package generation

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/provider"
)

func auxResolver(connectionID string) func(context.Context, ConnectionQuery) (ResolvedConnection, error) {
	return func(context.Context, ConnectionQuery) (ResolvedConnection, error) {
		return ResolvedConnection{
			ConnectionID: connectionID,
			Snapshot:     provider.ConnectionSnapshot{ID: connectionID, MaxConcurrency: 2},
		}, nil
	}
}

func TestAuxiliaryChatCreatesNoDurableArtifacts(t *testing.T) {
	env := newTestEnv(t, envConfig{resolver: auxResolver("conn-1")})
	var got provider.OpenChatRequest
	called := 0
	env.cfg.auxCall = func(_ context.Context, req provider.OpenChatRequest) (provider.ChatResult, error) {
		called++
		got = req
		return provider.ChatResult{
			Usage:      api.Usage{PromptTokens: 12, CompletionTokens: 1, TotalTokens: 13, CacheReadTokens: 7},
			ResponseID: "resp-aux-1",
		}, nil
	}
	env.mgr.opts.AuxCall = env.cfg.auxCall

	one := 1
	result, err := env.mgr.RunAuxiliaryChat(context.Background(), AuxChatRequest{
		ChatID:         "chat-1",
		Messages:       []api.Message{{Role: "user", Content: "hi"}},
		PromptCacheKey: "cd-key",
		MaxTokens:      &one,
	})
	if err != nil {
		t.Fatalf("RunAuxiliaryChat: %v", err)
	}
	if called != 1 {
		t.Fatalf("provider calls = %d, want 1", called)
	}
	if got.ConnectionID != "conn-1" {
		t.Fatalf("connection id = %q", got.ConnectionID)
	}
	if got.PromptCacheKey != "cd-key" {
		t.Fatalf("prompt cache key = %q", got.PromptCacheKey)
	}
	if got.Stream {
		t.Fatal("auxiliary call streamed")
	}
	if got.Overrides == nil || got.Overrides.MaxTokens == nil || *got.Overrides.MaxTokens != 1 {
		t.Fatalf("max tokens override = %+v", got.Overrides)
	}
	if result.ResponseID != "resp-aux-1" || result.Usage.CacheReadTokens != 7 || result.Usage.PromptTokens != 12 {
		t.Fatalf("result = %+v", result)
	}

	owner := Owner{Kind: OwnerChat, ID: "chat-1"}
	if jobs := env.mgr.ActiveJobsForOwner(owner); len(jobs) != 0 {
		t.Fatalf("auxiliary call created %d jobs", len(jobs))
	}
	env.mgr.mu.Lock()
	jobs := len(env.mgr.jobs)
	actions := len(env.mgr.actions)
	env.mgr.mu.Unlock()
	if jobs != 0 || actions != 0 {
		t.Fatalf("auxiliary call left %d jobs and %d actions", jobs, actions)
	}
	if _, err := env.mgr.GetAction(context.Background(), owner, "aux-action"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("GetAction err = %v, want not_found", err)
	}
}

func TestAuxiliaryChatDropsWithoutApiSlotHeadroom(t *testing.T) {
	env := newTestEnv(t, envConfig{resolver: auxResolver("conn-1")})
	settings := defaultProfileSettings()
	settings.APISlots = 1
	settings.ConnectionSlots = 4
	env.setSettings(settings)
	release := make(chan struct{})
	started := make(chan struct{})
	env.mgr.opts.AuxCall = func(ctx context.Context, _ provider.OpenChatRequest) (provider.ChatResult, error) {
		select {
		case <-started:
		default:
			close(started)
		}
		select {
		case <-release:
			return provider.ChatResult{ResponseID: "resp-aux-1"}, nil
		case <-ctx.Done():
			return provider.ChatResult{}, ctx.Err()
		}
	}

	done := make(chan error, 1)
	go func() {
		_, err := env.mgr.RunAuxiliaryChat(context.Background(), AuxChatRequest{
			ChatID:   "chat-1",
			Messages: []api.Message{{Role: "user", Content: "hi"}},
		})
		done <- err
	}()
	<-started
	if _, err := env.mgr.RunAuxiliaryChat(context.Background(), AuxChatRequest{
		ChatID:   "chat-1",
		Messages: []api.Message{{Role: "user", Content: "again"}},
	}); err == nil || !apperr.Is(err, apperr.CodeBusy) {
		t.Fatalf("err = %v, want busy (api slot)", err)
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatalf("first call: %v", err)
	}
}

func TestAuxiliaryChatRespectsConnectionLimit(t *testing.T) {
	env := newTestEnv(t, envConfig{resolver: auxResolver("conn-1")})
	settings := defaultProfileSettings()
	settings.APISlots = 4
	settings.ConnectionSlots = 1
	env.setSettings(settings)
	release := make(chan struct{})
	started := make(chan struct{})
	env.mgr.opts.AuxCall = func(ctx context.Context, _ provider.OpenChatRequest) (provider.ChatResult, error) {
		close(started)
		select {
		case <-release:
			return provider.ChatResult{ResponseID: "resp-aux-2"}, nil
		case <-ctx.Done():
			return provider.ChatResult{}, ctx.Err()
		}
	}

	done := make(chan error, 1)
	go func() {
		_, err := env.mgr.RunAuxiliaryChat(context.Background(), AuxChatRequest{
			ChatID:   "chat-1",
			Messages: []api.Message{{Role: "user", Content: "hi"}},
		})
		done <- err
	}()
	<-started
	second, err := env.mgr.RunAuxiliaryChat(context.Background(), AuxChatRequest{
		ChatID:   "chat-1",
		Messages: []api.Message{{Role: "user", Content: "again"}},
	})
	if err == nil {
		t.Fatalf("second call err = nil, want busy (connection limit)")
	}
	if second.ResponseID != "" {
		t.Fatalf("second call result = %+v", second)
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatalf("first call: %v", err)
	}
}

func TestAuxiliaryChatRefusesWhenSpaceClosing(t *testing.T) {
	env := newTestEnv(t, envConfig{
		resolver: auxResolver("conn-1"),
		jobHold:  func() (func(), bool) { return nil, false },
	})
	called := 0
	env.mgr.opts.AuxCall = func(context.Context, provider.OpenChatRequest) (provider.ChatResult, error) {
		called++
		return provider.ChatResult{}, nil
	}

	_, err := env.mgr.RunAuxiliaryChat(context.Background(), AuxChatRequest{
		ChatID:   "chat-1",
		Messages: []api.Message{{Role: "user", Content: "hi"}},
	})
	if err == nil || !apperr.Is(err, apperr.CodeBusy) {
		t.Fatalf("err = %v, want busy", err)
	}
	if called != 0 {
		t.Fatalf("provider called %d times while closing", called)
	}
}

func TestAuxiliaryChatPropagatesProviderError(t *testing.T) {
	env := newTestEnv(t, envConfig{resolver: auxResolver("conn-1")})
	sentinel := errors.New("upstream exploded")
	env.mgr.opts.AuxCall = func(context.Context, provider.OpenChatRequest) (provider.ChatResult, error) {
		return provider.ChatResult{}, sentinel
	}
	_, err := env.mgr.RunAuxiliaryChat(context.Background(), AuxChatRequest{
		ChatID:   "chat-1",
		Messages: []api.Message{{Role: "user", Content: "hi"}},
	})
	if !errors.Is(err, sentinel) {
		t.Fatalf("err = %v, want %v", err, sentinel)
	}
	// The admission occupancy must be released after a failure.
	env.mgr.mu.Lock()
	auxCount := env.mgr.auxCount
	env.mgr.mu.Unlock()
	if auxCount != 0 {
		t.Fatalf("auxiliary occupancy leaked: %d", auxCount)
	}
}
