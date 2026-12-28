package httpapi

import (
	"context"
	"sync"
)

// openStreams are the running stream responses of signed-in callers. A stream
// checks its session only when it starts, so whatever ends a session also ends
// its streams.
type openStreams struct {
	mu   sync.Mutex
	open map[*openStream]struct{}
}

type openStream struct {
	accountID, familyID string
	cancel              context.CancelFunc
}

// track returns the context a stream runs on; done must be called at its end.
func (s *openStreams) track(ctx context.Context, accountID, familyID string) (_ context.Context, done func()) {
	ctx, cancel := context.WithCancel(ctx)
	st := &openStream{accountID: accountID, familyID: familyID, cancel: cancel}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.open == nil {
		s.open = map[*openStream]struct{}{}
	}
	s.open[st] = struct{}{}
	return ctx, func() {
		cancel()
		s.mu.Lock()
		defer s.mu.Unlock()
		delete(s.open, st)
	}
}

// accounts returns the accounts with an open stream: a window of theirs is open.
func (s *openStreams) accounts() map[string]bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := map[string]bool{}
	for st := range s.open {
		out[st.accountID] = true
	}
	return out
}

func (s *openStreams) endUnless(keep func(familyID string) bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for st := range s.open {
		if !keep(st.familyID) {
			st.cancel()
		}
	}
}

// EndIdleSessions ends the sessions nobody used for longer than their profile
// allows, with their streams.
func (s *Server) EndIdleSessions(ctx context.Context) error {
	ended, err := s.deps.Auth.EndIdleSessions(ctx)
	if err != nil || ended == 0 {
		return err
	}
	live, err := s.deps.Auth.LiveSessions(ctx)
	if err != nil {
		return err
	}
	s.streams.endUnless(func(familyID string) bool { return live[familyID] })
	return nil
}

// endRevokedStreams ends the streams of sessions that no longer exist, except
// the caller's own: its next request learns it anyway.
func (c *Call) endRevokedStreams() {
	live, err := c.srv.deps.Auth.LiveSessions(c.Context)
	if err != nil {
		c.srv.logger().Warn("streams of ended sessions stay open", "error", err)
		return
	}
	c.srv.streams.endUnless(func(familyID string) bool { return live[familyID] || familyID == c.Auth.FamilyID })
}
