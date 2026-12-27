package commands

import "testing"

func TestParseBackground(t *testing.T) {
	for text, want := range map[string]BackgroundCommand{
		"tavern, night": {Picture: "tavern, night"},
		"tavern, opacity=40%, fit=Fit pick=random": {Picture: "tavern", Opacity: 40, Fit: "fit", Pick: "random"},
		"pick=2 old inn": {Picture: "old inn", Pick: "2"},
		"opacity=80":     {Opacity: 80},
		"none":           {Picture: "none"},
		"opacity tavern": {Picture: "opacity tavern"},
	} {
		if got, err := parseBackground(text); err != nil || got != want {
			t.Errorf("%q = %+v, %v", text, got, err)
		}
	}
	for _, text := range []string{"inn opacity=0", "inn opacity=101", "inn fit=zoom", "inn pick=-1", "inn pick=x"} {
		if got, err := parseBackground(text); err == nil {
			t.Errorf("%q = %+v", text, got)
		}
	}
}
