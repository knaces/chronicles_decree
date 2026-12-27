package extensions

import (
	"encoding/json"
	"fmt"
	"html"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/pictures"
	"chronicles-decree/server/internal/script"
)

// A display can bring its own layout: a few HTML tags with {{= expression }}
// in text and attributes, filled in once for every entry. The layout is read
// into nodes before any value is filled in, so a stored text is only ever text.
// The UI draws the nodes with its own components; nothing here is markup for a
// browser, and there are no scripts, links, or styles.

const (
	maxLayoutBytes = 16 * 1024
	maxLayoutDepth = 16
	// One display may fill in this many nodes and bytes over all its entries.
	maxLayoutNodes = 20000
	maxLayoutText  = 1 << 20
)

var (
	layoutTags = keySet("div", "p", "span", "b", "strong", "i", "em", "small", "mark", "h3", "h4",
		"ul", "ol", "li", "table", "tr", "th", "td", "br", "hr", "progress", "meter", "img")
	layoutEmpty   = keySet("br", "hr", "progress", "meter", "img")
	layoutClasses = keySet("row", "columns", "box", "right", "center", "big", "muted", "good", "warn", "bad", "accent")

	layoutTag = regexp.MustCompile(`^<(/?)([a-zA-Z][a-zA-Z0-9]*)`)
	layoutKey = regexp.MustCompile(`^\s*([a-zA-Z-]+)\s*`)
	// An expression that only names a field can be edited where it stands.
	layoutField = regexp.MustCompile(`^\s*value((?:\.[\p{L}_][\p{L}\p{N}_]*)*)\s*$`)
	blanks      = regexp.MustCompile(`\s+`)
)

// layoutPart is a piece of text or an expression.
type layoutPart struct {
	text  string
	expr  string
	isRef bool
	field []string
}

type layoutNode struct {
	line     int
	tag      string // empty for text
	text     []layoutPart
	attrs    map[string][]layoutPart
	children []*layoutNode
}

// LayoutNode is one part of a filled-in layout. A node with a tag has children;
// one without is text, and Field is where the text is in the entry's value when
// it is that value and nothing else.
type LayoutNode struct {
	Tag      string       `json:"tag,omitempty"`
	Class    []string     `json:"class,omitempty"`
	Value    *float64     `json:"value,omitempty"`
	Max      *float64     `json:"max,omitempty"`
	Children []LayoutNode `json:"children,omitempty"`
	Text     string       `json:"text,omitempty"`
	Field    *[]string    `json:"field,omitempty"`
	// Picture is what an "img" shows; Text is then the name it was found by.
	Picture *pictures.Picture `json:"picture,omitempty"`
}

// LayoutEntry is the layout of one display filled in for one entry.
type LayoutEntry struct {
	Entry string       `json:"entry"`
	Nodes []LayoutNode `json:"nodes"`
}

// Layout is one display's own layout. With Error set it could not be used, and
// the display shows as a plain list.
type Layout struct {
	ExtUID  string        `json:"ext_uid"`
	Display string        `json:"display"`
	Error   string        `json:"error,omitempty"`
	Entries []LayoutEntry `json:"entries,omitempty"`
}

// Layouts fills in the layouts the definitions bring.
func Layouts(defs []Definition, records []Record, galleries []pictures.Gallery) ([]Layout, error) {
	out := []Layout{}
	for _, def := range defs {
		var values map[string]any
		var displays []struct {
			Name   string `json:"name"`
			Data   string `json:"data"`
			Layout string `json:"layout"`
		}
		if len(def.Displays) == 0 {
			continue
		}
		if err := json.Unmarshal(def.Displays, &displays); err != nil {
			return nil, err
		}
		for _, display := range displays {
			if display.Layout == "" {
				continue
			}
			if values == nil {
				var err error
				if values, err = recordValues(defs, records, def.Owner.CharacterID); err != nil {
					return nil, err
				}
			}
			layout := Layout{ExtUID: def.ExtUID, Display: display.Name}
			entries, err := fillLayout(display.Layout, def, display.Data, records, values, def.galleriesFor(galleries))
			if err != nil {
				layout.Error = layoutErrorText(err)
			} else {
				layout.Entries = entries
			}
			out = append(out, layout)
		}
	}
	return out, nil
}

// layoutErrorText is the detail alone: the panel says that it is a layout.
func layoutErrorText(err error) string {
	if e, ok := apperr.From(err); ok {
		if detail, ok := e.Details["detail"].(string); ok && detail != "" {
			return detail
		}
	}
	return err.Error()
}

func fillLayout(source string, def Definition, namespace string, records []Record, values map[string]any, galleries []pictures.Gallery) ([]LayoutEntry, error) {
	nodes, err := parseLayout(source)
	if err != nil {
		return nil, err
	}
	out := []LayoutEntry{}
	fill := layoutFill{galleries: galleries}
	for _, rec := range records {
		if rec.ExtUID != def.ExtUID || rec.Namespace != namespace {
			continue
		}
		var value any
		if err := json.Unmarshal([]byte(rec.ValueJSON), &value); err != nil {
			return nil, err
		}
		fill.env = script.Env{Lookup: func(name string) (any, bool, error) {
			switch name {
			case "entry":
				return rec.Entry, true, nil
			case "value":
				return value, true, nil
			}
			found, ok := values[name]
			return found, ok, nil
		}}
		fill.entry = def.pictureEntry(rec.Entry)
		filled, err := fill.nodes(nodes)
		if err != nil {
			return nil, err
		}
		out = append(out, LayoutEntry{Entry: rec.Entry, Nodes: filled})
	}
	return out, nil
}

func layoutFail(line int, format string, args ...any) error {
	return apperr.Validation("invalid layout", fmt.Sprintf("line %d: ", line)+fmt.Sprintf(format, args...))
}

type layoutParser struct {
	src string
	pos int
}

func (p *layoutParser) line() int { return 1 + strings.Count(p.src[:p.pos], "\n") }

func parseLayout(source string) ([]*layoutNode, error) {
	p := &layoutParser{src: strings.TrimSpace(source)}
	root := &layoutNode{}
	open := []*layoutNode{root}
	for p.pos < len(p.src) {
		top := open[len(open)-1]
		rest := p.src[p.pos:]
		if strings.HasPrefix(rest, "<!--") {
			end := strings.Index(rest, "-->")
			if end < 0 {
				return nil, layoutFail(p.line(), "a comment is not closed with -->")
			}
			p.pos += end + len("-->")
			continue
		}
		tag := layoutTag.FindStringSubmatch(rest)
		if tag == nil {
			line := p.line()
			parts, err := p.parts(func(rest string) bool {
				return strings.HasPrefix(rest, "<!--") || layoutTag.MatchString(rest)
			})
			if err != nil {
				return nil, err
			}
			top.children = append(top.children, &layoutNode{line: line, text: parts})
			continue
		}
		line, name := p.line(), strings.ToLower(tag[2])
		if !layoutTags[name] {
			return nil, layoutFail(line, "<%s> cannot be used in a layout", name)
		}
		p.pos += len(tag[0])
		if tag[1] != "" {
			end := strings.Index(p.src[p.pos:], ">")
			if end < 0 || strings.TrimSpace(p.src[p.pos:p.pos+end]) != "" {
				return nil, layoutFail(line, "</%s is not closed with >", name)
			}
			p.pos += end + 1
			if layoutEmpty[name] {
				continue
			}
			if top == root || top.tag != name {
				if top == root {
					return nil, layoutFail(line, "</%s> closes a tag that is not open", name)
				}
				return nil, layoutFail(line, "</%s> comes before the <%s> of line %d is closed", name, top.tag, top.line)
			}
			open = open[:len(open)-1]
			continue
		}
		node := &layoutNode{line: line, tag: name, attrs: map[string][]layoutPart{}}
		closed, err := p.attributes(node)
		if err != nil {
			return nil, err
		}
		top.children = append(top.children, node)
		if closed || layoutEmpty[name] {
			continue
		}
		if len(open) > maxLayoutDepth {
			return nil, layoutFail(line, "more than %d tags inside each other", maxLayoutDepth)
		}
		open = append(open, node)
	}
	if top := open[len(open)-1]; top != root {
		return nil, layoutFail(top.line, "<%s> is not closed", top.tag)
	}
	return root.children, nil
}

// attributes reads up to the end of a tag and reports whether it closed itself.
func (p *layoutParser) attributes(node *layoutNode) (bool, error) {
	for {
		p.pos += len(p.src[p.pos:]) - len(strings.TrimLeft(p.src[p.pos:], " \t\r\n"))
		rest := p.src[p.pos:]
		if strings.HasPrefix(rest, ">") {
			p.pos++
			return false, nil
		}
		if strings.HasPrefix(rest, "/>") {
			p.pos += 2
			return true, nil
		}
		key := layoutKey.FindStringSubmatch(rest)
		if key == nil {
			return false, layoutFail(node.line, "<%s is not closed with >", node.tag)
		}
		name := strings.ToLower(key[1])
		bar := node.tag == "progress" || node.tag == "meter"
		allowed := name == "class" || name == "hidden" || bar && (name == "value" || name == "max") || node.tag == "img" && name == "src"
		if !allowed {
			return false, layoutFail(p.line(), "%q cannot be used on <%s>", name, node.tag)
		}
		if _, twice := node.attrs[name]; twice {
			return false, layoutFail(p.line(), "%q is given twice on <%s>", name, node.tag)
		}
		p.pos += len(key[0])
		if !strings.HasPrefix(p.src[p.pos:], "=") {
			node.attrs[name] = []layoutPart{{text: "true"}}
			continue
		}
		p.pos++
		p.pos += len(p.src[p.pos:]) - len(strings.TrimLeft(p.src[p.pos:], " \t\r\n"))
		if p.pos >= len(p.src) || p.src[p.pos] != '"' && p.src[p.pos] != '\'' {
			return false, layoutFail(p.line(), "the value of %q needs quotes", name)
		}
		quote := p.src[p.pos : p.pos+1]
		line := p.line()
		p.pos++
		parts, err := p.parts(func(rest string) bool { return strings.HasPrefix(rest, quote) })
		if err != nil {
			return false, err
		}
		if p.pos >= len(p.src) {
			return false, layoutFail(line, "the value of %q is not closed", name)
		}
		p.pos++
		if name == "class" {
			for _, part := range parts {
				if part.isRef {
					continue
				}
				if err := checkClasses(line, strings.Fields(part.text)); err != nil {
					return false, err
				}
			}
		}
		node.attrs[name] = parts
	}
}

func checkClasses(line int, names []string) error {
	for _, name := range names {
		if !layoutClasses[name] {
			known := make([]string, 0, len(layoutClasses))
			for class := range layoutClasses {
				known = append(known, class)
			}
			slices.Sort(known)
			return layoutFail(line, "class %q is not known; use %s", name, strings.Join(known, ", "))
		}
	}
	return nil
}

// parts reads text and expressions up to where stop says so.
func (p *layoutParser) parts(stop func(rest string) bool) ([]layoutPart, error) {
	var out []layoutPart
	start := p.pos
	text := func() {
		if start < p.pos {
			out = append(out, layoutPart{text: html.UnescapeString(blanks.ReplaceAllString(p.src[start:p.pos], " "))})
		}
	}
	for p.pos < len(p.src) {
		rest := p.src[p.pos:]
		if strings.HasPrefix(rest, script.Open) {
			text()
			line := p.line()
			from := rest[len(script.Open):]
			after, err := script.Skip(from, script.Close)
			if err != nil {
				return nil, layoutFail(line, "%s", layoutErrorText(err))
			}
			part := layoutPart{isRef: true, expr: from[:len(from)-len(after)-len(script.Close)]}
			if m := layoutField.FindStringSubmatch(part.expr); m != nil {
				part.field = strings.FieldsFunc(m[1], func(r rune) bool { return r == '.' })
				if part.field == nil {
					part.field = []string{}
				}
			}
			out = append(out, part)
			p.pos = len(p.src) - len(after)
			start = p.pos
			continue
		}
		if stop(rest) {
			break
		}
		p.pos++
	}
	text()
	return out, nil
}

// layoutFill fills in one display and keeps the sum of its output in bounds.
type layoutFill struct {
	env         script.Env
	entry       string
	galleries   []pictures.Gallery
	count, size int
}

func (f *layoutFill) add(line, text int) error {
	f.count++
	f.size += text
	if f.count > maxLayoutNodes || f.size > maxLayoutText {
		return layoutFail(line, "the layout gets too long for this many entries")
	}
	return nil
}

func (f *layoutFill) eval(line int, part layoutPart) (any, error) {
	value, err := script.Eval(part.expr, f.env)
	if err != nil {
		return nil, layoutFail(line, "%s", layoutErrorText(err))
	}
	return value, nil
}

// plain joins the parts of an attribute.
func (f *layoutFill) plain(line int, parts []layoutPart) (string, error) {
	var b strings.Builder
	for _, part := range parts {
		if !part.isRef {
			b.WriteString(part.text)
			continue
		}
		value, err := f.eval(line, part)
		if err != nil {
			return "", err
		}
		b.WriteString(layoutText(value))
	}
	return b.String(), nil
}

// layoutText is how a value reads: nothing for null, and a list by its items.
func layoutText(value any) string {
	switch v := value.(type) {
	case nil:
		return ""
	case bool:
		if v {
			return "Yes"
		}
		return "No"
	case []any:
		items := make([]string, len(v))
		for i, item := range v {
			items[i] = layoutText(item)
		}
		return strings.Join(items, ", ")
	}
	text, err := script.Text(value)
	if err != nil {
		return ""
	}
	return text
}

func (f *layoutFill) hidden(node *layoutNode) (bool, error) {
	parts, ok := node.attrs["hidden"]
	if !ok {
		return false, nil
	}
	if len(parts) == 1 && parts[0].isRef {
		value, err := f.eval(node.line, parts[0])
		return script.Truthy(value), err
	}
	return true, nil
}

func (f *layoutFill) nodes(nodes []*layoutNode) ([]LayoutNode, error) {
	out := []LayoutNode{}
	for _, node := range nodes {
		if node.tag == "" {
			for _, part := range node.text {
				next := LayoutNode{Text: part.text}
				if part.isRef {
					value, err := f.eval(node.line, part)
					if err != nil {
						return nil, err
					}
					next.Text = layoutText(value)
					if part.field != nil && value != nil {
						next.Field = &part.field
					}
				}
				if next.Text == "" && next.Field == nil {
					continue
				}
				if err := f.add(node.line, len(next.Text)); err != nil {
					return nil, err
				}
				out = append(out, next)
			}
			continue
		}
		hidden, err := f.hidden(node)
		if err != nil {
			return nil, err
		}
		if hidden {
			continue
		}
		if err := f.add(node.line, 0); err != nil {
			return nil, err
		}
		next := LayoutNode{Tag: node.tag}
		if parts, ok := node.attrs["class"]; ok {
			text, err := f.plain(node.line, parts)
			if err != nil {
				return nil, err
			}
			next.Class = strings.Fields(text)
			if err := checkClasses(node.line, next.Class); err != nil {
				return nil, err
			}
		}
		if node.tag == "img" {
			shown, err := f.pictures(node, next)
			if err != nil {
				return nil, err
			}
			out = append(out, shown...)
			continue
		}
		if node.tag == "progress" || node.tag == "meter" {
			if next.Value, err = f.number(node, "value", 0); err != nil {
				return nil, err
			}
			if next.Max, err = f.number(node, "max", 1); err != nil {
				return nil, err
			}
		} else if next.Children, err = f.nodes(node.children); err != nil {
			return nil, err
		}
		out = append(out, next)
	}
	return out, nil
}

// pictures finds what an "img" shows: one picture, or one for each name of a
// list. A name without a picture stays as text.
func (f *layoutFill) pictures(node *layoutNode, base LayoutNode) ([]LayoutNode, error) {
	parts := node.attrs["src"]
	var names []string
	if len(parts) == 1 && parts[0].isRef {
		value, err := f.eval(node.line, parts[0])
		if err != nil {
			return nil, err
		}
		names = pictureNames(value)
	} else {
		name, err := f.plain(node.line, parts)
		if err != nil {
			return nil, err
		}
		names = pictureNames(name)
	}
	var out []LayoutNode
	for _, name := range names {
		if err := f.add(node.line, len(name)); err != nil {
			return nil, err
		}
		picture, ok := pictures.Find(f.galleries, f.entry, name)
		if !ok {
			out = append(out, LayoutNode{Text: name})
			continue
		}
		next := base
		next.Text, next.Picture = name, &picture
		out = append(out, next)
	}
	return out, nil
}

// number reads an attribute of a bar. A value that is not stored yet is fallback.
func (f *layoutFill) number(node *layoutNode, name string, fallback float64) (*float64, error) {
	text, err := f.plain(node.line, node.attrs[name])
	if err != nil {
		return nil, err
	}
	if text = strings.TrimSpace(text); text == "" {
		return &fallback, nil
	}
	n, err := strconv.ParseFloat(text, 64)
	if err != nil || n != n || n > 1e15 || n < -1e15 {
		return nil, layoutFail(node.line, "%q of <%s> is not a number: %.40q", name, node.tag, text)
	}
	return &n, nil
}
