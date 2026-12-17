package space

import (
	"errors"
	"fmt"
	"path/filepath"
	"sync"
	"time"

	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/extensions"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/guided"
	"chronicles-decree/server/internal/images"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/quickreply"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/secrets"
	"chronicles-decree/server/internal/seed"
	"chronicles-decree/server/internal/sharing"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/uistate"
	"chronicles-decree/server/internal/universe"
)

// Space is one open account profile space: the profile-tier DB handle, the
// manager stack bound to it, and the per-space notify bus.
type Space struct {
	AccountID string
	DB        *storage.DB
	Profile   *config.ProfileConfig
	Seeds     *seed.Manager
	Notify    *NotifyBus

	Secrets      *secrets.Manager
	Providers    *provider.Manager
	Universes    *universe.Manager
	Characters   *character.Manager
	Lorebooks    *lorebook.Manager
	Promptbook   *promptbook.Manager
	QuickReplies *quickreply.Manager
	Media        *media.Manager
	Images       *images.Manager
	Catalog      *catalog.Service
	Sharing      *sharing.Manager
	UIState      *uistate.Manager
	Chat         *chat.Manager
	Chats        *chat.Store
	Extensions   *extensions.Manager
	Party        *party.Manager
	Scroll       *scroll.ScrollEngine
	Commands     *commands.Registry
	Generation   *generation.Manager
	Guided       *guided.Manager
	ActionTags   *commands.ActionRegistry

	promptSource       *chat.PromptSource
	scrollFallback     *scroll.ConnectionScroll
	defs               *defaults.Manager
	connectionResolver *connectionResolver
	clock              func() time.Time
	notifyStop         func()
	notifyDone         <-chan struct{}
	compression        *compressionWorker

	closeOnce sync.Once
	closeErr  error
}

// PromptSource returns the per-space prompt source for read-only scroll
// previews. Nil when the space is closed or unwired.
func (s *Space) PromptSource() scroll.PromptSource {
	if s == nil || s.promptSource == nil {
		return nil
	}
	return s.promptSource
}

// Close closes the compression worker first (stopping its wake subscriber and
// canceling/joining any scan before chat storage closes), then closes the
// generation manager (canceling jobs and waiting for workers), then flushes
// and closes the chat manager (while the notify bus is still live), stops and
// joins the per-space scroll change subscriber, closes the notify bus and chat
// store, then the profile DB handle (checkpointing the WAL). It is idempotent.
func (s *Space) Close() error {
	if s == nil {
		return nil
	}
	s.closeOnce.Do(func() {
		var errs []error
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
// <dataDir>/users/<accountID>/secret.key. W1 never creates it.
func SecretKeyPath(dataDir, accountID string) string {
	return filepath.Join(ProfileDir(dataDir, accountID), "secret.key")
}
