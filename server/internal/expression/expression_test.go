package expression

import (
	"reflect"
	"testing"

	"chronicles-decree/server/internal/media"
)

func TestPicturesAndNames(t *testing.T) {
	got := Pictures([]media.Asset{
		{ID: "a", Tags: []string{"portrait", "Expression: Very Happy"}},
		{ID: "b", Tags: []string{"expression:joy", "expression:"}},
		{ID: "c", Tags: []string{"expression:joy", "expression:a/b"}},
	})
	want := []Picture{{"very_happy", "a"}, {"joy", "b"}, {"joy", "c"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("pictures = %v, want %v", got, want)
	}
	if names := Names(got); !reflect.DeepEqual(names, []string{"very_happy", "joy"}) {
		t.Fatalf("names = %v", names)
	}
}

func TestDetect(t *testing.T) {
	names := []string{"joy", "anger", "very_sad", "surprise"}
	keywords := map[string][]string{
		"joy": {"smile", "laugh*"}, "anger": {"rolls her eyes", "\u6012"}, "surprise": {"*", ""},
	}
	for text, want := range map[string]string{
		"She laughed, then laughed again. Anger faded.": "joy",
		"A smile. Then anger.":                          "anger",
		"Anger. Then a smile!":                          "joy",
		"She rolls her eyes.":                           "anger",
		"He looked very sad":                            "very_sad",
		"smiles and slaughter":                          "",
		"\u5f7c\u5973\u306f\u6012\u3063\u305f\u3002":    "anger",
		"laugh laugh laugh, anger anger":                "joy",
		"":                                              "",
	} {
		if got := Detect(text, names, keywords); got != want {
			t.Errorf("Detect(%q) = %q, want %q", text, got, want)
		}
	}
	if got := Detect("anger", []string{"joy"}, nil); got != "" {
		t.Errorf("a feeling without a picture was chosen: %q", got)
	}
}
