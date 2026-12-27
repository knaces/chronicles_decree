package httpapi

import (
	"context"
	"net"
	"net/netip"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chatgpt"
)

// ChatGPTSignInDTO is one ChatGPT account. It never carries a token.
type ChatGPTSignInDTO struct {
	SecretName  string `json:"secret_name"`
	Email       string `json:"email"`
	SignedIn    bool   `json:"signed_in"`
	PlanAllowed bool   `json:"plan_allowed"`
}

// ChatGPTSignInsResponse is GET /chatgpt/sign-ins.
type ChatGPTSignInsResponse struct {
	SignIns []ChatGPTSignInDTO `json:"sign_ins"`
}

// ChatGPTStartRequest is POST /chatgpt/sign-ins.
type ChatGPTStartRequest struct {
	SecretName string `json:"secret_name,omitempty"`
}

// ChatGPTFinishRequest is POST /chatgpt/attempts/{id}/finish.
type ChatGPTFinishRequest struct {
	Address string `json:"address"`
}

// ChatGPTAttemptResponse is a started sign-in: waiting, done, or failed.
type ChatGPTAttemptResponse struct {
	ID         string `json:"id"`
	URL        string `json:"url"`
	State      string `json:"state"`
	Error      string `json:"error"`
	SecretName string `json:"secret_name"`
	// SameComputer is whether the browser runs on the server's computer, where
	// the sign-in finishes by itself.
	SameComputer bool `json:"same_computer"`
}

// ChatGPTSignOutResponse is DELETE /chatgpt/sign-ins/{name}.
type ChatGPTSignOutResponse struct {
	// Confirmed is false when ChatGPT could not be told.
	Confirmed bool `json:"confirmed"`
}

func chatGPTAttemptFrom(c *Call, a chatgpt.Attempt) ChatGPTAttemptResponse {
	return ChatGPTAttemptResponse{
		ID: a.ID, URL: a.URL, State: a.State, Error: a.Error, SecretName: a.SecretName,
		SameComputer: onThisComputer(c.Client.IP),
	}
}

// onThisComputer reports an address of the computer the server runs on.
func onThisComputer(ip string) bool {
	addr, err := netip.ParseAddr(ip)
	if err != nil {
		return false
	}
	addr = addr.Unmap()
	if addr.IsLoopback() {
		return true
	}
	own, _ := net.InterfaceAddrs()
	for _, each := range own {
		if prefix, err := netip.ParsePrefix(each.String()); err == nil && prefix.Addr().Unmap() == addr {
			return true
		}
	}
	return false
}

func (h *handlers) listChatGPTSignIns(c *Call, _ NoRequest) (ChatGPTSignInsResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return ChatGPTSignInsResponse{}, err
	}
	rows, err := c.Space.Providers.ChatGPT.List(c.Context)
	if err != nil {
		return ChatGPTSignInsResponse{}, err
	}
	out := make([]ChatGPTSignInDTO, 0, len(rows))
	for _, row := range rows {
		out = append(out, ChatGPTSignInDTO(row))
	}
	return ChatGPTSignInsResponse{SignIns: out}, nil
}

func (h *handlers) startChatGPTSignIn(c *Call, req ChatGPTStartRequest) (ChatGPTAttemptResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return ChatGPTAttemptResponse{}, err
	}
	a, err := c.Space.Providers.ChatGPT.Start(c.Context, req.SecretName)
	if err != nil {
		return ChatGPTAttemptResponse{}, err
	}
	return chatGPTAttemptFrom(c, a), nil
}

func (h *handlers) chatGPTAttempt(c *Call, _ NoRequest) (ChatGPTAttemptResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return ChatGPTAttemptResponse{}, err
	}
	a, err := c.Space.Providers.ChatGPT.Status(c.Params["id"])
	if err != nil {
		return ChatGPTAttemptResponse{}, err
	}
	return chatGPTAttemptFrom(c, a), nil
}

func (h *handlers) finishChatGPTSignIn(c *Call, req ChatGPTFinishRequest) (ChatGPTAttemptResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return ChatGPTAttemptResponse{}, err
	}
	a, err := c.Space.Providers.ChatGPT.Finish(c.Context, c.Params["id"], req.Address)
	if err != nil {
		return ChatGPTAttemptResponse{}, err
	}
	return chatGPTAttemptFrom(c, a), nil
}

func (h *handlers) cancelChatGPTSignIn(c *Call, _ Empty) (Empty, error) {
	if err := requireProvidersSpace(c); err != nil {
		return Empty{}, err
	}
	c.Space.Providers.ChatGPT.Cancel(c.Params["id"])
	return Empty{}, nil
}

func (h *handlers) signOutChatGPT(c *Call, _ Empty) (ChatGPTSignOutResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return ChatGPTSignOutResponse{}, err
	}
	forget := func(ctx context.Context, name string) error {
		err := c.Space.Secrets.Delete(ctx, name, c.Space.Providers)
		if apperr.Is(err, apperr.CodeConflict) {
			return nil // an API still names it: kept for the next sign-in
		}
		return err
	}
	confirmed, err := c.Space.Providers.ChatGPT.SignOut(c.Context, c.Params["name"], forget)
	if err != nil {
		return ChatGPTSignOutResponse{}, err
	}
	return ChatGPTSignOutResponse{Confirmed: confirmed}, nil
}
