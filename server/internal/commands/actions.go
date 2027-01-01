package commands

import (
	"context"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"sync"

	"chronicles-decree/server/internal/apperr"
)

// ActionRegistry owns the registered reply-block tags: extraction/stripping,
// post-stream dispatch, and stream-gate hiding. Registration order is
// deterministic and is the dispatch/extraction order.
type ActionRegistry struct {
	mu      sync.RWMutex
	entries []registeredAction
	index   map[string]int
}

type registeredAction struct {
	tag     ActionTag
	pattern *regexp.Regexp
	open    *regexp.Regexp
	cut     *regexp.Regexp // what an unclosed tag takes with it
}

// NewActionRegistry constructs an empty action tag registry.
func NewActionRegistry() *ActionRegistry {
	return &ActionRegistry{index: make(map[string]int)}
}

// TagPattern builds the canonical matcher for one tag: case-insensitive,
// across newlines, capturing the body.
func TagPattern(tag string) *regexp.Regexp {
	quoted := regexp.QuoteMeta(tag)
	return regexp.MustCompile(`(?is)<` + quoted + `>(.*?)</` + quoted + `>`)
}

// Pattern returns the canonical matcher for this tag.
func (t ActionTag) Pattern() *regexp.Regexp {
	return TagPattern(t.Tag)
}

func openTagPattern(tag string) *regexp.Regexp {
	return regexp.MustCompile(`(?is)<` + regexp.QuoteMeta(tag) + `>`)
}

// Register adds one action tag. Tag is trimmed/lowercased and must use only
// letters, digits, _ and -.
func (r *ActionRegistry) Register(tag ActionTag) error {
	name := strings.ToLower(strings.TrimSpace(tag.Tag))
	if name == "" {
		return apperr.Validation("invalid action tag", "tag name is required")
	}
	if !validSlug(name) {
		return apperr.Validation("invalid action tag",
			fmt.Sprintf("tag %q may contain only letters, digits, _ and -", tag.Tag))
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, exists := r.index[name]; exists {
		return apperr.Validation("duplicate action tag", fmt.Sprintf("action tag %q is already registered", name))
	}
	tag.Tag = name
	r.index[name] = len(r.entries)
	entry := registeredAction{tag: tag, pattern: TagPattern(name), open: openTagPattern(name)}
	entry.cut = regexp.MustCompile(`(?is)<` + name + `>.*`)
	if tag.Tail {
		entry.pattern = regexp.MustCompile(`(?is)<` + name + `>(.*?)(?:</` + name + `>|\z)`)
	}
	if tag.Inline {
		entry.pattern = regexp.MustCompile(`(?i)<` + name + `>([^\n]*?)</` + name + `>`)
		entry.cut = regexp.MustCompile(`(?i)<` + name + `>[^\n]*`)
	}
	r.entries = append(r.entries, entry)
	return nil
}

// Tags returns the registered canonical tags in registration order.
func (r *ActionRegistry) Tags() []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]string, len(r.entries))
	for i, entry := range r.entries {
		out[i] = entry.tag.Tag
	}
	return out
}

func (r *ActionRegistry) snapshot() []registeredAction {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return append([]registeredAction(nil), r.entries...)
}

func (r *ActionRegistry) tagMap() map[string]ActionTag {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make(map[string]ActionTag, len(r.entries))
	for _, entry := range r.entries {
		out[entry.tag.Tag] = entry.tag
	}
	return out
}

// Extract strips every registered tag in registration order and returns the
// trimmed outer visible text, the non-empty trimmed bodies per matched tag in
// registration order (blank bodies dropped), and the number of matched spans
// removed. Unknown tags remain visible.
func (r *ActionRegistry) Extract(text string) (visible string, blocks []ActionBlock, spans int) {
	entries := r.snapshot()
	visible = text
	for _, entry := range entries {
		matches := entry.pattern.FindAllStringSubmatch(visible, -1)
		if len(matches) == 0 {
			visible, spans = entry.cutOpen(visible, spans)
			continue
		}
		bodies := make([]string, 0, len(matches))
		for _, match := range matches {
			spans++
			if len(match) > 1 {
				if body := strings.TrimSpace(match[1]); body != "" {
					bodies = append(bodies, body)
				}
			}
		}
		visible, spans = entry.cutOpen(entry.pattern.ReplaceAllString(visible, ""), spans)
		if len(bodies) > 0 {
			blocks = append(blocks, ActionBlock{Tag: entry.tag.Tag, Bodies: bodies})
		}
	}
	return strings.TrimSpace(visible), blocks, spans
}

// cutOpen removes tags the model left open. Their bodies may be half written,
// so they run nothing.
func (e registeredAction) cutOpen(text string, spans int) (string, int) {
	if n := len(e.cut.FindAllStringIndex(text, -1)); n > 0 {
		return e.cut.ReplaceAllString(text, ""), spans + n
	}
	return text, spans
}

// WithholdPartial cuts a trailing piece of a registered opening tag, which is
// not known to be a tag yet.
func (r *ActionRegistry) WithholdPartial(text string) string {
	idx := strings.LastIndex(text, "<")
	if idx < 0 || idx < strings.LastIndex(text, ">") {
		return text
	}
	suffix := strings.ToLower(text[idx:])
	for _, tag := range r.Tags() {
		if strings.HasPrefix("<"+tag+">", suffix) {
			return text[:idx]
		}
	}
	return text
}

// Process extracts registered tags then dispatches their handlers in
// registration order. Blocks are recorded even when MainOnly/gate skips the
// handler. Gate, Parse, and Apply errors are collected; they never discard the
// reply. Apply nil makes the tag strip-only.
func (r *ActionRegistry) Process(ctx context.Context, text string, req ActionRequest) ActionResult {
	visible, blocks, spans := r.Extract(text)
	result := ActionResult{
		Visible:     visible,
		Blocks:      blocks,
		Retractions: spans,
	}
	byTag := r.tagMap()
	for _, block := range blocks {
		tag, ok := byTag[block.Tag]
		if !ok {
			continue
		}
		if tag.MainOnly && !req.Main {
			continue
		}
		if tag.Gate != nil {
			if err := tag.Gate(req); err != nil {
				result.Errors = append(result.Errors, err)
				continue
			}
		}
		var payload any = append([]string(nil), block.Bodies...)
		if tag.Parse != nil {
			parsed, err := tag.Parse(block.Bodies)
			if err != nil {
				result.Errors = append(result.Errors, err)
				continue
			}
			payload = parsed
		}
		if tag.Apply == nil {
			continue
		}
		if err := tag.Apply(ctx, req, payload); err != nil {
			result.Errors = append(result.Errors, err)
		}
	}
	return result
}

// StreamGate filters a partial reply for display while streaming: complete
// and open/unclosed registered tag spans are hidden unless the tag opts out
// with NoStreamHide; unknown tags remain visible. hidden is true when any
// registered span was hidden.
func (r *ActionRegistry) StreamGate(partial string) (visible string, hidden bool) {
	entries := r.snapshot()
	type span struct{ start, end int }
	var spans []span
	for _, entry := range entries {
		if entry.tag.NoStreamHide {
			continue
		}
		var complete [][2]int
		for _, loc := range entry.pattern.FindAllStringIndex(partial, -1) {
			complete = append(complete, [2]int{loc[0], loc[1]})
			spans = append(spans, span{loc[0], loc[1]})
		}
		for _, loc := range entry.open.FindAllStringIndex(partial, -1) {
			if coveredBySpan(complete, loc[0]) {
				continue
			}
			end := len(partial)
			if entry.tag.Inline {
				if nl := strings.IndexByte(partial[loc[0]:], '\n'); nl >= 0 {
					end = loc[0] + nl
				}
			}
			spans = append(spans, span{loc[0], end})
			if end == len(partial) {
				break
			}
		}
	}
	if len(spans) == 0 {
		return partial, false
	}
	sort.Slice(spans, func(i, j int) bool {
		if spans[i].start == spans[j].start {
			return spans[i].end < spans[j].end
		}
		return spans[i].start < spans[j].start
	})
	var b strings.Builder
	cursor := 0
	for _, sp := range spans {
		if sp.start > cursor {
			b.WriteString(partial[cursor:sp.start])
		}
		if sp.end > cursor {
			cursor = sp.end
		}
	}
	if cursor < len(partial) {
		b.WriteString(partial[cursor:])
	}
	return b.String(), true
}

func coveredBySpan(spans [][2]int, pos int) bool {
	for _, sp := range spans {
		if pos >= sp[0] && pos < sp[1] {
			return true
		}
	}
	return false
}
