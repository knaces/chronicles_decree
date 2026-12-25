package api

import (
	"encoding/json"
	"net/url"
	"slices"
	"strings"
)

// WebSearchProtocol is the optional protocol capability for providers that
// search the web themselves while a model answers. The transport never runs a
// search; the provider does, and bills for it.
type WebSearchProtocol interface {
	// WebSearchField returns the request field that turns search on; ok is
	// false when the provider documents none.
	WebSearchField() (key string, value any, ok bool)
}

// WebSearchProtocols lists the protocol names that can search the web.
func (r *Registry) WebSearchProtocols() []string {
	var out []string
	for name, p := range r.protocols {
		if search, ok := p.(WebSearchProtocol); ok {
			if _, _, ok := search.WebSearchField(); ok {
				out = append(out, name)
			}
		}
	}
	slices.Sort(out)
	return out
}

func (p *openAIProtocol) WebSearchField() (string, any, bool) {
	switch p.kind.name {
	case ProtocolOpenRouter:
		return "tools", []any{map[string]any{"type": "openrouter:web_search"}}, true
	case ProtocolNanoGPT:
		return "web_search", map[string]any{"enabled": true}, true
	}
	return "", nil, false
}

// Citation is one web page a provider says an answer drew on.
type Citation struct {
	URL   string `json:"url"`
	Title string `json:"title,omitempty"`
}

type annotationWire struct {
	Type     string `json:"type"`
	Citation struct {
		URL   string `json:"url"`
		Title string `json:"title"`
	} `json:"url_citation"`
}

// annotationsWire ignores shapes it does not know, so an unusual annotation
// never fails an answer.
type annotationsWire []annotationWire

func (a *annotationsWire) UnmarshalJSON(raw []byte) error {
	var out []annotationWire
	if json.Unmarshal(raw, &out) == nil {
		*a = out
	}
	return nil
}

// citationEvent normalizes message annotations; ok is false without a usable
// web address.
func citationEvent(annotations annotationsWire) (StreamEvent, bool) {
	var out []Citation
	for _, a := range annotations {
		u, err := url.Parse(strings.TrimSpace(a.Citation.URL))
		if a.Type != "url_citation" || err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
			continue
		}
		out = append(out, Citation{URL: u.String(), Title: strings.Join(strings.Fields(a.Citation.Title), " ")})
	}
	return StreamEvent{Kind: "citations", Citations: out}, len(out) > 0
}
