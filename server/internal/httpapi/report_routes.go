package httpapi

import (
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"os/user"
	"runtime"
	"strings"
	"time"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chatgpt"
	"chronicles-decree/server/internal/report"
	"chronicles-decree/server/internal/usage"
)

// report_routes.go gathers what a problem report is made from. The report goes
// back to the user who asked for it and nowhere else.

// reportCalls bounds the calls of one job in a report.
const reportCalls = 5

// ProblemReportRequest names what the report is about: one recorded call, the
// calls of a job, the last call of a chat if it failed (the chat alone), or a
// connection or API alone.
type ProblemReportRequest struct {
	ChatID       string `json:"chat_id,omitempty"`
	CallID       string `json:"call_id,omitempty"`
	JobID        string `json:"job_id,omitempty"`
	ConnectionID string `json:"connection_id,omitempty"`
	APIID        string `json:"api_id,omitempty"`
	// Problem is the message the user saw.
	Problem string `json:"problem,omitempty"`
	// IncludeTexts leaves chat texts and story names in.
	IncludeTexts bool `json:"include_texts,omitempty"`
}

// ProblemReportResponse is the report as Markdown.
type ProblemReportResponse struct {
	Text string `json:"text"`
}

// RegisterReportRoutes registers the problem report.
func RegisterReportRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}
	Register[ProblemReportRequest, ProblemReportResponse](reg, http.MethodPost, "/report",
		"Write a problem report from recorded calls and settings, without private data; nothing is stored or sent", AccessSession, h.problemReport)
}

func (h *handlers) problemReport(c *Call, req ProblemReportRequest) (ProblemReportResponse, error) {
	ledger, err := usageLedger(c)
	if err != nil {
		return ProblemReportResponse{}, err
	}
	now := time.Now
	if h.deps.Clock != nil {
		now = h.deps.Clock
	}
	in := report.Input{
		Version: h.deps.Version, System: runtime.GOOS + "/" + runtime.GOARCH, UserAgent: c.Request.UserAgent(),
		Now: now(), Texts: req.IncludeTexts, Problem: req.Problem,
	}
	if in.KeepDays, err = c.Space.DetailsDays(c.Context); err != nil {
		return ProblemReportResponse{}, err
	}
	if req.ChatID != "" {
		if _, err := c.Space.Chat.Get(c.Context, req.ChatID); err != nil {
			return ProblemReportResponse{}, err
		}
	}
	switch {
	case req.CallID != "":
		detail, err := ledger.Detail(c.Context, req.ChatID, req.CallID)
		if err != nil {
			return ProblemReportResponse{}, err
		}
		in.Calls = []usage.UsageDetail{detail}
	case req.JobID != "":
		if in.Calls, err = ledger.JobDetails(c.Context, req.ChatID, req.JobID, reportCalls); err != nil {
			return ProblemReportResponse{}, err
		}
		in.Missing = len(in.Calls) == 0
	case req.ChatID != "" && req.ConnectionID == "" && req.APIID == "":
		if in.Calls, err = ledger.LastFailure(c.Context, req.ChatID); err != nil {
			return ProblemReportResponse{}, err
		}
		in.Missing = len(in.Calls) == 0
	}
	if req.ConnectionID == "" && len(in.Calls) > 0 {
		req.ConnectionID = in.Calls[0].Call.ConnectionID
	}
	if err := reportConnection(c, req, &in); err != nil {
		return ProblemReportResponse{}, err
	}
	if err := reportNames(c, req.ChatID, &in); err != nil {
		return ProblemReportResponse{}, err
	}
	return ProblemReportResponse{Text: report.Build(in)}, nil
}

// reportConnection adds the settings in question, and the keys and addresses of
// every API, so that none of them can stand anywhere in the report. A key that
// cannot be read fails the report: it could not be looked for.
func reportConnection(c *Call, req ProblemReportRequest, in *report.Input) error {
	providers := c.Space.Providers
	if req.ConnectionID != "" {
		conn, err := providers.GetConnection(c.Context, req.ConnectionID)
		if err == nil {
			in.Connection, req.APIID = &conn, conn.APIID
		} else if !apperr.Is(err, apperr.CodeNotFound) { // deleted since
			return err
		}
	}
	apis, err := providers.ListAPIs(c.Context)
	if err != nil {
		return err
	}
	var labels []string
	for _, row := range apis {
		if row.ID == req.APIID {
			in.API = &row
		}
		in.Hosts = append(in.Hosts, row.FixedHost, hostOf(row.BaseURL))
		labels = append(labels, row.Name, row.SecretName)
		in.Secrets = append(in.Secrets, headerValues(row.ExtraHeaders)...)
	}
	connections, err := providers.ListConnections(c.Context, "")
	if err != nil {
		return err
	}
	for _, conn := range connections {
		if !report.IsPublicLabel(conn.Name, conn.Model) {
			in.Names = append(in.Names, conn.Name)
		}
		in.Secrets = append(in.Secrets, headerValues(conn.ExtraHeaders)...)
	}
	secrets, err := c.Space.Secrets.List(c.Context)
	if err != nil {
		return err
	}
	for _, secret := range secrets {
		value, account, err := c.Space.Secrets.Decrypt(c.Context, secret.Name)
		if err != nil {
			return err
		}
		labels = append(labels, account)
		if chatgpt.IsSecret(secret.Name) {
			tokens, email := signInParts(value)
			in.Secrets, in.Names = append(in.Secrets, tokens...), append(in.Names, email)
			continue
		}
		in.Secrets = append(in.Secrets, value)
	}
	for _, label := range labels {
		if !report.IsPublicLabel(label, "") {
			in.Names = append(in.Names, label)
		}
	}
	return nil
}

// headerValues leaves out short values such as "true", which say nothing and
// would be blanked everywhere.
func headerValues(headers map[string]string) []string {
	var out []string
	for name, value := range headers {
		if len(value) >= 8 || api.LooksSecret(name, value) {
			out = append(out, value)
		}
	}
	return out
}

// signInParts splits a stored ChatGPT sign-in into its tokens and address.
func signInParts(stored string) (tokens []string, email string) {
	var fields map[string]any
	if json.Unmarshal([]byte(stored), &fields) != nil {
		return []string{stored}, ""
	}
	for _, value := range fields {
		if text, ok := value.(string); ok && len(text) >= 8 {
			tokens = append(tokens, text)
		}
	}
	email, _ = fields["email"].(string)
	return tokens, email
}

func hostOf(address string) string {
	u, err := url.Parse(address)
	if err != nil {
		return ""
	}
	return u.Hostname()
}

// reportNames adds the names that must not stand in a report.
func reportNames(c *Call, chatID string, in *report.Input) error {
	account := c.Auth.Account
	in.Names = append(in.Names, account.Username, account.DisplayName)
	if host, err := os.Hostname(); err == nil {
		in.Names = append(in.Names, host)
	}
	if u, err := user.Current(); err == nil {
		in.Names = append(in.Names, u.Name, u.Username[strings.LastIndexAny(u.Username, `\/`)+1:])
	}
	if in.Texts {
		return nil
	}
	if chatID != "" {
		chat, err := c.Space.Chat.Get(c.Context, chatID)
		if err != nil {
			return err
		}
		in.StoryNames = append(in.StoryNames, chat.Name)
	}
	characters, err := c.Space.Characters.List(c.Context)
	if err != nil {
		return err
	}
	for _, sheet := range characters {
		in.StoryNames = append(in.StoryNames, sheet.Name, sheet.DisplayName)
	}
	universes, err := c.Space.Universes.List(c.Context)
	if err != nil {
		return err
	}
	for _, card := range universes {
		in.StoryNames = append(in.StoryNames, card.Name, card.DisplayName)
	}
	return nil
}
