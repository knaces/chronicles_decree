package webfetch

import (
	"bytes"
	"slices"
	"strings"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// skipped elements hold no story facts: code, controls, and page furniture.
var skipped = map[atom.Atom]bool{
	atom.Script: true, atom.Style: true, atom.Noscript: true, atom.Template: true,
	atom.Svg: true, atom.Math: true, atom.Iframe: true, atom.Object: true, atom.Canvas: true,
	atom.Nav: true, atom.Footer: true, atom.Aside: true, atom.Form: true,
	atom.Button: true, atom.Select: true, atom.Textarea: true, atom.Head: true,
}

var blocks = map[atom.Atom]bool{
	atom.P: true, atom.Div: true, atom.Section: true, atom.Article: true, atom.Main: true,
	atom.Header: true, atom.Ul: true, atom.Ol: true, atom.Li: true, atom.Dl: true, atom.Dt: true,
	atom.Dd: true, atom.Table: true, atom.Tr: true, atom.Caption: true, atom.Blockquote: true,
	atom.Pre: true, atom.Br: true, atom.Hr: true, atom.Figure: true, atom.Figcaption: true,
	atom.H1: true, atom.H2: true, atom.H3: true, atom.H4: true, atom.H5: true, atom.H6: true,
}

var headings = map[atom.Atom]string{
	atom.H1: "# ", atom.H2: "## ", atom.H3: "### ", atom.H4: "### ", atom.H5: "### ", atom.H6: "### ",
}

// htmlText returns the title and the readable text of a page: its main part
// when it marks one, else the whole body.
func htmlText(body []byte) (title, text string) {
	doc, err := html.Parse(bytes.NewReader(body))
	if err != nil {
		return "", ""
	}
	if node := find(doc, func(n *html.Node) bool { return n.DataAtom == atom.Title }); node != nil && node.FirstChild != nil {
		title = strings.Join(strings.Fields(node.FirstChild.Data), " ")
	}
	for _, match := range []func(*html.Node) bool{
		// MediaWiki, which most lore wikis run on, keeps menus inside <main>.
		func(n *html.Node) bool { return hasClass(n, "mw-parser-output") },
		func(n *html.Node) bool { return n.DataAtom == atom.Main || attr(n, "role") == "main" },
		func(n *html.Node) bool { return n.DataAtom == atom.Article },
		func(n *html.Node) bool { return n.DataAtom == atom.Body },
	} {
		if root := find(doc, match); root != nil {
			if text = readable(root); text != "" {
				return title, text
			}
		}
	}
	return title, ""
}

func find(n *html.Node, match func(*html.Node) bool) *html.Node {
	for node := range n.Descendants() {
		if node.Type == html.ElementNode && match(node) {
			return node
		}
	}
	return nil
}

func attr(n *html.Node, name string) string {
	for _, a := range n.Attr {
		if a.Key == name {
			return a.Val
		}
	}
	return ""
}

func hasClass(n *html.Node, names ...string) bool {
	for class := range strings.FieldsSeq(attr(n, "class")) {
		if slices.Contains(names, class) {
			return true
		}
	}
	return false
}

// hidden reports text a visitor does not see, which is also where text aimed
// at a model would be put, and navigation, edit links, and footnotes of wikis.
func hidden(n *html.Node) bool {
	for _, a := range n.Attr {
		switch a.Key {
		case "hidden":
			return true
		case "aria-hidden":
			if a.Val == "true" {
				return true
			}
		case "style":
			style := strings.ToLower(strings.ReplaceAll(a.Val, " ", ""))
			if strings.Contains(style, "display:none") || strings.Contains(style, "visibility:hidden") {
				return true
			}
		case "role":
			if a.Val == "navigation" {
				return true
			}
		}
	}
	return hasClass(n, "mw-editsection", "reference", "references", "navbox", "toc")
}

func readable(root *html.Node) string {
	var lines []string
	var line strings.Builder
	prefix := ""
	flush := func() {
		if text := strings.Join(strings.Fields(line.String()), " "); text != "" {
			lines = append(lines, prefix+text)
			prefix = ""
		}
		line.Reset()
	}
	var walk func(n *html.Node)
	walk = func(n *html.Node) {
		if n.Type == html.TextNode {
			line.WriteString(n.Data)
			return
		}
		if n.Type != html.ElementNode || skipped[n.DataAtom] || hidden(n) {
			return
		}
		block := blocks[n.DataAtom]
		if block {
			flush()
			prefix = headings[n.DataAtom]
			if n.DataAtom == atom.Li {
				prefix = "- "
			}
		}
		for child := n.FirstChild; child != nil; child = child.NextSibling {
			walk(child)
		}
		switch {
		case block:
			flush()
			prefix = ""
		case n.DataAtom == atom.Td || n.DataAtom == atom.Th:
			line.WriteString(" | ")
		}
	}
	walk(root)
	flush()
	return strings.Join(lines, "\n")
}
