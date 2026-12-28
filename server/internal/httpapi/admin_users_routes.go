package httpapi

import (
	"net/http"
	"sort"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/syscontrol"
	"chronicles-decree/server/internal/usage"
)

// AccountStats is what an administrator sees of an account: counts and sizes,
// never names or content of what it holds.
type AccountStats struct {
	AccountID string `json:"account_id"`
	// LastActiveAt is the last sign-in or session renewal; 0 when none is on record.
	LastActiveAt int64 `json:"last_active_at"`
	Devices      int   `json:"devices"` // sessions that are signed in
	Chats        int   `json:"chats"`
	Bytes        int64 `json:"bytes"` // all files of the account
}

// AccountStatsResponse is GET /admin/account-stats.
type AccountStatsResponse struct {
	Accounts []AccountStats `json:"accounts"`
}

// AccountUsageResponse is GET /admin/accounts/{id}/usage.
type AccountUsageResponse struct {
	Totals usage.UsageTotals `json:"totals"`
}

// SignOutAccountResponse is POST /admin/accounts/{id}/sign-out.
type SignOutAccountResponse struct {
	Revoked int64 `json:"revoked"`
}

// AccountLoad is one account that has a window open or work under way.
type AccountLoad struct {
	AccountID string `json:"account_id"`
	Online    bool   `json:"online"`
	Running   int    `json:"running"`
	Waiting   int    `json:"waiting"`
}

// AdminLoadResponse is GET /admin/load.
type AdminLoadResponse struct {
	At       int64                 `json:"at"`
	Server   syscontrol.ServerLoad `json:"server"`
	Accounts []AccountLoad         `json:"accounts"`
}

// RegisterAdminUsersRoutes registers what administrators see of accounts
// beside the account records themselves.
func RegisterAdminUsersRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	Register[NoRequest, AccountStatsResponse](reg, http.MethodGet, "/admin/account-stats",
		"Last activity, signed-in devices, chats and storage of every account", AccessAdmin, h.accountStats)

	Register[NoRequest, AccountUsageResponse](reg, http.MethodGet, "/admin/accounts/{id}/usage",
		"Totals of the model calls an account has on record", AccessAdmin, h.accountUsage)

	Register[Empty, SignOutAccountResponse](reg, http.MethodPost, "/admin/accounts/{id}/sign-out",
		"Sign an account out on every device", AccessAdmin, h.signOutAccount)

	Register[NoRequest, AdminLoadResponse](reg, http.MethodGet, "/admin/load",
		"Running and waiting work per account and what the server uses", AccessAdmin, h.adminLoad)
}

func (h *handlers) accountStats(c *Call, _ NoRequest) (AccountStatsResponse, error) {
	accounts, err := h.deps.Auth.ListAccounts(c.Context)
	if err != nil {
		return AccountStatsResponse{}, err
	}
	activity, err := h.deps.Auth.AccountActivity(c.Context)
	if err != nil {
		return AccountStatsResponse{}, err
	}
	out := AccountStatsResponse{Accounts: make([]AccountStats, 0, len(accounts))}
	for _, a := range accounts {
		chats, bytes, err := h.deps.Spaces.AccountSize(a.ID)
		if err != nil {
			return AccountStatsResponse{}, err
		}
		out.Accounts = append(out.Accounts, AccountStats{
			AccountID: a.ID, LastActiveAt: activity[a.ID].LastActiveAt, Devices: activity[a.ID].Devices,
			Chats: chats, Bytes: bytes,
		})
	}
	return out, nil
}

func (h *handlers) accountUsage(c *Call, _ NoRequest) (AccountUsageResponse, error) {
	totals, err := h.deps.Spaces.AccountUsage(c.Context, c.Params["id"])
	return AccountUsageResponse{Totals: totals}, err
}

func (h *handlers) signOutAccount(c *Call, _ Empty) (SignOutAccountResponse, error) {
	revoked, err := h.deps.Auth.SignOutAccount(c.Context, c.Auth, c.Params["id"])
	if err != nil {
		return SignOutAccountResponse{}, err
	}
	c.endRevokedStreams()
	return SignOutAccountResponse{Revoked: revoked}, nil
}

func (h *handlers) adminLoad(c *Call, _ NoRequest) (AdminLoadResponse, error) {
	out := AdminLoadResponse{At: time.Now().UnixMilli(), Server: syscontrol.ReadLoad(h.deps.Spaces.DataDir()), Accounts: []AccountLoad{}}
	online := c.srv.streams.accounts()
	load := h.deps.Spaces.Load()
	for id := range load {
		online[id] = online[id]
	}
	for id, on := range online {
		out.Accounts = append(out.Accounts, AccountLoad{AccountID: id, Online: on, Running: load[id].Running, Waiting: load[id].Waiting})
	}
	sort.Slice(out.Accounts, func(i, k int) bool { return out.Accounts[i].AccountID < out.Accounts[k].AccountID })
	return out, nil
}

// endAccountUse signs an account out and stops its work, before it is deleted.
func (h *handlers) endAccountUse(c *Call, id string) error {
	if _, err := h.deps.Auth.SignOutAccount(c.Context, c.Auth, id); err != nil {
		return err
	}
	c.endRevokedStreams()
	return h.deps.Spaces.StopWork(c.Context, id)
}

// deleteWait is how long a delete waits for the account's last requests and
// stopped work to end.
const deleteWait = 10 * time.Second

// whenIdle runs op again while the account's space is still in use.
func whenIdle(c *Call, op func() error) error {
	for deadline := time.Now().Add(deleteWait); ; {
		err := op()
		if !apperr.Is(err, apperr.CodeBusy) || time.Now().After(deadline) {
			return err
		}
		select {
		case <-c.Context.Done():
			return c.Context.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
}
