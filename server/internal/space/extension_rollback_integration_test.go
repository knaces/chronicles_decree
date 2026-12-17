package space

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/extensions"
	"chronicles-decree/server/internal/universe"
)

func TestInternalSpaceCombinedPartyExtensionRollbackOnCreate(t *testing.T) {
	ctx := context.Background()
	sp, _, dataDir, accountID := newInternalSpace(t)
	if sp.Party == nil || sp.Extensions == nil {
		t.Fatal("space composition must wire both party and extension managers")
	}
	card, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "Rollback World",
		Data: universe.CardData{
			Extensions: []universe.ExtensionDefinition{{
				UID: "demo.stats",
				Raw: json.RawMessage(`{
					"ext_uid":"demo.stats","name":"Demo",
					"namespaces":[{"name":"stats"}],
					"init":{"stats":{"hero":{"hp":10},"sidekick":{"hp":5}}}
				}`),
			}},
		},
	})
	if err != nil {
		t.Fatalf("Universes.Create: %v", err)
	}
	// Each definition is valid under the manager caps (per-definition init rows
	// fit), but the chat-wide init row cap fails when InitTx plans the second
	// row inside the chat creation transaction.
	sp.Extensions.SetCaps(extensions.Caps{ChatRows: 1})
	if got := sp.Extensions.Caps().ChatRows; got != 1 {
		t.Fatalf("extension chat rows cap = %d, want 1", got)
	}
	// Chat create runs the party init hook and the extension init hook inside
	// the same chat transaction; the too-small chat row cap fails extension init.
	if _, err := sp.Chat.Create(ctx, chat.CreateInput{
		Name: "Should Rollback", UniverseID: card.ID,
	}); !apperr.Is(err, apperr.CodeExtensionTooLarge) {
		t.Fatalf("Chat.Create with failing extension init err = %v, want extension_too_large", err)
	}
	chats, err := sp.Chat.List(ctx)
	if err != nil {
		t.Fatalf("Chat.List: %v", err)
	}
	if len(chats) != 0 {
		t.Fatalf("failed create left profile chat registry rows: %+v", chats)
	}
	entries, err := os.ReadDir(ChatDir(dataDir, accountID))
	if err != nil {
		if !os.IsNotExist(err) {
			t.Fatalf("ReadDir chat dir: %v", err)
		}
	} else {
		for _, entry := range entries {
			if strings.HasPrefix(entry.Name(), "Chat_") {
				t.Fatalf("failed create left chat database/sidecar file %q", entry.Name())
			}
		}
	}
}
