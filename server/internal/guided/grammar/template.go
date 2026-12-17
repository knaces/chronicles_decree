package grammar

import (
	"fmt"
	"strings"

	"chronicles-decree/server/internal/api"
)

// runtimeMacros are roleplay macros that pass through the template engine
// literally (never substituted, never treated as unresolved variables).
var runtimeMacros = map[string]bool{
	"user":         true,
	"universe":     true,
	"self":         true,
	"party":        true,
	"allparty":     true,
	"allnotuser":   true,
	"firstnotuser": true,
	"image_model":  true,
}

// Built-in template context variables supplied by the guided manager.
const (
	VarSchema  = "SCHEMA"
	VarContext = "CONTEXT"
)

type templateNodeKind int

const (
	nodeText templateNodeKind = iota
	nodeVar
	nodeMacro
	nodeBrief
	nodeCond
)

type templateNode struct {
	kind     templateNodeKind
	text     string // literal text, variable name, or raw macro tag
	condName string
	children []templateNode
}

// Template is a parsed guided prompt template. Grammar: single-pass {{NAME}}
// substitution over the render context map, at most one conditional block
// {{IF NAME}}...{{END}}, exactly one {{BRIEF}} split marker; runtime roleplay
// macros pass through literally; any other or unresolved brace tag is a typed
// error.
type Template struct {
	raw   string
	nodes []templateNode
}

// ParseTemplate parses and validates one template's brace structure.
func ParseTemplate(text string) (*Template, error) {
	if strings.TrimSpace(text) == "" {
		return nil, fmt.Errorf("template is empty")
	}
	t := &Template{raw: text}
	inCond := false
	condCount := 0
	briefCount := 0
	var pendingCond templateNode
	var pendingChildren []templateNode
	appendNode := func(n templateNode) {
		if inCond {
			pendingChildren = append(pendingChildren, n)
		} else {
			t.nodes = append(t.nodes, n)
		}
	}
	i := 0
	for i < len(text) {
		open := strings.Index(text[i:], "{{")
		if open < 0 {
			rest := text[i:]
			if strings.Contains(rest, "}}") {
				return nil, fmt.Errorf("unexpected }} in template text")
			}
			appendNode(templateNode{kind: nodeText, text: rest})
			break
		}
		literal := text[i : i+open]
		if strings.Contains(literal, "}}") {
			return nil, fmt.Errorf("unexpected }} in template text")
		}
		if literal != "" {
			appendNode(templateNode{kind: nodeText, text: literal})
		}
		start := i + open
		closeRel := strings.Index(text[start+2:], "}}")
		if closeRel < 0 {
			return nil, fmt.Errorf("unterminated template tag near %q", snippet(text[start:]))
		}
		end := start + 2 + closeRel
		rawTag := text[start : end+2]
		tag := strings.TrimSpace(text[start+2 : end])
		i = end + 2
		if tag == "" {
			return nil, fmt.Errorf("empty template tag")
		}
		switch {
		case tag == "IF" || strings.HasPrefix(tag, "IF ") || strings.HasPrefix(tag, "IF\t"):
			name, err := parseIfName(tag)
			if err != nil {
				return nil, err
			}
			if inCond {
				return nil, fmt.Errorf("nested {{IF}} blocks are not allowed")
			}
			if condCount >= 1 {
				return nil, fmt.Errorf("at most one {{IF}} conditional block is allowed")
			}
			condCount++
			inCond = true
			pendingCond = templateNode{kind: nodeCond, condName: name}
		case tag == "END":
			if !inCond {
				return nil, fmt.Errorf("unexpected {{END}} without matching {{IF}}")
			}
			inCond = false
			pendingCond.children = pendingChildren
			pendingChildren = nil
			t.nodes = append(t.nodes, pendingCond)
			pendingCond = templateNode{}
		case tag == "BRIEF":
			if inCond {
				return nil, fmt.Errorf("{{BRIEF}} must not be inside a conditional block")
			}
			if briefCount >= 1 {
				return nil, fmt.Errorf("duplicate {{BRIEF}} split marker")
			}
			briefCount++
			appendNode(templateNode{kind: nodeBrief})
		case IsIdentifier(tag):
			if runtimeMacros[tag] {
				appendNode(templateNode{kind: nodeMacro, text: rawTag})
				continue
			}
			appendNode(templateNode{kind: nodeVar, text: tag})
		default:
			return nil, fmt.Errorf("unknown or invalid template tag %s", rawTag)
		}
	}
	if inCond {
		return nil, fmt.Errorf("unclosed {{IF}} block")
	}
	if briefCount != 1 {
		return nil, fmt.Errorf("template must contain exactly one {{BRIEF}} split marker")
	}
	return t, nil
}

func parseIfName(tag string) (string, error) {
	fields := strings.Fields(tag)
	if len(fields) != 2 {
		return "", fmt.Errorf("invalid {{IF}} tag: expected {{IF NAME}}")
	}
	name := fields[1]
	if !IsIdentifier(name) {
		return "", fmt.Errorf("invalid {{IF}} variable name %q", name)
	}
	if runtimeMacros[name] {
		return "", fmt.Errorf("runtime macro %q cannot be used in {{IF}}", name)
	}
	return name, nil
}

// IsIdentifier reports whether value is a valid uppercase/lowercase ASCII
// identifier (first char letter or underscore, then letters/digits/_). It is
// shared by template grammar and guided kind registration.
func IsIdentifier(value string) bool {
	if value == "" {
		return false
	}
	for i, r := range value {
		switch {
		case r >= 'A' && r <= 'Z':
		case r >= 'a' && r <= 'z':
		case r >= '0' && r <= '9':
			if i == 0 {
				return false
			}
		case r == '_':
			if i == 0 {
				return false
			}
		default:
			return false
		}
	}
	return true
}

func snippet(value string) string {
	const limit = 24
	if len(value) > limit {
		return value[:limit] + "..."
	}
	return value
}

// ValidateAllowed checks every non-macro variable and conditional name against
// the allowed render context names (unresolved/unknown names fail validation).
func (t *Template) ValidateAllowed(allowed map[string]bool) error {
	return validateNodesAllowed(t.nodes, allowed)
}

func validateNodesAllowed(nodes []templateNode, allowed map[string]bool) error {
	for _, n := range nodes {
		switch n.kind {
		case nodeVar:
			if !allowed[n.text] {
				return fmt.Errorf("unresolved template variable {{%s}}", n.text)
			}
		case nodeCond:
			if !allowed[n.condName] {
				return fmt.Errorf("unresolved template variable {{%s}}", n.condName)
			}
			if err := validateNodesAllowed(n.children, allowed); err != nil {
				return err
			}
		}
	}
	return nil
}

// RenderedTemplate is the single-pass render result split at {{BRIEF}}.
type RenderedTemplate struct {
	Prefix string // rendered text before the split marker
	Brief  string // brief payload inserted at the split marker
	Suffix string // rendered text after the split marker
	Prompt string // full rendered prompt (Prefix + Brief + Suffix)
}

// Messages maps the rendered template to provider messages: system = prefix,
// user = brief + suffix.
func (r RenderedTemplate) Messages() []api.Message {
	out := make([]api.Message, 0, 2)
	if r.Prefix != "" {
		out = append(out, api.Message{Role: "system", Content: r.Prefix})
	}
	user := r.Brief
	if r.Suffix != "" {
		if user != "" {
			user += "\n\n"
		}
		user += r.Suffix
	}
	if user != "" {
		out = append(out, api.Message{Role: "user", Content: user})
	}
	return out
}

// Render substitutes values in a single pass and inserts brief at the split
// marker. Missing context variables and missing brief are errors.
func (t *Template) Render(values map[string]string, brief string) (RenderedTemplate, error) {
	var b strings.Builder
	splitAt := -1
	var walk func(nodes []templateNode) error
	walk = func(nodes []templateNode) error {
		for _, n := range nodes {
			switch n.kind {
			case nodeText:
				b.WriteString(n.text)
			case nodeMacro:
				b.WriteString(n.text)
			case nodeVar:
				v, ok := values[n.text]
				if !ok {
					return fmt.Errorf("unresolved template variable {{%s}}", n.text)
				}
				b.WriteString(v)
			case nodeCond:
				v, ok := values[n.condName]
				if !ok {
					return fmt.Errorf("unresolved template variable {{%s}}", n.condName)
				}
				if strings.TrimSpace(v) != "" {
					if err := walk(n.children); err != nil {
						return err
					}
				}
			case nodeBrief:
				if splitAt >= 0 {
					return fmt.Errorf("duplicate {{BRIEF}} split marker")
				}
				splitAt = b.Len()
				b.WriteString(brief)
			}
		}
		return nil
	}
	if err := walk(t.nodes); err != nil {
		return RenderedTemplate{}, err
	}
	if splitAt < 0 {
		return RenderedTemplate{}, fmt.Errorf("template is missing the {{BRIEF}} split marker")
	}
	full := b.String()
	prefix := full[:splitAt]
	suffix := full[splitAt+len(brief):]
	return RenderedTemplate{
		Prefix: strings.TrimSpace(prefix),
		Brief:  brief,
		Suffix: strings.TrimSpace(suffix),
		Prompt: strings.TrimSpace(full),
	}, nil
}
