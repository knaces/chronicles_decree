package regex

import "testing"

func TestCutUnclosed(t *testing.T) {
	e, err := Compile([]Rule{{
		Name: "plan", Targets: []string{TargetToUserResponse},
		BoundaryBegin: "<plan>", BoundaryEnd: "</plan>", Find: `<plan>[\s\S]*?</plan>`,
	}})
	if err != nil {
		t.Fatal(err)
	}
	for in, want := range map[string]string{
		"a <plan>secret":               "a ",
		"<plan>x</plan>b <plan>secret": "<plan>x</plan>b ",
		"<plan>x</plan>b":              "<plan>x</plan>b",
		"<plan>secret":                 "",
	} {
		if got := e.CutUnclosed(in, TargetToUserResponse); got != want {
			t.Errorf("CutUnclosed(%q) = %q, want %q", in, got, want)
		}
	}
}
