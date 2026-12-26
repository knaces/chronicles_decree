package defaults

import (
	"fmt"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

// ParseError reports a JSONC syntax error using 1-based line and column.
type ParseError struct {
	Line   int
	Column int
	Msg    string
}

func (e *ParseError) Error() string {
	return fmt.Sprintf("line %d, column %d: %s", e.Line, e.Column, e.Msg)
}

// ParseJSONC parses lenient JSONC with strict JSON values.
//
// Accepted leniencies:
//   - // line comments and /* */ block comments outside strings and text blocks
//   - trailing commas in objects and arrays
//   - <<< ... >>> raw text blocks (literal string content, multiline, no escapes)
//
// Everything else is strict JSON: quoted keys, UTF-8 strings, JSON number
// grammar, no duplicate object keys, and no trailing data.
func ParseJSONC(data []byte) (any, error) {
	p := &parser{data: data, line: 1, col: 1}
	if len(data) >= 3 && data[0] == 0xEF && data[1] == 0xBB && data[2] == 0xBF {
		p.pos = 3
	}
	if err := p.skipSpace(); err != nil {
		return nil, err
	}
	if p.pos >= len(p.data) {
		return nil, p.errAt(p.line, p.col, "unexpected end of input")
	}
	v, err := p.parseValue()
	if err != nil {
		return nil, err
	}
	if err := p.skipSpace(); err != nil {
		return nil, err
	}
	if p.pos != len(p.data) {
		return nil, p.errAt(p.line, p.col, "unexpected trailing content")
	}
	return v, nil
}

type parser struct {
	data []byte
	pos  int
	line int
	col  int
	// depth counts open objects and arrays. Imported files come through here,
	// and nesting without a limit would exhaust the stack.
	depth int
}

const maxDepth = 1000

func (p *parser) errAt(line, col int, msg string) error {
	return &ParseError{Line: line, Column: col, Msg: msg}
}

func (p *parser) err(msg string) error {
	return p.errAt(p.line, p.col, msg)
}

func (p *parser) advance() {
	if p.pos >= len(p.data) {
		return
	}
	b := p.data[p.pos]
	if b == '\r' {
		p.pos++
		if p.pos < len(p.data) && p.data[p.pos] == '\n' {
			p.pos++
		}
		p.line++
		p.col = 1
		return
	}
	p.pos++
	if b == '\n' {
		p.line++
		p.col = 1
		return
	}
	if b&0xC0 == 0x80 {
		return
	}
	p.col++
}

func (p *parser) skipSpace() error {
	for p.pos < len(p.data) {
		b := p.data[p.pos]
		switch b {
		case ' ', '\t', '\n', '\r':
			p.advance()
		case '/':
			if p.pos+1 >= len(p.data) {
				return p.err("unexpected '/'")
			}
			next := p.data[p.pos+1]
			switch next {
			case '/':
				p.advance()
				p.advance()
				for p.pos < len(p.data) && p.data[p.pos] != '\n' && p.data[p.pos] != '\r' {
					p.advance()
				}
			case '*':
				startLine, startCol := p.line, p.col
				p.advance()
				p.advance()
				closed := false
				for p.pos < len(p.data) {
					if p.data[p.pos] == '*' && p.pos+1 < len(p.data) && p.data[p.pos+1] == '/' {
						p.advance()
						p.advance()
						closed = true
						break
					}
					p.advance()
				}
				if !closed {
					return p.errAt(startLine, startCol, "unterminated block comment")
				}
			default:
				return p.err("unexpected '/'")
			}
		default:
			return nil
		}
	}
	return nil
}

func (p *parser) parseValue() (any, error) {
	if err := p.skipSpace(); err != nil {
		return nil, err
	}
	if p.pos >= len(p.data) {
		return nil, p.err("unexpected end of input")
	}
	if p.depth++; p.depth > maxDepth {
		return nil, p.err("nested too deeply")
	}
	defer func() { p.depth-- }()
	switch b := p.data[p.pos]; {
	case b == '{':
		return p.parseObject()
	case b == '[':
		return p.parseArray()
	case b == '"':
		return p.parseString()
	case b == '<':
		if p.hasPrefix("<<<") {
			return p.parseTextBlock()
		}
		return nil, p.err("unexpected character '<'")
	case b == 't':
		return p.parseLiteral("true", true)
	case b == 'f':
		return p.parseLiteral("false", false)
	case b == 'n':
		return p.parseLiteral("null", nil)
	case b == '-' || (b >= '0' && b <= '9'):
		return p.parseNumber()
	default:
		return nil, p.err(fmt.Sprintf("unexpected character %q", b))
	}
}

func (p *parser) hasPrefix(s string) bool {
	return p.pos+len(s) <= len(p.data) && string(p.data[p.pos:p.pos+len(s)]) == s
}

func (p *parser) parseLiteral(lit string, value any) (any, error) {
	startLine, startCol := p.line, p.col
	if !p.hasPrefix(lit) {
		return nil, p.errAt(startLine, startCol, fmt.Sprintf("invalid literal, expected %s", lit))
	}
	for i := 0; i < len(lit); i++ {
		p.advance()
	}
	return value, nil
}

func (p *parser) parseObject() (any, error) {
	p.advance() // '{'
	result := map[string]any{}
	if err := p.skipSpace(); err != nil {
		return nil, err
	}
	if p.pos >= len(p.data) {
		return nil, p.err("unterminated object")
	}
	if p.data[p.pos] == '}' {
		p.advance()
		return result, nil
	}
	for {
		if err := p.skipSpace(); err != nil {
			return nil, err
		}
		if p.pos >= len(p.data) {
			return nil, p.err("unterminated object")
		}
		if p.data[p.pos] != '"' {
			return nil, p.err("expected quoted object key")
		}
		keyLine, keyCol := p.line, p.col
		key, err := p.parseString()
		if err != nil {
			return nil, err
		}
		if err := p.skipSpace(); err != nil {
			return nil, err
		}
		if p.pos >= len(p.data) || p.data[p.pos] != ':' {
			return nil, p.err("expected ':' after object key")
		}
		p.advance()
		if err := p.skipSpace(); err != nil {
			return nil, err
		}
		val, err := p.parseValue()
		if err != nil {
			return nil, err
		}
		if _, dup := result[key]; dup {
			return nil, p.errAt(keyLine, keyCol, fmt.Sprintf("duplicate object key %q", key))
		}
		result[key] = val
		if err := p.skipSpace(); err != nil {
			return nil, err
		}
		if p.pos >= len(p.data) {
			return nil, p.err("unterminated object")
		}
		switch p.data[p.pos] {
		case '}':
			p.advance()
			return result, nil
		case ',':
			p.advance()
			if err := p.skipSpace(); err != nil {
				return nil, err
			}
			if p.pos >= len(p.data) {
				return nil, p.err("unterminated object")
			}
			if p.data[p.pos] == '}' {
				p.advance()
				return result, nil
			}
		default:
			return nil, p.err("expected ',' or '}' in object")
		}
	}
}

func (p *parser) parseArray() (any, error) {
	p.advance() // '['
	result := []any{}
	if err := p.skipSpace(); err != nil {
		return nil, err
	}
	if p.pos >= len(p.data) {
		return nil, p.err("unterminated array")
	}
	if p.data[p.pos] == ']' {
		p.advance()
		return result, nil
	}
	for {
		val, err := p.parseValue()
		if err != nil {
			return nil, err
		}
		result = append(result, val)
		if err := p.skipSpace(); err != nil {
			return nil, err
		}
		if p.pos >= len(p.data) {
			return nil, p.err("unterminated array")
		}
		switch p.data[p.pos] {
		case ']':
			p.advance()
			return result, nil
		case ',':
			p.advance()
			if err := p.skipSpace(); err != nil {
				return nil, err
			}
			if p.pos >= len(p.data) {
				return nil, p.err("unterminated array")
			}
			if p.data[p.pos] == ']' {
				p.advance()
				return result, nil
			}
		default:
			return nil, p.err("expected ',' or ']' in array")
		}
	}
}

func (p *parser) parseString() (string, error) {
	startLine, startCol := p.line, p.col
	p.advance() // opening quote
	var sb strings.Builder
	for {
		if p.pos >= len(p.data) {
			return "", p.errAt(startLine, startCol, "unterminated string")
		}
		b := p.data[p.pos]
		switch {
		case b == '"':
			p.advance()
			return sb.String(), nil
		case b == '\\':
			escLine, escCol := p.line, p.col
			p.advance()
			if p.pos >= len(p.data) {
				return "", p.errAt(startLine, startCol, "unterminated string")
			}
			esc := p.data[p.pos]
			p.advance()
			switch esc {
			case '"':
				sb.WriteByte('"')
			case '\\':
				sb.WriteByte('\\')
			case '/':
				sb.WriteByte('/')
			case 'b':
				sb.WriteByte('\b')
			case 'f':
				sb.WriteByte('\f')
			case 'n':
				sb.WriteByte('\n')
			case 'r':
				sb.WriteByte('\r')
			case 't':
				sb.WriteByte('\t')
			case 'u':
				r, err := p.parseUnicodeEscape(escLine, escCol)
				if err != nil {
					return "", err
				}
				sb.WriteRune(r)
			default:
				return "", p.errAt(escLine, escCol, fmt.Sprintf("invalid escape sequence '\\%c'", esc))
			}
		case b < 0x20:
			return "", p.err("unescaped control character in string")
		default:
			r, size := utf8.DecodeRune(p.data[p.pos:])
			if r == utf8.RuneError && size == 1 {
				return "", p.err("invalid UTF-8 in string")
			}
			sb.Write(p.data[p.pos : p.pos+size])
			for i := 0; i < size; i++ {
				p.advance()
			}
		}
	}
}

func (p *parser) parseUnicodeEscape(escLine, escCol int) (rune, error) {
	hi, err := p.readHex4(escLine, escCol)
	if err != nil {
		return 0, err
	}
	if utf16.IsSurrogate(rune(hi)) {
		if hi >= 0xDC00 {
			return 0, p.errAt(escLine, escCol, "invalid unicode escape: lone low surrogate")
		}
		if p.pos+1 >= len(p.data) || p.data[p.pos] != '\\' || p.data[p.pos+1] != 'u' {
			return 0, p.errAt(escLine, escCol, "invalid unicode escape: missing low surrogate")
		}
		p.advance()
		p.advance()
		lo, err := p.readHex4(escLine, escCol)
		if err != nil {
			return 0, err
		}
		if lo < 0xDC00 || lo > 0xDFFF {
			return 0, p.errAt(escLine, escCol, "invalid unicode escape: invalid low surrogate")
		}
		return utf16.DecodeRune(rune(hi), rune(lo)), nil
	}
	return rune(hi), nil
}

func (p *parser) readHex4(escLine, escCol int) (uint16, error) {
	var value uint16
	for i := 0; i < 4; i++ {
		if p.pos >= len(p.data) {
			return 0, p.errAt(escLine, escCol, "invalid unicode escape: expected 4 hex digits")
		}
		b := p.data[p.pos]
		var digit uint16
		switch {
		case b >= '0' && b <= '9':
			digit = uint16(b - '0')
		case b >= 'a' && b <= 'f':
			digit = uint16(b-'a') + 10
		case b >= 'A' && b <= 'F':
			digit = uint16(b-'A') + 10
		default:
			return 0, p.errAt(p.line, p.col, "invalid unicode escape: expected hex digit")
		}
		p.advance()
		value = value*16 + digit
	}
	return value, nil
}

func (p *parser) parseTextBlock() (any, error) {
	startLine, startCol := p.line, p.col
	for i := 0; i < 3; i++ {
		p.advance()
	}
	start := p.pos
	for p.pos < len(p.data) {
		if p.pos+2 < len(p.data) && p.data[p.pos] == '>' && p.data[p.pos+1] == '>' && p.data[p.pos+2] == '>' {
			content := string(p.data[start:p.pos])
			p.advance()
			p.advance()
			p.advance()
			return content, nil
		}
		p.advance()
	}
	return nil, p.errAt(startLine, startCol, "unterminated text block, expected '>>>'")
}

func (p *parser) parseNumber() (any, error) {
	startPos := p.pos
	startLine, startCol := p.line, p.col
	if p.data[p.pos] == '-' {
		p.advance()
		if p.pos >= len(p.data) {
			return nil, p.errAt(startLine, startCol, "invalid number")
		}
	}
	if p.data[p.pos] == '0' {
		p.advance()
		if p.pos < len(p.data) && p.data[p.pos] >= '0' && p.data[p.pos] <= '9' {
			return nil, p.errAt(startLine, startCol, "invalid number: leading zero")
		}
	} else if p.data[p.pos] >= '1' && p.data[p.pos] <= '9' {
		for p.pos < len(p.data) && p.data[p.pos] >= '0' && p.data[p.pos] <= '9' {
			p.advance()
		}
	} else {
		return nil, p.errAt(startLine, startCol, "invalid number")
	}
	if p.pos < len(p.data) && p.data[p.pos] == '.' {
		p.advance()
		if p.pos >= len(p.data) || p.data[p.pos] < '0' || p.data[p.pos] > '9' {
			return nil, p.errAt(p.line, p.col, "invalid number: expected digit after decimal point")
		}
		for p.pos < len(p.data) && p.data[p.pos] >= '0' && p.data[p.pos] <= '9' {
			p.advance()
		}
	}
	if p.pos < len(p.data) && (p.data[p.pos] == 'e' || p.data[p.pos] == 'E') {
		p.advance()
		if p.pos < len(p.data) && (p.data[p.pos] == '+' || p.data[p.pos] == '-') {
			p.advance()
		}
		if p.pos >= len(p.data) || p.data[p.pos] < '0' || p.data[p.pos] > '9' {
			return nil, p.errAt(p.line, p.col, "invalid number: expected exponent digits")
		}
		for p.pos < len(p.data) && p.data[p.pos] >= '0' && p.data[p.pos] <= '9' {
			p.advance()
		}
	}
	raw := string(p.data[startPos:p.pos])
	f, err := strconv.ParseFloat(raw, 64)
	if err != nil {
		return nil, p.errAt(startLine, startCol, fmt.Sprintf("invalid number %q", raw))
	}
	return f, nil
}
