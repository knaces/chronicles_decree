package space

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/quickreply"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/seed"
	"chronicles-decree/server/internal/universe"
)

func TestInternalSpaceNotifySubscriberInvalidationMapping(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "inv-conn", 8192)
	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Invalidation Chat", ConnectionID: conn.ID})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	if _, err := sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{Role: "user", Text: "hello world"}); err != nil {
		t.Fatalf("AppendRow user: %v", err)
	}
	replyText := "reply text"
	rowReply, err := sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{Role: "assistant", Text: replyText})
	if err != nil {
		t.Fatalf("AppendRow reply: %v", err)
	}

	// Let setup notifications drain before the entry exists so the first pull
	// reflects only later edits.
	time.Sleep(40 * time.Millisecond)
	connSnap, err := sp.ScrollConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("ScrollConnection: %v", err)
	}
	connSnap.Scroll.Cache.PreviousResponseID = "on"
	win := scroll.Window{ChatID: created.ID, ConnID: conn.ID, Profile: scroll.ProfileScene, ScopeID: "main"}
	snap, err := sp.promptSource.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot: %v", err)
	}
	key, err := scroll.ResolveEntryKey(win, snap, connSnap)
	if err != nil {
		t.Fatalf("ResolveEntryKey: %v", err)
	}
	first, err := sp.Scroll.Pull(ctx, sp.promptSource, scroll.PullRequest{Window: win, Connection: connSnap})
	if err != nil {
		t.Fatalf("initial Pull: %v", err)
	}
	if !first.Rebuilt {
		t.Fatal("initial pull did not rebuild")
	}

	events, unsubscribe := sp.Notify.Subscribe(chat.TopicChanged)
	defer unsubscribe()

	// Appended committed rows publish ChangeAppended, which is a no-op for the
	// open entry: response chain, cache state, and prefix stay preserved.
	sp.Scroll.RecordResponse(key, "resp-append")
	base, err := sp.Scroll.Pull(ctx, sp.promptSource, scroll.PullRequest{Window: win, Connection: connSnap})
	if err != nil || base.PreviousResponseID != "resp-append" {
		t.Fatalf("response chain not active: prev=%q err=%v", base.PreviousResponseID, err)
	}
	if _, err := sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{Role: "user", Text: "appended line"}); err != nil {
		t.Fatalf("AppendRow: %v", err)
	}
	appendEvent := receiveTopicEvent(t, events, 2*time.Second)
	if change, ok := appendEvent.Payload.(scroll.Change); !ok || change.Kind != scroll.ChangeAppended {
		t.Fatalf("append event = %+v", appendEvent)
	}
	time.Sleep(30 * time.Millisecond)
	afterAppend, err := sp.Scroll.Pull(ctx, sp.promptSource, scroll.PullRequest{Window: win, Connection: connSnap})
	if err != nil {
		t.Fatalf("Pull after append: %v", err)
	}
	if afterAppend.Rebuilt || afterAppend.PreviousResponseID != "resp-append" ||
		afterAppend.PrefixHash != base.PrefixHash || !afterAppend.Cached {
		t.Fatalf("append invalidated entry: rebuilt=%v cached=%v prev=%q prefix=%q/%q",
			afterAppend.Rebuilt, afterAppend.Cached, afterAppend.PreviousResponseID,
			afterAppend.PrefixHash, base.PrefixHash)
	}

	// Settings patch dirties entries and drops the response chain.
	recordAndVerifyResponse(t, sp, key, "resp-settings", win, connSnap)
	settings, err := sp.Chat.GetSettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetSettings: %v", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, created.ID, settings.Revision, map[string]any{
		"context.settings.max_tokens": 9000,
	}, nil); err != nil {
		t.Fatalf("PatchSettings: %v", err)
	}
	_ = waitForPull(t, sp, win, connSnap, func(p scroll.Payload) bool {
		return p.Rebuilt && p.PreviousResponseID == ""
	}, "settings rebuild")

	// A new lore entry appends behind the sent prompt and drops the response
	// chain.
	beforeLore := recordAndVerifyResponse(t, sp, key, "resp-lore", win, connSnap)
	book, err := sp.Chat.CreateLorebook(ctx, created.ID, "Lore Book")
	if err != nil {
		t.Fatalf("CreateLorebook: %v", err)
	}
	if _, err := sp.Chat.CreateLorebookEntry(ctx, created.ID, book.ID, chat.LorebookEntryInput{
		Key: "gate", Spec: json.RawMessage(`{"description":"A gate opens."}`),
	}); err != nil {
		t.Fatalf("CreateLorebookEntry: %v", err)
	}
	afterLore := waitForPull(t, sp, win, connSnap, func(p scroll.Payload) bool {
		return !p.Rebuilt && p.PreviousResponseID == ""
	}, "lorebook append")
	appended := false
	for _, b := range afterLore.Blocks {
		appended = appended || (b.Source == scroll.SourceLorebookAppend && strings.Contains(b.Text, "A gate opens."))
	}
	if !appended || afterLore.PrefixHash != beforeLore.PrefixHash {
		t.Fatalf("new entry was not appended behind the prefix: %+v", afterLore.Blocks)
	}

	// Party Put dirties entries and drops the response chain.
	recordAndVerifyResponse(t, sp, key, "resp-party", win, connSnap)
	partyState, err := sp.Party.Get(ctx, created.ID)
	if err != nil {
		t.Fatalf("Party.Get: %v", err)
	}
	if _, err := sp.Party.Put(ctx, created.ID, party.PutInput{
		ExpectedRevision: partyState.Revision,
		User:             party.UserInput{Name: "Knace"},
		Members: []party.MemberInput{{
			Name: "Mira", Enabled: internalBoolPtr(true), TriggerMode: "normal",
		}},
		Order: party.OrderRoster, ResponseMode: party.ResponseIndividual,
		UniverseReaction: party.UniverseReactionOff,
	}); err != nil {
		t.Fatalf("Party.Put: %v", err)
	}
	_ = waitForPull(t, sp, win, connSnap, func(p scroll.Payload) bool {
		return p.Rebuilt && p.PreviousResponseID == ""
	}, "party rebuild")

	// Compressed text for a row placed verbatim keeps the entry: the prompt
	// already holds the full text.
	recordAndVerifyResponse(t, sp, key, "resp-compress", win, connSnap)
	written, err := sp.Chat.WriteCompressed(ctx, created.ID, rowReply.ID, replyText, "compressed reply", "", "")
	if err != nil || !written {
		t.Fatalf("WriteCompressed = %v, %v", written, err)
	}
	time.Sleep(30 * time.Millisecond)
	afterCompress, err := sp.Scroll.Pull(ctx, sp.promptSource, scroll.PullRequest{Window: win, Connection: connSnap})
	if err != nil || afterCompress.Rebuilt || afterCompress.PreviousResponseID != "resp-compress" {
		t.Fatalf("compression write invalidated entry: rebuilt=%v prev=%q err=%v",
			afterCompress.Rebuilt, afterCompress.PreviousResponseID, err)
	}

	// Chat delete maps to ForgetChat and removes the chat's entries.
	if sp.Scroll.EntryCount() != 1 {
		t.Fatalf("entry count before delete = %d, want 1", sp.Scroll.EntryCount())
	}
	chatInfo, err := sp.Chat.Get(ctx, created.ID)
	if err != nil {
		t.Fatalf("Chat.Get: %v", err)
	}
	if err := sp.Chat.Delete(ctx, created.ID, chatInfo.Revision); err != nil {
		t.Fatalf("Chat.Delete: %v", err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for sp.Scroll.EntryCount() != 0 {
		if time.Now().After(deadline) {
			t.Fatalf("entry count after delete = %d, want 0", sp.Scroll.EntryCount())
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestInternalSpaceProfileLibraryConnectionInvalidation(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "profile-inv-conn", 8192)
	card, err := sp.Universes.Create(ctx, universe.CardInput{Name: "Invalidation World"})
	if err != nil {
		t.Fatalf("Universes.Create: %v", err)
	}
	created, err := sp.Chat.Create(ctx, chat.CreateInput{
		Name: "Profile Invalidation Chat", UniverseID: card.ID, ConnectionID: conn.ID,
	})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	if _, err := sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{Role: "user", Text: "hello"}); err != nil {
		t.Fatalf("AppendRow: %v", err)
	}
	time.Sleep(40 * time.Millisecond)
	connSnap, err := sp.ScrollConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("ScrollConnection: %v", err)
	}
	connSnap.Scroll.Cache.PreviousResponseID = "on"
	win := scroll.Window{ChatID: created.ID, ConnID: conn.ID, Profile: scroll.ProfileScene, ScopeID: "main"}
	snap, err := sp.promptSource.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot: %v", err)
	}
	key, err := scroll.ResolveEntryKey(win, snap, connSnap)
	if err != nil {
		t.Fatalf("ResolveEntryKey: %v", err)
	}
	if _, err := sp.Scroll.Pull(ctx, sp.promptSource, scroll.PullRequest{Window: win, Connection: connSnap}); err != nil {
		t.Fatalf("initial Pull: %v", err)
	}

	// Library manager notifications map to profile-wide typed scroll changes.
	// A card change rebuilds when the instructions changed.
	recordAndVerifyResponse(t, sp, key, "resp-card", win, connSnap)
	if _, err := sp.Universes.Update(ctx, card.ID, card.Revision, universe.CardInput{
		Name: card.Name,
		Data: universe.CardData{Instructions: []universe.InstructionSet{
			{Name: "Tone", Instructions: "Answer grimly.", Required: true, DefaultToggle: true},
		}},
	}); err != nil {
		t.Fatalf("Universes.Update: %v", err)
	}
	_ = waitForPull(t, sp, win, connSnap, func(p scroll.Payload) bool {
		return p.Rebuilt && p.PreviousResponseID == ""
	}, "universe change")

	recordAndVerifyResponse(t, sp, key, "resp-char", win, connSnap)
	if _, err := sp.Characters.Create(ctx, character.SheetInput{Name: "Profile Hero"}); err != nil {
		t.Fatalf("Characters.Create: %v", err)
	}
	_ = waitForPull(t, sp, win, connSnap, func(p scroll.Payload) bool {
		return p.Rebuilt && p.PreviousResponseID == ""
	}, "character change")

	recordAndVerifyResponse(t, sp, key, "resp-pb", win, connSnap)
	if _, err := sp.Promptbook.Create(ctx, promptbook.Input{Name: "Profile PB", Placement: "instruction", Text: "pb"}); err != nil {
		t.Fatalf("Promptbook.Create: %v", err)
	}
	_ = waitForPull(t, sp, win, connSnap, func(p scroll.Payload) bool {
		return p.Rebuilt && p.PreviousResponseID == ""
	}, "promptbook change")

	// A lorebook change that leaves the sent lore alone keeps the entry.
	recordAndVerifyResponse(t, sp, key, "resp-lore", win, connSnap)
	if _, err := sp.Lorebooks.CreateBook(ctx, lorebook.BookInput{Name: "Profile Book"}); err != nil {
		t.Fatalf("Lorebooks.CreateBook: %v", err)
	}
	time.Sleep(40 * time.Millisecond)
	afterBook, err := sp.Scroll.Pull(ctx, sp.promptSource, scroll.PullRequest{Window: win, Connection: connSnap})
	if err != nil || afterBook.Rebuilt || afterBook.PreviousResponseID != "resp-lore" {
		t.Fatalf("unused lorebook invalidated entry: rebuilt=%v prev=%q err=%v",
			afterBook.Rebuilt, afterBook.PreviousResponseID, err)
	}

	// quick_reply notifications do not affect prompts and never invalidate.
	recordAndVerifyResponse(t, sp, key, "resp-qr", win, connSnap)
	if _, err := sp.QuickReplies.Create(ctx, quickreply.Input{Name: "QR", Text: "hi"}); err != nil {
		t.Fatalf("QuickReplies.Create: %v", err)
	}
	time.Sleep(40 * time.Millisecond)
	afterQR, err := sp.Scroll.Pull(ctx, sp.promptSource, scroll.PullRequest{Window: win, Connection: connSnap})
	if err != nil {
		t.Fatalf("Pull after quick reply: %v", err)
	}
	if afterQR.Rebuilt || afterQR.PreviousResponseID != "resp-qr" {
		t.Fatalf("quick_reply invalidated entry: rebuilt=%v prev=%q", afterQR.Rebuilt, afterQR.PreviousResponseID)
	}

	// Profile config patch and seed reimport publish ChangeProfile.
	profileSnap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	recordAndVerifyResponse(t, sp, key, "resp-profile", win, connSnap)
	if _, err := sp.Profile.Patch(ctx, profileSnap.Revision, map[string]any{
		"prompting.scene.image_model": "img-model",
	}, nil); err != nil {
		t.Fatalf("Profile.Patch: %v", err)
	}
	_ = waitForPull(t, sp, win, connSnap, func(p scroll.Payload) bool {
		return p.Rebuilt && p.PreviousResponseID == ""
	}, "profile patch change")

	recordAndVerifyResponse(t, sp, key, "resp-seed", win, connSnap)
	if _, err := sp.Seeds.Reimport(ctx, []string{"prompting"}, nil); err != nil {
		t.Fatalf("Seeds.Reimport: %v", err)
	}
	_ = waitForPull(t, sp, win, connSnap, func(p scroll.Payload) bool {
		return p.Rebuilt && p.PreviousResponseID == ""
	}, "seed reimport change")

	// Connection edits and API edits publish ChangeConnection.
	recordAndVerifyResponse(t, sp, key, "resp-conn", win, connSnap)
	newContext := 9000
	if _, err := sp.Providers.UpdateConnection(ctx, conn.ID, conn.Revision, provider.ConnectionPatch{
		ContextSize: &newContext,
	}); err != nil {
		t.Fatalf("UpdateConnection: %v", err)
	}
	_ = waitForPull(t, sp, win, connSnap, func(p scroll.Payload) bool {
		return p.Rebuilt && p.PreviousResponseID == ""
	}, "connection update change")

	apiRow, err := sp.Providers.GetAPI(ctx, apiID)
	if err != nil {
		t.Fatalf("GetAPI: %v", err)
	}
	recordAndVerifyResponse(t, sp, key, "resp-api", win, connSnap)
	maxConc := 2
	if _, err := sp.Providers.UpdateAPI(ctx, apiID, apiRow.Revision, provider.APIPatch{
		MaxConcurrency: &maxConc,
	}); err != nil {
		t.Fatalf("UpdateAPI: %v", err)
	}
	_ = waitForPull(t, sp, win, connSnap, func(p scroll.Payload) bool {
		return p.Rebuilt && p.PreviousResponseID == ""
	}, "api update change")
}

func TestInternalSpaceResetProfileInvalidatesEntries(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "reset-inv-conn", 8192)
	created, err := sp.Chat.Create(ctx, chat.CreateInput{
		Name: "Reset Invalidation Chat", ConnectionID: conn.ID,
	})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	if _, err := sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{Role: "user", Text: "hello"}); err != nil {
		t.Fatalf("AppendRow: %v", err)
	}
	time.Sleep(40 * time.Millisecond)
	connSnap, err := sp.ScrollConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("ScrollConnection: %v", err)
	}
	connSnap.Scroll.Cache.PreviousResponseID = "on"
	win := scroll.Window{ChatID: created.ID, ConnID: conn.ID, Profile: scroll.ProfileScene, ScopeID: "main"}
	snap, err := sp.promptSource.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot: %v", err)
	}
	key, err := scroll.ResolveEntryKey(win, snap, connSnap)
	if err != nil {
		t.Fatalf("ResolveEntryKey: %v", err)
	}
	if _, err := sp.Scroll.Pull(ctx, sp.promptSource, scroll.PullRequest{Window: win, Connection: connSnap}); err != nil {
		t.Fatalf("initial Pull: %v", err)
	}
	recordAndVerifyResponse(t, sp, key, "resp-reset", win, connSnap)
	if err := sp.Seeds.ResetProfile(ctx, seed.ResetOptions{}); err != nil {
		t.Fatalf("ResetProfile: %v", err)
	}
	_ = waitForPull(t, sp, win, connSnap, func(p scroll.Payload) bool {
		return p.Rebuilt && p.PreviousResponseID == ""
	}, "profile reset change")
}

func TestInternalSecretAccountChangeInvalidatesEntries(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "secret-acct-conn", 8192)
	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Secret Account Chat", ConnectionID: conn.ID})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	if _, err := sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{Role: "user", Text: "hello"}); err != nil {
		t.Fatalf("AppendRow: %v", err)
	}
	time.Sleep(40 * time.Millisecond)
	connSnap, err := sp.ScrollConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("ScrollConnection: %v", err)
	}
	connSnap.Scroll.Cache.PreviousResponseID = "on"
	win := scroll.Window{ChatID: created.ID, ConnID: conn.ID, Profile: scroll.ProfileScene, ScopeID: "main"}
	snap, err := sp.promptSource.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot: %v", err)
	}
	key, err := scroll.ResolveEntryKey(win, snap, connSnap)
	if err != nil {
		t.Fatalf("ResolveEntryKey: %v", err)
	}
	if _, err := sp.Scroll.Pull(ctx, sp.promptSource, scroll.PullRequest{Window: win, Connection: connSnap}); err != nil {
		t.Fatalf("initial Pull: %v", err)
	}
	recordAndVerifyResponse(t, sp, key, "resp-secret", win, connSnap)
	if _, err := sp.Secrets.Set(ctx, "secret1", "plaintext2", "work"); err != nil {
		t.Fatalf("Secrets.Set account change: %v", err)
	}
	_ = waitForPull(t, sp, win, connSnap, func(p scroll.Payload) bool {
		return p.Rebuilt && p.PreviousResponseID == ""
	}, "secret account change")
	// The resolved provider identity includes the account label.
	updatedSnap, err := sp.ScrollConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("ScrollConnection after account change: %v", err)
	}
	if updatedSnap.ProviderIdentity == connSnap.ProviderIdentity {
		t.Fatal("secret account change did not split provider identity")
	}
}

func TestInternalDeleteConnectionReferenceGuard(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "guard-conn", 8192)
	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Guard Chat", ConnectionID: conn.ID})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	if err := sp.Providers.DeleteConnectionWithRevision(ctx, conn.ID, conn.Revision); err == nil {
		t.Fatal("referenced connection deleted")
	} else if !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("referenced delete err = %v, want conflict", err)
	}
	// Move chat off the connection; delete now succeeds.
	settings, err := sp.Chat.GetSettings(ctx, created.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, created.ID, settings.Revision, nil, []string{chat.SettingConnectionID}); err != nil {
		t.Fatalf("clear connection_id: %v", err)
	}
	if err := sp.Providers.DeleteConnectionWithRevision(ctx, conn.ID, conn.Revision); err != nil {
		t.Fatalf("unreferenced delete: %v", err)
	}
}

func TestInternalDeleteConnectionConcurrentChatReference(t *testing.T) {
	for i := 0; i < 5; i++ {
		setup := context.Background()
		sp, _, _, _ := newInternalSpace(t)
		apiID := seedProviderAPIInternal(t, sp)
		conn := createConnectionInternal(t, sp, apiID, "race-conn", 8192)
		created, err := sp.Chat.Create(setup, chat.CreateInput{Name: "Race Chat"})
		if err != nil {
			t.Fatalf("Chat.Create: %v", err)
		}
		settings, err := sp.Chat.GetSettings(setup, created.ID)
		if err != nil {
			t.Fatalf("GetSettings: %v", err)
		}
		// The limit covers the race only: opening the databases can be slow.
		ctx, cancel := context.WithTimeout(setup, 5*time.Second)
		defer cancel()
		var wg sync.WaitGroup
		var deleteErr, patchErr error
		wg.Add(2)
		go func() {
			defer wg.Done()
			deleteErr = sp.Providers.DeleteConnectionWithRevision(ctx, conn.ID, conn.Revision)
		}()
		go func() {
			defer wg.Done()
			_, patchErr = sp.Chat.PatchSettings(ctx, created.ID, settings.Revision, map[string]any{
				chat.SettingConnectionID: conn.ID,
			}, nil)
		}()
		done := make(chan struct{})
		go func() { wg.Wait(); close(done) }()
		select {
		case <-done:
		case <-ctx.Done():
			t.Fatalf("iter %d: concurrent delete/reference deadlocked", i)
		}
		nowSettings, err := sp.Chat.GetSettings(ctx, created.ID)
		if err != nil {
			t.Fatalf("GetSettings after race: %v", err)
		}
		ref, _ := nowSettings.Values[chat.SettingConnectionID].(string)
		_, getErr := sp.Providers.GetConnection(ctx, conn.ID)
		connExists := getErr == nil
		if strings.TrimSpace(ref) == conn.ID && !connExists {
			t.Fatalf("iter %d: dangling chat connection reference (deleteErr=%v patchErr=%v)", i, deleteErr, patchErr)
		}
		if connExists && patchErr == nil && strings.TrimSpace(ref) != conn.ID {
			t.Fatalf("iter %d: patch reported success without reference", i)
		}
	}
}

func TestInternalLibraryScrollChangeMapping(t *testing.T) {
	cases := []struct {
		kind string
		want scroll.ChangeKind
		ok   bool
	}{
		{"universe", scroll.ChangeCard, true},
		{"character", scroll.ChangeCharacter, true},
		{"promptbook", scroll.ChangePromptbook, true},
		{"lorebook", scroll.ChangeLorebook, true},
		{"quick_reply", "", false},
		{"other", "", false},
	}
	for _, tc := range cases {
		got, ok := libraryScrollChange(map[string]string{"kind": tc.kind, "id": "row-1"})
		if ok != tc.ok {
			t.Fatalf("%s ok = %v, want %v", tc.kind, ok, tc.ok)
		}
		if !ok {
			continue
		}
		if got.Kind != tc.want || got.ChatID != "" || got.RefID != "" || got.Action != "" {
			t.Fatalf("%s change = %+v, want profile-wide %s rebuild", tc.kind, got, tc.want)
		}
	}
	if _, ok := libraryScrollChange("not-a-map"); ok {
		t.Fatal("untyped library payload mapped")
	}
}

func recordAndVerifyResponse(
	t *testing.T,
	sp *Space,
	key scroll.EntryKey,
	responseID string,
	win scroll.Window,
	conn scroll.ConnectionSnapshot,
) scroll.Payload {
	t.Helper()
	sp.Scroll.RecordResponse(key, responseID)
	payload, err := sp.Scroll.Pull(context.Background(), sp.promptSource, scroll.PullRequest{
		Window: win, Connection: conn,
	})
	if err != nil {
		t.Fatalf("Pull after RecordResponse(%s): %v", responseID, err)
	}
	if payload.PreviousResponseID != responseID {
		t.Fatalf("PreviousResponseID = %q, want %q", payload.PreviousResponseID, responseID)
	}
	return payload
}

func waitForPull(
	t *testing.T,
	sp *Space,
	win scroll.Window,
	conn scroll.ConnectionSnapshot,
	cond func(scroll.Payload) bool,
	label string,
) scroll.Payload {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for {
		payload, err := sp.Scroll.Pull(context.Background(), sp.promptSource, scroll.PullRequest{
			Window: win, Connection: conn,
		})
		if err != nil {
			t.Fatalf("%s Pull: %v", label, err)
		}
		if cond(payload) {
			return payload
		}
		if time.Now().After(deadline) {
			t.Fatalf("%s did not occur in time; last payload rebuilt=%v cached=%v prev=%q warnings=%v",
				label, payload.Rebuilt, payload.Cached, payload.PreviousResponseID, payload.Warnings)
		}
		time.Sleep(5 * time.Millisecond)
	}
}
