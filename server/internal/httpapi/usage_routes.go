package httpapi

// usage_routes.go exposes the provider call ledger: one chat's overview and
// calls, one call's sent request, and totals across chats.

import (
	"net/http"
	"sort"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/usage"
)

// UsageChatTotals is one chat's totals in the cross-chat comparison.
type UsageChatTotals struct {
	ChatID string            `json:"chat_id"`
	Name   string            `json:"name"`
	Totals usage.UsageTotals `json:"totals"`
}

// UsageSummaryResponse compares usage across the profile's chats. Other is the
// calls that belong to no chat; Totals covers both.
type UsageSummaryResponse struct {
	Totals usage.UsageTotals `json:"totals"`
	Chats  []UsageChatTotals `json:"chats"`
	Other  usage.UsageTotals `json:"other"`
}

// RegisterUsageRoutes registers the read-only usage routes.
func RegisterUsageRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	Register[NoRequest, usage.UsageOverview](reg, http.MethodGet, "/chats/{id}/usage",
		"Get one chat's model call usage overview and calls", AccessSession, h.chatUsage)

	Register[NoRequest, usage.UsageDetail](reg, http.MethodGet, "/chats/{id}/usage/{call}",
		"Get one recorded model call with the request that was sent", AccessSession, h.chatUsageCall)

	Register[NoRequest, UsageSummaryResponse](reg, http.MethodGet, "/usage",
		"Compare model call usage across chats", AccessSession, h.usageSummary)

	Register[NoRequest, usage.UsageOverview](reg, http.MethodGet, "/usage/other",
		"Get the usage of model calls that belong to no chat", AccessSession, h.otherUsage)

	Register[NoRequest, usage.UsageDetail](reg, http.MethodGet, "/usage/other/{call}",
		"Get one recorded call that belongs to no chat, with the request that was sent", AccessSession, h.otherUsageCall)
}

func usageLedger(c *Call) (*usage.Ledger, error) {
	sp, err := promptSpace(c)
	if err != nil {
		return nil, err
	}
	if sp.Usage == nil {
		return nil, apperr.NotConfigured("usage ledger is not configured")
	}
	return sp.Usage, nil
}

func (h *handlers) chatUsage(c *Call, _ NoRequest) (usage.UsageOverview, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return usage.UsageOverview{}, err
	}
	ledger, err := usageLedger(c)
	if err != nil {
		return usage.UsageOverview{}, err
	}
	if _, err := c.Space.Chat.Get(c.Context, chatID); err != nil {
		return usage.UsageOverview{}, err
	}
	return ledger.Overview(c.Context, chatID)
}

func (h *handlers) chatUsageCall(c *Call, _ NoRequest) (usage.UsageDetail, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return usage.UsageDetail{}, err
	}
	ledger, err := usageLedger(c)
	if err != nil {
		return usage.UsageDetail{}, err
	}
	if _, err := c.Space.Chat.Get(c.Context, chatID); err != nil {
		return usage.UsageDetail{}, err
	}
	return ledger.Detail(c.Context, chatID, c.Params["call"])
}

func (h *handlers) otherUsage(c *Call, _ NoRequest) (usage.UsageOverview, error) {
	ledger, err := usageLedger(c)
	if err != nil {
		return usage.UsageOverview{}, err
	}
	return ledger.Overview(c.Context, "")
}

func (h *handlers) otherUsageCall(c *Call, _ NoRequest) (usage.UsageDetail, error) {
	ledger, err := usageLedger(c)
	if err != nil {
		return usage.UsageDetail{}, err
	}
	return ledger.Detail(c.Context, "", c.Params["call"])
}

func (h *handlers) usageSummary(c *Call, _ NoRequest) (UsageSummaryResponse, error) {
	ledger, err := usageLedger(c)
	if err != nil {
		return UsageSummaryResponse{}, err
	}
	chats, err := c.Space.Chat.List(c.Context)
	if err != nil {
		return UsageSummaryResponse{}, err
	}
	out := UsageSummaryResponse{Chats: []UsageChatTotals{}}
	for _, item := range chats {
		totals, err := ledger.Totals(c.Context, item.ID)
		if err != nil {
			if chat.Skip(item.ID, err) {
				continue
			}
			return UsageSummaryResponse{}, err
		}
		if totals.Calls == 0 {
			continue
		}
		out.Chats = append(out.Chats, UsageChatTotals{ChatID: item.ID, Name: item.Name, Totals: totals})
		out.Totals.Merge(totals)
	}
	if out.Other, err = ledger.Totals(c.Context, ""); err != nil {
		return UsageSummaryResponse{}, err
	}
	out.Totals.Merge(out.Other)
	sort.SliceStable(out.Chats, func(i, j int) bool {
		return out.Chats[i].Totals.EstPromptTokens > out.Chats[j].Totals.EstPromptTokens
	})
	return out, nil
}
