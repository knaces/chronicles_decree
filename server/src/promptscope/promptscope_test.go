package promptscope_test

import (
	"encoding/json"
	"errors"
	"testing"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/promptscope"
)

func TestNormalizeEmptyMeansAll(t *testing.T) {
	t.Parallel()
	for _, raw := range [][]promptscope.Surface{nil, {}, {"", " "}} {
		got, err := promptscope.Normalize(raw)
		if err != nil {
			t.Fatalf("Normalize(%v): %v", raw, err)
		}
		if !got.Equal(promptscope.All()) {
			t.Fatalf("Normalize(%v) = %v, want all", raw, got)
		}
	}
}

func TestNormalizeCanonicalOrderAndDuplicates(t *testing.T) {
	t.Parallel()
	got, err := promptscope.Normalize([]promptscope.Surface{
		promptscope.Universe, promptscope.User, promptscope.Universe, promptscope.Party,
	})
	if err != nil {
		t.Fatalf("Normalize: %v", err)
	}
	want := promptscope.Set{promptscope.User, promptscope.Party, promptscope.Universe}
	if !got.Equal(want) {
		t.Fatalf("Normalize = %v, want %v", got, want)
	}
}

func TestNormalizeRejectsUnknown(t *testing.T) {
	t.Parallel()
	if _, err := promptscope.Normalize([]promptscope.Surface{"camera"}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("unknown scope = %v, want ErrValidation", err)
	}
}

func TestEncodeDecodeRoundTrip(t *testing.T) {
	t.Parallel()
	encoded := promptscope.Encode(promptscope.Set{promptscope.User, promptscope.Universe})
	if encoded != `["user","universe"]` {
		t.Fatalf("Encode = %s", encoded)
	}
	got := promptscope.Decode(encoded)
	if !got.Equal(promptscope.Set{promptscope.User, promptscope.Universe}) {
		t.Fatalf("Decode = %v", got)
	}
}

func TestDecodeFallsBackToAll(t *testing.T) {
	t.Parallel()
	for _, raw := range []string{"", "  ", "{", `["camera"]`} {
		if got := promptscope.Decode(raw); !got.Equal(promptscope.All()) {
			t.Fatalf("Decode(%q) = %v, want all", raw, got)
		}
	}
}

func TestJSONRoundTrip(t *testing.T) {
	t.Parallel()
	type holder struct {
		Scope promptscope.Set `json:"scope,omitempty"`
	}
	raw, err := json.Marshal(holder{Scope: promptscope.Set{promptscope.Party}})
	if err != nil {
		t.Fatalf("Marshal: %v", err)
	}
	if string(raw) != `{"scope":["party"]}` {
		t.Fatalf("Marshal = %s", raw)
	}
	var decoded holder
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("Unmarshal: %v", err)
	}
	if !decoded.Scope.Equal(promptscope.Set{promptscope.Party}) {
		t.Fatalf("Unmarshal = %v", decoded.Scope)
	}
	empty, err := json.Marshal(holder{})
	if err != nil {
		t.Fatalf("Marshal empty: %v", err)
	}
	if string(empty) != `{}` {
		t.Fatalf("empty scope = %s, want omitted", empty)
	}
}

func TestIncludesEmptyAndSubset(t *testing.T) {
	t.Parallel()
	var empty promptscope.Set
	if !empty.Includes(promptscope.Party) {
		t.Fatal("empty set must include every surface")
	}
	only := promptscope.Set{promptscope.User}
	if !only.Includes(promptscope.User) {
		t.Fatal("user scope must include user")
	}
	if only.Includes(promptscope.Universe) {
		t.Fatal("user scope must not include universe")
	}
}
