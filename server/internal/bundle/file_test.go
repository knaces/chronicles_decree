package bundle

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
)

func TestDecodeFile(t *testing.T) {
	item := func(body string) string {
		return `{"format":"chronicles-decree","version":1,"kind":"universe","items":[{"a":` + body + `}]}`
	}
	for _, tc := range []struct{ name, in, want string }{
		{"plain JSON stays as it is", item(`"<<<x>>> // y /* z */",  "n":12345678901234567890`), `{"a":"<<<x>>> // y /* z */",  "n":12345678901234567890}`},
		{"text block", item("<<<He said \"hi\"\nand left \\ // no comment>>>"), `{"a":"He said \"hi\"\nand left \\ // no comment"}`},
		{"comments and trailing comma", "\ufeff// top\n" + item("1, /* b */"), `{"a":1}`},
		{"markers inside a text", "// c\n" + item(`"<<<x>>> // y"`), `{"a":"\u003c\u003c\u003cx\u003e\u003e\u003e // y"}`},
	} {
		b, err := DecodeFile([]byte(tc.in))
		if err != nil {
			t.Errorf("%s: %v", tc.name, err)
			continue
		}
		if got := string(b.Items[0]); got != tc.want {
			t.Errorf("%s: %s, want %s", tc.name, got, tc.want)
		}
	}
	for in, want := range map[string]string{
		"{\n  \"format\": oops}":       "line 2, column 13",
		strings.Repeat("[", 5_000_000): "nested too deeply",
		"// c\n" + `{"format":"chronicles-decree","version":1,"kind":"universe","items":[{}],"x":1}`: "unknown field",
	} {
		if _, err := DecodeFile([]byte(in)); err == nil || !strings.Contains(errText(err), want) {
			t.Errorf("DecodeFile(%.40q) = %v, want %q", in, errText(err), want)
		}
	}
}

func errText(err error) string {
	var e *apperr.Error
	if errors.As(err, &e) {
		return fmt.Sprint(e, e.Details)
	}
	return fmt.Sprint(err)
}
