package httpapi

import (
	"context"
	"net/http"

	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/scroll"
)

// previewScrollBudget plans a profile-level Scroll budget without a chat.
// Settings → Scroll sends its draft budget; the response is the same report
// the engine would produce, so the preview cannot drift from the allocator.
type scrollPreviewRequest struct {
	MCW         int               `json:"mcw"`
	Budget      defaults.Budget   `json:"budget"`
	Hard        scroll.BudgetHard `json:"hard"`
	LoreBudget  int               `json:"lore_budget"`
	LoreOverage int               `json:"lore_overage"`
}

func (h *handlers) previewScrollBudget(w http.ResponseWriter, r *http.Request) {
	route(w, r, http.StatusOK, func(_ context.Context, req scrollPreviewRequest) (any, error) {
		return scroll.PreviewBudget(req.MCW, req.Budget, req.Hard, req.LoreBudget, req.LoreOverage), nil
	})
}
