package httpapi_test

import (
	"encoding/json"
	"net/http"
	"testing"
)

// TestScrollPreview pins the profile-level planner endpoint used by
// Settings → Scroll: the server fills the configured CT and lore ceiling.
func TestScrollPreview(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	body := `{"mcw":10000,"budget":{"mode":"simple","current_turn_tokens":500,"lore_percent":25}}`
	res := doJSON(t, http.MethodPost, ts.URL+"/scroll/preview", body)
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("preview = %d", res.StatusCode)
	}
	var report struct {
		MCW        int `json:"mcw"`
		AT         int `json:"at"`
		LoreBudget int `json:"lore_budget"`
		Hard       struct {
			CurrentTurn int `json:"current_turn"`
		} `json:"hard"`
	}
	if err := json.NewDecoder(res.Body).Decode(&report); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if report.MCW != 10000 || report.Hard.CurrentTurn != 500 {
		t.Fatalf("report = %+v", report)
	}
	if report.LoreBudget != 2500 {
		t.Fatalf("lore budget = %d, want 2500", report.LoreBudget)
	}
	if report.AT != 9500 {
		t.Fatalf("AT = %d, want 9500", report.AT)
	}
}
