// Package report writes the problem report a user makes by hand: one Markdown
// text for people and language models, from what the app already recorded. It
// stores and sends nothing.
package report

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"time"

	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/usage"
)

// Input is everything a report is made from. Secrets, Hosts, Names and
// StoryNames are only used to find and remove them.
type Input struct {
	Version   string
	System    string
	UserAgent string
	Now       time.Time
	// Texts leaves chat texts and story names in.
	Texts bool
	// Problem is the message the user saw.
	Problem string
	// Calls are the recorded calls, newest first.
	Calls []usage.UsageDetail
	// Missing says that a recorded call was asked for and none was found.
	Missing    bool
	API        *provider.API
	Connection *provider.Connection
	KeepDays   int

	Secrets    []string
	Hosts      []string
	Names      []string
	StoryNames []string
}

// Build writes the report.
func Build(in Input) string {
	r := newRedactor(in)
	// The requests first: what they said must not come back in an error text.
	requests := make([]string, len(in.Calls))
	for i, call := range in.Calls {
		if len(call.Request) > 0 {
			requests[i] = r.document(call.Request)
		}
	}
	settings := connectionSettings(r, in.API, in.Connection)

	var out strings.Builder
	section(&out, "App",
		"Chronicles Decree "+in.Version,
		"Server: "+in.System,
		"Browser: "+browser(in.UserAgent),
		"Written: "+in.Now.UTC().Format("2006-01-02 15:04 UTC"),
	)
	if text := r.message(in.Problem); text != "" {
		section(&out, "Message shown")
		block(&out, "text", text)
	}
	if settings != "" {
		out.WriteString(settings)
	}
	if in.Missing {
		section(&out, "Model call", "None is recorded for this. It failed before a call was made, or the record is gone.")
	}
	for i, call := range in.Calls {
		title := "Model call"
		if len(in.Calls) > 1 {
			title = fmt.Sprintf("Model call %d of %d, newest first", i+1, len(in.Calls))
		}
		section(&out, title, callLines(r, call.Call)...)
		if call.Call.Error != "" {
			out.WriteString("\nError:\n")
			block(&out, "text", r.message(call.Call.Error))
		}
		if len(call.Call.RawUsage) > 0 {
			out.WriteString("\nUsage as the provider reported it:\n")
			block(&out, "json", r.document(call.Call.RawUsage))
		}
		switch {
		case requests[i] != "":
			out.WriteString("\nRequest as sent:\n")
			block(&out, "json", requests[i])
		case call.Call.DetailsExpired:
			fmt.Fprintf(&out, "\nThe request and the error text had expired: they are kept for %d days.\n", in.KeepDays)
		default:
			out.WriteString("\nThe request is not kept: only the newest ones are, and none for speech and lore matching.\n")
		}
	}
	section(&out, "What was left out")
	if in.Texts {
		out.WriteString("Keys, addresses, account names, file paths and pictures. Chat texts are included because the user chose so.\n")
	} else {
		out.WriteString("Keys, addresses, account names, file paths, chat texts and pictures. Texts are shown by their length.\n")
	}
	return strings.TrimSpace(out.String()) + "\n"
}

func section(out *strings.Builder, title string, lines ...string) {
	out.WriteString("\n## " + title + "\n\n")
	for _, line := range lines {
		if line != "" {
			out.WriteString("- " + line + "\n")
		}
	}
}

// block fences a text; its own fences are broken up so that it cannot end it.
func block(out *strings.Builder, kind, text string) {
	out.WriteString("```" + kind + "\n" + strings.ReplaceAll(text, "```", "` ` `") + "\n```\n")
}

func connectionSettings(r *redactor, apiRow *provider.API, conn *provider.Connection) string {
	if apiRow == nil && conn == nil {
		return ""
	}
	var out strings.Builder
	var lines []string
	if apiRow != nil {
		address := apiRow.BaseURL
		if address == "" && apiRow.FixedHost != "" {
			address = fmt.Sprintf("http://%s:%d", apiRow.FixedHost, apiRow.FixedPort)
		}
		lines = append(lines, "Protocol: "+r.identity(apiRow.Protocol))
		if address != "" {
			lines = append(lines, "Address: "+r.identity(address))
		}
		key := "no key"
		if apiRow.SecretName != "" {
			key = "a key is set"
		}
		lines = append(lines, "Login: "+r.identity(apiRow.AuthMode)+", "+key)
		if apiRow.MaxConcurrency > 0 {
			lines = append(lines, fmt.Sprintf("Requests at once for the API: %d", apiRow.MaxConcurrency))
		}
	}
	settings := map[string]any{}
	if apiRow != nil && len(apiRow.ExtraHeaders) > 0 {
		settings["api"] = map[string]any{"extra_headers": apiRow.ExtraHeaders}
	}
	if conn != nil {
		lines = append(lines, "Used for: "+conn.Type, "Model: "+r.identity(conn.Model))
		if conn.ContextSize > 0 {
			lines = append(lines, fmt.Sprintf("Context size: %d", conn.ContextSize))
		}
		if conn.MaxConcurrency > 0 {
			lines = append(lines, fmt.Sprintf("Requests at once: %d", conn.MaxConcurrency))
		}
		for name, value := range map[string]any{
			"tokenizer": conn.Tokenizer, "options": conn.Options, "provider_config": conn.ProviderConfig,
			"extra_headers": conn.ExtraHeaders, "scroll": conn.Scroll, "party": conn.Party,
		} {
			settings[name] = value
		}
	}
	section(&out, "Connection, as it is set now", lines...)
	if len(settings) > 0 {
		if data, err := json.Marshal(settings); err == nil {
			out.WriteString("\n")
			block(&out, "json", r.document(data))
		}
	}
	return out.String()
}

func callLines(r *redactor, c usage.UsageCall) []string {
	what := c.Purpose
	if c.Operation != "" {
		what += ", " + c.Operation
	}
	if c.Stage != "" {
		what += ", stage " + r.message(c.Stage)
	}
	lines := []string{
		"For: " + what,
		"Started: " + time.UnixMilli(c.CreatedAt).UTC().Format("2006-01-02 15:04:05 UTC"),
		"Result: " + c.Status,
		"Model: " + r.identity(c.Model),
	}
	add := func(label, value string) {
		if value != "" {
			lines = append(lines, label+": "+value)
		}
	}
	add("Model that answered", r.identity(c.ServedModel))
	add("Provider that answered", r.identity(c.ServedProvider))
	add("Finish reason", r.identity(c.FinishReason))
	took := fmt.Sprintf("%d ms", c.DurationMs)
	if c.FirstTokenMs > 0 {
		took += fmt.Sprintf(", first text after %d ms", c.FirstTokenMs)
	}
	add("Took", took)
	if c.Reported {
		add("Tokens, from the provider", fmt.Sprintf("%d in (%d from cache, %d written to it), %d out (%d reasoning)",
			c.PromptTokens, c.CacheReadTokens, c.CacheWriteTokens, c.CompletionTokens, c.ReasoningTokens))
	}
	if c.EstPromptTokens+c.EstCompletionTokens > 0 {
		add("Tokens, counted by the app", fmt.Sprintf("%d in, %d out", c.EstPromptTokens, c.EstCompletionTokens))
	}
	if c.Images > 0 {
		add("Pictures", fmt.Sprint(c.Images))
	}
	if c.InputChars > 0 {
		add("Characters", fmt.Sprint(c.InputChars))
	}
	if c.AudioSeconds > 0 {
		add("Seconds of sound", fmt.Sprintf("%.1f", c.AudioSeconds))
	}
	if c.CostUSD != nil {
		add("Cost, from the provider", fmt.Sprintf("$%.6f", *c.CostUSD))
	} else if c.EstCostUSD != nil {
		add("Cost, estimated", fmt.Sprintf("$%.6f", *c.EstCostUSD))
	}
	if c.Build != nil {
		how := "appended to the last one"
		if c.Build.Rebuilt {
			how = "rebuilt, reason: " + r.identity(string(c.Build.Reason))
		}
		add("Prompt", fmt.Sprintf("%s, %.0f ms, context size %d (model limit %d), instructions %d, lore %d",
			how, c.Build.BuildMs, c.Build.ContextSize, c.Build.ContextLimit, c.Build.Instructions, c.Build.Lore))
	}
	return lines
}

var browserPattern = regexp.MustCompile(`(Edg|OPR|Firefox|Chrome|Version)/(\d+)`)

// browser is the name and main version of a browser and its system. The full
// header can name a phone model.
func browser(agent string) string {
	name := "unknown"
	for _, known := range [][2]string{{"Edg", "Edge"}, {"OPR", "Opera"}, {"Firefox", "Firefox"}, {"Chrome", "Chrome"}, {"Version", "Safari"}} {
		for _, m := range browserPattern.FindAllStringSubmatch(agent, -1) {
			if m[1] == known[0] && name == "unknown" {
				name = known[1] + " " + m[2]
			}
		}
	}
	for _, system := range [][2]string{{"Android", "Android"}, {"iPhone", "iOS"}, {"iPad", "iPadOS"}, {"Windows", "Windows"}, {"Mac OS", "macOS"}, {"Linux", "Linux"}} {
		if strings.Contains(agent, system[0]) {
			return name + " on " + system[1]
		}
	}
	return name
}
