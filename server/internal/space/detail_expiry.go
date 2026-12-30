package space

import (
	"context"
	"log/slog"
	"time"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	vals "chronicles-decree/server/internal/values"
)

// detail_expiry.go deletes the old request details of every chat, also of chats
// nobody opens any more. Reading or recording a call does the same for its own
// chat, so this only has to come round now and then.

const (
	// A start is busy enough without opening every chat.
	detailExpiryDelay = 2 * time.Minute
	detailExpiryEvery = 12 * time.Hour
)

type detailExpiry struct {
	cancel context.CancelFunc
	done   chan struct{}
}

func startDetailExpiry(sp *Space) *detailExpiry {
	ctx, cancel := context.WithCancel(context.Background())
	e := &detailExpiry{cancel: cancel, done: make(chan struct{})}
	go func() {
		defer close(e.done)
		timer := time.NewTimer(detailExpiryDelay)
		defer timer.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-timer.C:
			}
			sp.expireDetails(ctx)
			timer.Reset(detailExpiryEvery)
		}
	}()
	return e
}

func (e *detailExpiry) close() {
	if e != nil {
		e.cancel()
		<-e.done
	}
}

func (s *Space) expireDetails(ctx context.Context) {
	ids := []string{""} // the calls that belong to no chat
	chats, err := s.Chat.List(ctx)
	if err != nil {
		slog.Warn("usage: chats not listed for deleting old details", "error", err)
	}
	for _, c := range chats {
		ids = append(ids, c.ID)
	}
	for _, id := range ids {
		if ctx.Err() != nil {
			return
		}
		if err := s.Usage.Expire(ctx, id); err != nil && ctx.Err() == nil && !chat.Skip(id, err) {
			slog.Warn("usage: old details not deleted", "chat", id, "error", err)
		}
	}
}

// DetailsDays is how many days requests and error texts are kept.
func (s *Space) DetailsDays(ctx context.Context) (int, error) {
	return detailsDays(ctx, s.Profile, s.defs)
}

func detailsDays(ctx context.Context, profile *config.ProfileConfig, defs *defaults.Manager) (int, error) {
	effective, err := effectiveProfileValues(ctx, profile, defs)
	if err != nil {
		return 0, err
	}
	raw, _ := config.GetPath(effective, "usage.details_days")
	n, _ := vals.IntValue(raw)
	return n, nil
}
