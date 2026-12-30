package httpapi_test

import (
	"net/http"
	"testing"
	"time"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/provider"
)

func (f *e2eFixture) appendRowPair(t *testing.T, chatID string) {
	f.appendRow(t, chatID, chatRow("user", "Scene"))
	f.appendRow(t, chatID, chatRow("assistant", "Main reply"))
}

func chatRow(role, text string) chat.RowInput {
	in := chat.RowInput{Role: role, Text: text}
	if role == "assistant" {
		in.Meta = chat.RowMeta{Phase: "reply"}
	}
	return in
}

// Bob waits for the connection Alice holds; Cara's own connection is idle, so
// Cara speaks at once wherever the roster lists the three.
func TestPartyWaitsPerConnection(t *testing.T) {
	for _, order := range [][]string{{"Alice", "Cara", "Bob"}, {"Alice", "Bob", "Cara"}} {
		t.Run(order[1]+" second", func(t *testing.T) { partyOrder(t, order) })
	}
}

func partyOrder(t *testing.T, order []string) {
	f := newE2EFixture(t)
	other, err := f.sp.Providers.CreateAPI(f.ctx, provider.APIInput{Name: "Other", Protocol: "openai", BaseURL: f.fake.URL(), EndpointMode: "api", AuthMode: "bearer"})
	if err != nil {
		t.Fatal(err)
	}
	conn2, err := f.sp.Providers.CreateConnection(f.ctx, provider.ConnectionInput{Name: "second", Type: "chat", APIID: other.ID, Model: "gpt-other", ContextSize: 8192})
	if err != nil {
		t.Fatal(err)
	}
	members := []map[string]any{}
	gate := f.fake.NewGate()
	for _, n := range order {
		m := e2ePartyMember(n, "", true, []string{"probability:1"})
		if n == "Cara" {
			m["connection_id"] = conn2.ID
		}
		m["overrides"] = map[string]any{"instruction_append": "MARK-" + n}
		members = append(members, m)
		r := e2eReply{Match: "MARK-" + n, Events: []e2eEvent{{Kind: "text", Text: n}}}
		if n == "Alice" {
			r.AfterEvent, r.AfterGate = 1, gate
		}
		f.fake.Queue(r)
	}
	chatID := f.newChat(t, "order")
	f.appendRowPair(t, chatID)
	f.putParty(t, chatID, "parallel", "off", members)
	f.submitAction(t, chatID, "party", map[string]any{}, "o").expect(t, http.StatusAccepted)
	f.fake.WaitRequests(t, 1)
	time.Sleep(700 * time.Millisecond)
	if n := f.fake.RequestCount(); n < 2 {
		t.Errorf("order %v: requests while Alice streams = %d, want 2", order, n)
	}
	gate.Close()
	f.fake.WaitRequests(t, 3)
}

// The main reply hits one transient refusal, succeeds on retry, then the party runs.
func TestPartyStaysParallelAfterOneRefusal(t *testing.T) {
	for name, status := range map[string]int{"control": 0, "429": 429, "500": 500} {
		t.Run(name, func(t *testing.T) {
			f := newE2EFixture(t)
			zero := 0
			if _, err := f.sp.Providers.UpdateAPI(f.ctx, f.api.ID, f.api.Revision, provider.APIPatch{MaxConcurrency: &zero}); err != nil {
				t.Fatal(err)
			}
			if _, err := f.sp.Providers.UpdateConnection(f.ctx, f.conn.ID, f.conn.Revision, provider.ConnectionPatch{MaxConcurrency: &zero}); err != nil {
				t.Fatal(err)
			}
			chatID, _ := f.newMarkedParty(t, "after", "off", "Alice", "Bob", "Cara")
			gate := f.fake.NewGate()
			main := 1
			if status != 0 {
				f.fake.Queue(e2eReply{Status: status})
				main = 2
			}
			f.fake.Queue(e2eReply{Events: []e2eEvent{{Kind: "text", Text: "Main."}}})
			for _, n := range []string{"Alice", "Bob", "Cara"} {
				f.fake.Queue(e2eReply{Match: "MARK-" + n, Events: []e2eEvent{{Kind: "text", Text: n}}, AfterEvent: 1, AfterGate: gate})
			}
			f.submitAction(t, chatID, "send", map[string]any{"text": "go"}, "s").expect(t, http.StatusAccepted)
			f.fake.WaitRequests(t, main+1)
			time.Sleep(700 * time.Millisecond)
			if n := f.fake.RequestCount() - main; n != 3 {
				t.Errorf("uncapped party members streaming together = %d, want 3", n)
			}
			gate.Close()
			f.fake.WaitRequests(t, main+3)
		})
	}
}
