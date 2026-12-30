package space

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"chronicles-decree/server/internal/cachekeep"
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/compressor"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/expression"
	"chronicles-decree/server/internal/extensions"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/guided"
	"chronicles-decree/server/internal/images"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/music"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/profilefile"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/quickreply"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/secrets"
	"chronicles-decree/server/internal/seed"
	"chronicles-decree/server/internal/sharing"
	"chronicles-decree/server/internal/speech"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/uistate"
	"chronicles-decree/server/internal/universe"
	"chronicles-decree/server/internal/usage"
	"chronicles-decree/server/internal/vectors"
)

// Space is one open account profile space: the profile-tier DB handle, the
// manager stack bound to it, and the per-space notify bus.
type Space struct {
	AccountID string
	DB        *storage.DB
	Profile   *config.ProfileConfig
	Seeds     *seed.Manager
	Notify    *NotifyBus

	Secrets   *secrets.Manager
	Providers *provider.Manager
	// vectorModel is the embedding model of the profile, or why it has none.
	vectorModel  func(context.Context) (vectors.Embedder, VectorStatus)
	Universes    *universe.Manager
	Characters   *character.Manager
	Lorebooks    *lorebook.Manager
	LoreSizes    *lore.Sizer
	Promptbook   *promptbook.Manager
	QuickReplies *quickreply.Manager
	Media        *media.Manager
	Images       *images.Manager
	Speech       *speech.Manager
	Expressions  *expression.Manager
	Music        *music.Manager
	Catalog      *catalog.Service
	Sharing      *sharing.Manager
	UIState      *uistate.Manager
	Chat         *chat.Manager
	Chats        *chat.Store
	Usage        *usage.Ledger
	Extensions   *extensions.Manager
	Party        *party.Manager
	ProfileFile  *profilefile.Manager
	Scroll       *scroll.ScrollEngine
	Commands     *commands.Registry
	Generation   *generation.Manager
	Guided       *guided.Manager
	ActionTags   *commands.ActionRegistry

	promptSource       *chat.PromptSource
	defs               *defaults.Manager
	connectionResolver *connectionResolver
	clock              func() time.Time
	notifyStop         func()
	notifyDone         <-chan struct{}
	compression        *compressionWorker
	compressionResolve func(ctx context.Context) (compressor.Config, error)
	// browserSessions tracks recent browser claim polls for compression
	// arbitration, independent of whether the worker is currently running.
	browserMu       sync.Mutex
	browserSessions map[string]time.Time
	presence        *cachekeep.PresenceCoordinator
	keeper          *cacheKeeper
	expiry          *detailExpiry

	closeOnce sync.Once
	closeErr  error

	// closing/jobPins coordinate async job lifetime pins with idle sweep and
	// deletion without taking the space manager mutex (jobs acquire while the
	// generation scheduler lock may be held).
	closing atomic.Bool
	jobPins atomic.Int64
}

// holdJob pins the space for the lifetime of one async job. It returns
// (release, ok); ok=false means the space has already begun closing and the
// job must not run. The release function is idempotent.
func (s *Space) holdJob() (func(), bool) {
	if s == nil {
		return nil, false
	}
	s.jobPins.Add(1)
	if s.closing.Load() {
		s.jobPins.Add(-1)
		return nil, false
	}
	var once sync.Once
	return func() { once.Do(func() { s.jobPins.Add(-1) }) }, true
}

// tryBeginClosing atomically marks the space as closing only when no active
// async job holds a pin. A racing job either sees closing and declines or is
// observed by the post-CAS pin recheck (which backs out the marker).
func (s *Space) tryBeginClosing() bool {
	if s == nil {
		return false
	}
	if s.jobPins.Load() > 0 {
		return false
	}
	if !s.closing.CompareAndSwap(false, true) {
		return false
	}
	if s.jobPins.Load() > 0 {
		s.closing.Store(false)
		return false
	}
	return true
}

// PromptSource returns the per-space prompt source for read-only scroll
// previews. Nil when the space is closed or unwired.
func (s *Space) PromptSource() scroll.PromptSource {
	if s == nil || s.promptSource == nil {
		return nil
	}
	return s.promptSource
}

// RecordCacheIntent stores one window's cache-warm presence report for a chat
// and, when the chat has an active peer, starts one coalesced keepalive
// evaluation. The report is ephemeral: it is never persisted and never queued.
func (s *Space) RecordCacheIntent(chatID, windowID string, visible bool, interaction string) {
	if s == nil || s.presence == nil {
		return
	}
	s.presence.Record(chatID, windowID, visible, interaction)
	if s.keeper != nil && s.CachePresenceActive(chatID) {
		s.keeper.kick(chatID)
	}
}

// CachePresenceActive reports whether any window of the chat is visible and
// recently interacting within the activity window.
func (s *Space) CachePresenceActive(chatID string) bool {
	if s == nil || s.presence == nil {
		return false
	}
	return s.presence.HasActivePeer(chatID)
}

// Close closes the cache keeper first (canceling in-flight keepalive
// evaluations), then the compression worker (stopping its wake subscriber and
// canceling/joining any scan before chat storage closes), then closes the
// generation manager (canceling jobs and waiting for workers), then closes
// the chat manager, stops and
// joins the per-space scroll change subscriber, closes the notify bus and chat
// store, then the profile DB handle (checkpointing the WAL). It is idempotent.
func (s *Space) Close() error {
	if s == nil {
		return nil
	}
	s.closeOnce.Do(func() {
		s.closing.Store(true)
		var errs []error
		if s.keeper != nil {
			s.keeper.Close()
		}
		s.expiry.close()
		if s.Providers != nil && s.Providers.ChatGPT != nil {
			s.Providers.ChatGPT.Close()
		}
		if s.compression != nil {
			if err := s.compression.Close(); err != nil {
				errs = append(errs, err)
			}
		}
		if s.Generation != nil {
			if err := s.Generation.Close(); err != nil {
				errs = append(errs, fmt.Errorf("space: close generation manager: %w", err))
			}
		}
		if s.Chat != nil {
			if err := s.Chat.Close(); err != nil {
				errs = append(errs, fmt.Errorf("space: close chat manager: %w", err))
			}
		}
		if s.notifyStop != nil {
			s.notifyStop()
		}
		if s.notifyDone != nil {
			<-s.notifyDone
		}
		if s.Notify != nil {
			s.Notify.Close()
		}
		if s.Chats != nil {
			if err := s.Chats.Close(); err != nil {
				errs = append(errs, fmt.Errorf("space: close chat store: %w", err))
			}
		}
		if s.DB != nil {
			if err := s.DB.Close(); err != nil {
				errs = append(errs, err)
			}
		}
		s.closeErr = errors.Join(errs...)
	})
	return s.closeErr
}

// ProfileDir returns the per-account profile space directory
// <dataDir>/users/<accountID>.
func ProfileDir(dataDir, accountID string) string {
	return filepath.Join(dataDir, "users", accountID)
}

// ProfileDBPath returns the profile-tier database path
// <dataDir>/users/<accountID>/profile.db.
func ProfileDBPath(dataDir, accountID string) string {
	return filepath.Join(ProfileDir(dataDir, accountID), "profile.db")
}

// ChatDir returns the per-account chat database directory
// <dataDir>/users/<accountID>/chats.
func ChatDir(dataDir, accountID string) string {
	return filepath.Join(ProfileDir(dataDir, accountID), "chats")
}

// SecretKeyPath returns the reserved per-profile secret key path
// <dataDir>/users/<accountID>/secret.key. The space never creates it.
func SecretKeyPath(dataDir, accountID string) string {
	return filepath.Join(ProfileDir(dataDir, accountID), "secret.key")
}
