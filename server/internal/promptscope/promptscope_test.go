package promptscope

import (
	"testing"

	"chronicles-decree/server/internal/apperr"
)

func TestAllAndNormalize(t *testing.T) {
	all := All()
	if len(all) != 3 || all[0] != User || all[1] != Party || all[2] != Universe {
		t.Fatalf("All() = %v", all)
	}
	got, err := Normalize([]Surface{"Universe", " user ", "party", "user", ""})
	if err != nil {
		t.Fatalf("Normalize: %v", err)
	}
	if !got.Equal(All()) {
		t.Fatalf("Normalize = %v, want canonical all", got)
	}
	empty, err := Normalize(nil)
	if err != nil || !empty.Equal(All()) {
		t.Fatalf("Normalize(nil) = %v, %v", empty, err)
	}
	party, err := Normalize([]Surface{Universe, Party})
	if err != nil || len(party) != 2 || party[0] != Party || party[1] != Universe {
		t.Fatalf("Normalize subset = %v, %v", party, err)
	}
}

func TestNormalizeRejectsUnknown(t *testing.T) {
	_, err := Normalize([]Surface{"user", "narrator"})
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("err = %v, want validation", err)
	}
	if _, err := NormalizeStrings([]string{"user", "narrator"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("NormalizeStrings err = %v, want validation", err)
	}
	if _, err := NormalizeStrings([]string{"user"}); err != nil {
		t.Fatalf("NormalizeStrings valid: %v", err)
	}
}

func TestScopeAndStageIDs(t *testing.T) {
	if ScopeMain != "main" || ScopeImage != "image" || ScopePartyGroup != "party:group" ||
		ScopeUniverseUser != "universe:user" || ScopeUniversePartyGroup != "universe:party:group" {
		t.Fatalf("scope constants changed")
	}
	if StageMain != "main" || StagePartyGroup != "party:group" {
		t.Fatalf("stage constants changed")
	}
	if got := PartyScope("  m1 "); got != "party:m1" {
		t.Fatalf("PartyScope = %q", got)
	}
	if got := UniversePartyScope(" m2 "); got != "universe:party:m2" {
		t.Fatalf("UniversePartyScope = %q", got)
	}
	if got := StageParty(" m3 "); got != "party:m3" {
		t.Fatalf("StageParty = %q", got)
	}
	if got := StageUniverse(0); got != "universe:1" {
		t.Fatalf("StageUniverse(0) = %q", got)
	}
	if got := StageUniverse(-3); got != "universe:1" {
		t.Fatalf("StageUniverse(-3) = %q", got)
	}
	if got := StageUniverse(4); got != "universe:4" {
		t.Fatalf("StageUniverse(4) = %q", got)
	}
}

func TestIncludesDecodeEncode(t *testing.T) {
	var empty Set
	if !empty.Includes(User) || !empty.Includes(Party) || !empty.Includes(Universe) {
		t.Fatal("empty set must include every surface")
	}
	set, _ := Normalize([]Surface{Party})
	if set.Includes(User) || !set.Includes(Party) || set.Includes(Universe) {
		t.Fatalf("party set includes wrong surfaces: %v", set)
	}
	decoded := Decode(Encode(set))
	if !decoded.Equal(set) {
		t.Fatalf("decode(encode) = %v, want %v", decoded, set)
	}
	if got := Decode(""); !got.Equal(All()) {
		t.Fatalf("Decode(empty) = %v", got)
	}
	if got := Decode("not-json"); !got.Equal(All()) {
		t.Fatalf("Decode(invalid) = %v", got)
	}
}
