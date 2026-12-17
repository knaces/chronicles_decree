package space

import (
	"context"
	"sync"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/scroll"
)

// topicLibraryChanged carries untyped post-commit library manager notifications
// (map kind/id) kept separate from chat.changed so chat change consumers only
// see chat-origin scroll.Change payloads.
const topicLibraryChanged = "library.changed"

// startChangeSubscriber subscribes once per space to chat.TopicChanged and
// topicLibraryChanged and forwards typed scroll changes to the per-space
// scroll engine. A chat-delete notification (Kind ChangeDeleted with empty
// OldestTouched and RefID) forgets the chat's entries; library notifications
// map to profile-wide typed changes with empty ChatID and RefID so every open
// entry rebuilds (quick_reply and unknown kinds are ignored). The returned stop
// func unsubscribes both topics (closing the event channels so buffered events
// drain) and done closes when both goroutines exit.
func startChangeSubscriber(bus *NotifyBus, engine *scroll.ScrollEngine) (func(), <-chan struct{}) {
	done := make(chan struct{})
	if bus == nil || engine == nil {
		close(done)
		return func() {}, done
	}
	chatEvents, unsubChat := bus.Subscribe(chat.TopicChanged)
	libraryEvents, unsubLibrary := bus.Subscribe(topicLibraryChanged)
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		for ev := range chatEvents {
			change, ok := ev.Payload.(scroll.Change)
			if !ok {
				continue
			}
			if change.Kind == scroll.ChangeDeleted &&
				change.OldestTouched == "" && change.RefID == "" {
				engine.ForgetChat(change.ChatID)
				continue
			}
			if change.Kind == scroll.ChangeLorebook {
				// Chat lorebook mutation RefIDs are chat-table row/book ids, while
				// scroll snapshot lore entry ids are per-read ordinal ids. Forwarding
				// the RefID would create an unmatched pending edit, so invalidate the
				// chat's entries as a rebuild; the live snapshot applies the change.
				change.RefID = ""
			}
			engine.ApplyChange(context.Background(), change)
		}
	}()
	go func() {
		defer wg.Done()
		for ev := range libraryEvents {
			change, ok := libraryScrollChange(ev.Payload)
			if !ok {
				continue
			}
			engine.ApplyChange(context.Background(), change)
		}
	}()
	go func() {
		wg.Wait()
		close(done)
	}()
	var once sync.Once
	stop := func() {
		once.Do(func() {
			unsubChat()
			unsubLibrary()
		})
	}
	return stop, done
}

// libraryScrollChange maps one library manager notification to a profile-wide
// scroll change. Universe, character, promptbook, and lorebook edits invalidate
// every entry (empty ChatID and RefID); quick_reply and unknown kinds do not
// affect prompts and are ignored.
func libraryScrollChange(payload any) (scroll.Change, bool) {
	fields, ok := payload.(map[string]string)
	if !ok {
		return scroll.Change{}, false
	}
	var kind scroll.ChangeKind
	switch fields["kind"] {
	case "universe":
		kind = scroll.ChangeCard
	case "character":
		kind = scroll.ChangeCharacter
	case "promptbook":
		kind = scroll.ChangePromptbook
	case "lorebook":
		kind = scroll.ChangeLorebook
	default:
		return scroll.Change{}, false
	}
	return scroll.Change{ChatID: "", Kind: kind, RefID: ""}, true
}
