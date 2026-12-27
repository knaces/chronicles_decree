package api

import (
	"slices"
	"strings"
)

// Explicit cache breakpoint TTLs. The short one is the wire default and is
// sent without a ttl field.
const (
	CacheTTLShort = "5m"
	CacheTTLLong  = "1h"
)

// maxCacheBreakpoints is the documented per-request breakpoint limit.
const maxCacheBreakpoints = 4

// CacheControl enables explicit cache breakpoints for one request.
type CacheControl struct {
	TTL string // CacheTTLShort | CacheTTLLong
}

func (c CacheControl) wire() *cacheControlField {
	out := &cacheControlField{Type: "ephemeral"}
	if c.TTL == CacheTTLLong {
		out.TTL = CacheTTLLong
	}
	return out
}

type cacheControlField struct {
	Type string `json:"type"`
	TTL  string `json:"ttl,omitempty"`
}

type filePartData struct {
	Filename string `json:"filename"`
	FileData string `json:"file_data"`
}

type contentPart struct {
	Type         string             `json:"type"`
	Text         string             `json:"text,omitempty"`
	File         *filePartData      `json:"file,omitempty"`
	CacheControl *cacheControlField `json:"cache_control,omitempty"`
}

type partsMessage struct {
	Role    string        `json:"role"`
	Content []contentPart `json:"content"`
}

// CacheBreakpointProtocol is the optional protocol capability for explicit
// cache breakpoints on message content parts.
type CacheBreakpointProtocol interface {
	// DocumentsCacheBreakpoints reports whether the provider documents
	// breakpoints for model, so they are safe to send without an opt-in.
	DocumentsCacheBreakpoints(model string) bool
}

// DocumentsCacheBreakpoints is true for the routers whose API reference
// defines cache_control on text parts, and only for Claude models.
func (p *openAIProtocol) DocumentsCacheBreakpoints(model string) bool {
	switch p.kind.name {
	case ProtocolOpenRouter, ProtocolNanoGPT:
		return isClaudeModel(model)
	}
	return false
}

// isClaudeModel matches `claude-*`, `anthropic/claude-*`, and the
// `~anthropic/claude-*` latest-alias form. Other vendors' models that carry
// the name are not matched.
func isClaudeModel(model string) bool {
	vendor, name, ok := strings.Cut(strings.ToLower(strings.TrimSpace(model)), "/")
	if !ok {
		vendor, name = "anthropic", vendor
	}
	return strings.TrimPrefix(vendor, "~") == "anthropic" && strings.HasPrefix(name, "claude")
}

// cacheBreakRole reports whether a breakpoint may sit in a message of role.
// NanoGPT documents markers on system and user messages only.
func (p *openAIProtocol) cacheBreakRole(role string) bool {
	return p.kind.name != ProtocolNanoGPT || role != "assistant"
}

// frameMessages renders messages for the wire. Without a cache control, or
// without any break, it returns the plain string messages unchanged.
func (p *openAIProtocol) frameMessages(messages []Message, control *CacheControl) any {
	if slices.ContainsFunc(messages, func(m Message) bool { return len(m.Files) > 0 }) {
		// A request with files is a single guided call; it sets no cache breaks.
		return frameFiles(messages)
	}
	if control == nil {
		return messages
	}
	breaks := placeCacheBreaks(messages, p.cacheBreakRole)
	if len(breaks) == 0 {
		return messages
	}
	field := control.wire()
	out := make([]any, 0, len(messages))
	for i, msg := range messages {
		if len(breaks[i]) == 0 {
			out = append(out, msg)
			continue
		}
		parts := make([]contentPart, 0, len(breaks[i])+1)
		start := 0
		for _, end := range breaks[i] {
			parts = append(parts, contentPart{Type: "text", Text: msg.Content[start:end], CacheControl: field})
			start = end
		}
		if start < len(msg.Content) {
			parts = append(parts, contentPart{Type: "text", Text: msg.Content[start:]})
		}
		out = append(out, partsMessage{Role: msg.Role, Content: parts})
	}
	return out
}

// frameFiles renders a message with files as a text part and one file part
// each, in the shape OpenAI and OpenRouter take.
func frameFiles(messages []Message) []any {
	out := make([]any, 0, len(messages))
	for _, msg := range messages {
		if len(msg.Files) == 0 {
			out = append(out, msg)
			continue
		}
		parts := []contentPart{{Type: "text", Text: msg.Content}}
		for _, file := range msg.Files {
			parts = append(parts, contentPart{Type: "file", File: &filePartData{
				Filename: file.Name,
				FileData: "data:application/pdf;base64," + file.Data,
			}})
		}
		out = append(out, partsMessage{Role: msg.Role, Content: parts})
	}
	return out
}

// placeCacheBreaks resolves message breaks to the offsets that are sent, by
// message index. A break in a role that cannot carry one moves back to the end
// of the nearest earlier message that can: everything before a break is stable,
// so the shorter prefix is too. Invalid and duplicate offsets are ignored, and
// the earliest breaks win at the request limit.
func placeCacheBreaks(messages []Message, canCarry func(role string) bool) map[int][]int {
	out := map[int][]int{}
	total := 0
	place := func(index, offset int) {
		if total >= maxCacheBreakpoints || offset <= 0 || offset > len(messages[index].Content) {
			return
		}
		placed := out[index]
		if n := len(placed); n > 0 && placed[n-1] >= offset {
			return
		}
		out[index] = append(placed, offset)
		total++
	}
	for i, msg := range messages {
		for _, offset := range msg.CacheBreaks {
			target := i
			for target >= 0 && !canCarry(messages[target].Role) {
				target--
			}
			switch {
			case target < 0:
			case target == i:
				place(i, offset)
			default:
				place(target, len(messages[target].Content))
			}
		}
	}
	return out
}
