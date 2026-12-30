package httpapi

import (
	"context"
	"net/http"
	"slices"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/auth"
	"chronicles-decree/server/internal/config"
)

// Which interface someone lands in. Interfaces are the folders under themes/,
// each at its own address; the bare address of the server only points to one.
// Rules: docs/static-host.md.

// landingMark is added when nobody is signed in yet, so the interface that shows
// the login page knows to go on to the account's own one afterwards.
const landingMark = "landing=1"

// Why an installed interface cannot be used.
const (
	uiProblemAddress = "address" // built for a folder of another name
	uiProblemName    = "name"    // the server answers at that address itself
)

// UIInfo is one installed interface.
type UIInfo struct {
	ID string `json:"id"`
	// Shipped is the one the server came with: always there to choose.
	Shipped bool `json:"shipped"`
	// Hidden: an administrator took it off the list for accounts.
	Hidden bool `json:"hidden"`
	// Problem is why it cannot work: "address", "name" or "".
	Problem string `json:"problem"`
}

// UIsResponse is GET /uis.
type UIsResponse struct {
	// UIs are the ones the account can choose; administrators get all.
	UIs []UIInfo `json:"uis"`
	// Chosen is the account's own choice, empty without one. Landing is what it
	// gets: another one when the chosen is gone or was taken off the list.
	Chosen  string `json:"chosen"`
	Landing string `json:"landing"`
	// Start shows the login page and is what new accounts begin with. StartFixed:
	// a start option set it, so the setting has no effect.
	Start      string `json:"start"`
	StartFixed bool   `json:"start_fixed"`
	// OnlyAccount: there is one account, so its choice is also the start.
	OnlyAccount bool `json:"only_account"`
}

// AccountUIRequest is PUT /account/ui.
type AccountUIRequest struct {
	UI string `json:"ui"`
}

// RegisterUIRoutes registers the choice of the interface.
func RegisterUIRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	Register[NoRequest, UIsResponse](reg, http.MethodGet, "/uis",
		"List the installed interfaces and which one the account lands in", AccessSession, h.listUIs)

	Register[AccountUIRequest, AccountResponse](reg, http.MethodPut, "/account/ui",
		"Choose the interface the account lands in", AccessSession, h.setAccountUI)
}

// installedUIs is what the choice rests on, read anew each time.
type installedUIs struct {
	all     []UIInfo
	shipped string
	start   string
	sole    bool
}

func (u installedUIs) usable(id string) bool {
	return slices.ContainsFunc(u.all, func(ui UIInfo) bool { return ui.ID == id && ui.Problem == "" })
}

// choosable: one account alone has the server to itself, so nothing is hidden from it.
func (u installedUIs) choosable(ui UIInfo) bool {
	return ui.Problem == "" && (ui.Shipped || u.sole || !ui.Hidden)
}

// landing is the interface of an account with this choice, or of the login page.
func (u installedUIs) landing(chosen string) string {
	if chosen == "" {
		return u.start
	}
	if slices.ContainsFunc(u.all, func(ui UIInfo) bool { return ui.ID == chosen && u.choosable(ui) }) {
		return chosen
	}
	return u.shipped
}

func (s *Server) installedUIs(ctx context.Context) (installedUIs, error) {
	out := installedUIs{shipped: s.deps.ShippedUI, start: s.deps.ShippedUI, all: []UIInfo{}}
	if s.deps.Static == nil || s.deps.Resolver == nil || s.deps.Auth == nil {
		return out, nil
	}
	themes, err := s.deps.Static.Themes()
	if err != nil {
		return out, apperr.Internal(err)
	}
	values, err := s.deps.Resolver.Application(ctx)
	if err != nil {
		return out, err
	}
	accounts, err := s.deps.Auth.ListAccounts(ctx)
	if err != nil {
		return out, err
	}
	out.sole = len(accounts) == 1
	hidden := configStrings(values, "ui.hidden")
	for _, theme := range themes {
		ui := UIInfo{ID: theme.ID, Shipped: theme.ID == out.shipped, Hidden: slices.Contains(hidden, theme.ID)}
		switch {
		case s.apiFirstSegs[theme.ID]:
			ui.Problem = uiProblemName
		case theme.WrongAddress:
			ui.Problem = uiProblemAddress
		}
		out.all = append(out.all, ui)
	}
	start := s.deps.StartUI
	if start == "" {
		start, _ = configString(values, "ui.start")
	}
	if out.usable(start) {
		out.start = start
	}
	return out, nil
}

// newAccountUI is copied into an account when it is made.
func (s *Server) newAccountUI(ctx context.Context) (string, error) {
	uis, err := s.installedUIs(ctx)
	return uis.start, err
}

// toStartUI sends a browser that opened an address of no interface to the same
// page of the account's own one. The target lies in a folder that exists, where
// nothing redirects any more. Reports false when there is no such folder.
func (s *Server) toStartUI(w http.ResponseWriter, r *http.Request, requestID string, ci auth.ClientInfo) bool {
	if s.deps.ShippedUI == "" || !s.deps.Static.OutsideThemes(r.URL) {
		return false
	}
	uis, err := s.installedUIs(r.Context())
	if err != nil {
		s.logger().Warn("choice of the interface not read", "error", err)
	}
	c := &Call{Context: r.Context(), Client: ci, RequestID: requestID, ResponseWriter: w, Request: r, srv: s}
	s.tryStatusSession(c)
	id, query := uis.start, r.URL.RawQuery
	if c.Authenticated {
		id = uis.landing(c.Auth.Account.UI)
	} else if query == "" {
		query = landingMark
	} else {
		query += "&" + landingMark
	}
	if !uis.usable(id) {
		return false
	}
	target := "/" + id + r.URL.EscapedPath()
	if query != "" {
		target += "?" + query
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Location", target)
	w.WriteHeader(http.StatusFound)
	return true
}

func (h *handlers) listUIs(c *Call, _ NoRequest) (UIsResponse, error) {
	uis, err := c.srv.installedUIs(c.Context)
	if err != nil {
		return UIsResponse{}, err
	}
	account := c.Auth.Account
	if !account.IsAdmin {
		uis.all = slices.DeleteFunc(uis.all, func(ui UIInfo) bool { return !uis.choosable(ui) })
	}
	return UIsResponse{
		UIs: uis.all, Chosen: account.UI, Landing: uis.landing(account.UI),
		Start: uis.start, StartFixed: h.deps.StartUI != "", OnlyAccount: uis.sole,
	}, nil
}

func (h *handlers) setAccountUI(c *Call, req AccountUIRequest) (AccountResponse, error) {
	uis, err := c.srv.installedUIs(c.Context)
	if err != nil {
		return AccountResponse{}, err
	}
	if req.UI == "" || uis.landing(req.UI) != req.UI {
		return AccountResponse{}, apperr.Validation("this interface is not installed or not available", "ui")
	}
	if uis.sole && c.Auth.Account.IsAdmin {
		if err := h.setStartUI(c, req.UI); err != nil {
			return AccountResponse{}, err
		}
	}
	acct, err := h.deps.Auth.SetUI(c.Context, c.Auth, req.UI)
	if err != nil {
		return AccountResponse{}, err
	}
	return AccountResponse{Account: accountFromAuth(acct)}, nil
}

// setStartUI makes the login page follow the only account.
func (h *handlers) setStartUI(c *Call, ui string) error {
	revision, err := h.deps.SystemConfig.Revision(c.Context)
	if err != nil {
		return err
	}
	_, detail, err := h.applySystemConfig(c, SystemConfigPatchRequest{
		ExpectedRevision: revision,
		Patch:            map[string]any{"ui.start": ui},
		Clear:            []string{"ui.hidden"},
	})
	if err != nil {
		return err
	}
	detail["actor_id"] = c.Auth.Account.ID
	h.deps.Auth.RecordAudit(c.Context, c.Auth.Account.ID, auth.AuditEventSystemConfigPatched, detail)
	return nil
}

// ValidateUISettings refuses to hide the interface everyone starts with.
func ValidateUISettings(values map[string]any) error {
	start, _ := configString(values, "ui.start")
	if start != "" && slices.Contains(configStrings(values, "ui.hidden"), start) {
		return apperr.Validation("new accounts start with this interface, so it cannot be switched off", "ui.hidden")
	}
	return nil
}

func configStrings(values map[string]any, path string) []string {
	raw, _ := config.GetPath(values, path)
	list, _ := raw.([]any)
	out := []string{}
	for _, item := range list {
		if text, ok := item.(string); ok {
			out = append(out, text)
		}
	}
	return out
}
