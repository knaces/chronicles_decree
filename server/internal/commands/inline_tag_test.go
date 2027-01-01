package commands

import "testing"

func TestInlineTagLeftOpen(t *testing.T) {
	r := NewActionRegistry()
	for _, tag := range []ActionTag{{Tag: "db", Commands: true}, {Tag: "expression", Commands: true, Command: "expression", Inline: true}} {
		if err := r.Register(tag); err != nil {
			t.Fatal(err)
		}
	}
	for in, want := range map[string]string{
		"a <expression>joy</expression> b":                                       "a  b",
		"a <expression>joy":                                                      "a",
		"a\n<db>\n/db chat set mood cal":                                         "a",
		"a <DB>/db x</db> b <db>\n/db y":                                         "a  b",
		"a\n<expression>joy\nb":                                                  "a\n\nb",
		"<expression>x</expression>a <expression>":                               "a",
		"She smiles. <expression>joy\nShe leaves. <expression>calm</expression>": "She smiles. \nShe leaves.",
	} {
		if got, _, _ := r.Extract(in); got != want {
			t.Errorf("Extract(%q) = %q, want %q", in, got, want)
		}
	}
	if got, _ := r.StreamGate("a\n<expression>joy\nb"); got != "a\n\nb" {
		t.Errorf("StreamGate = %q", got)
	}
	if got, _ := r.StreamGate("<expression>joy\nShe leaves. <expression>calm</expression>"); got != "\nShe leaves. " {
		t.Errorf("StreamGate over two lines = %q", got)
	}
	for in, want := range map[string]string{"a <expres": "a ", "a <b": "a <b", "a <": "a ", "a <i>x": "a <i>x"} {
		if got := r.WithholdPartial(in); got != want {
			t.Errorf("WithholdPartial(%q) = %q, want %q", in, got, want)
		}
	}
	out := TransformResponse(ResponseTransform{Actions: r}, ResponseInput{Text: "x <expression>joy</expression>", Final: true})
	if out.Text != "x" || len(out.Commands) != 1 || out.Commands[0].Text != "/expression joy" {
		t.Errorf("transform = %+v", out)
	}
}
