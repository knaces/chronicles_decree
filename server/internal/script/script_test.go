package script

import (
	"errors"
	"strings"
	"testing"
)

func testEnv() Env {
	return Env{
		Lookup: func(name string) (any, bool, error) {
			switch name {
			case "stats":
				return map[string]any{
					"hero": map[string]any{"hp": 12.0, "name": "Ana \"A\"", "tags": []any{"brave", 3.0}},
					"2nd":  map[string]any{"hp": 1.0}, "old man": "sad",
				}, true, nil
			case "broken":
				return nil, false, errors.New("lookup ran")
			}
			return nil, false, nil
		},
		Rand: func(n int) int { return n - 1 },
		Pictures: func(search string) ([]string, error) {
			if search == "joy,winter" {
				return []string{"a", "b", "c"}, nil
			}
			return nil, nil
		},
	}
}

func TestEval(t *testing.T) {
	for src, want := range map[string]string{
		"1 + 2 * 3 - 4 / 2":                      "5",
		`picture("joy,winter")`:                  "a",
		`picture("joy,winter", "random")`:        "c",
		`picture("joy,winter", 1)`:               "b",
		`picture("joy,winter", 3)`:               "null",
		`picture(null, "random")`:                "null",
		`json(pictures("joy,winter"))`:           `["a","b","c"]`,
		`default(picture("x"), "none")`:          "none",
		"(1 + 2) * -3":                           "-9",
		"7 % 4 + 0.1 + 0.2":                      "3.3000000000000003",
		"round(7 / 3, 2)":                        "2.33",
		"10000000 * 1000000":                     "10000000000000",
		"stats.hero.hp - 5":                      "7",
		"stats.2nd.hp":                           "1",
		`stats["old man"]`:                       "sad",
		"stats.hero.tags[1]":                     "3",
		"stats.hero.tags[9]":                     "null",
		"stats.villain.hp":                       "null",
		"default(stats.villain.hp, 20) + 1":      "21",
		"stats.hero.hp <= 0 || 2 > 1":            "true",
		"!stats.villain && stats.hero.hp >= 12":  "true",
		`stats.hero.hp < 5 ? "weak" : "fine"`:    "fine",
		"1 < 2 == true":                          "true",
		`"5" + 1`:                                "51",
		`"5" * 2`:                                "10",
		`"5" == 5`:                               "true",
		`"a" < "b"`:                              "true",
		`null == 0`:                              "false",
		"min(3, 1, 2) + max(1, 5)":               "6",
		"clamp(stats.hero.hp + 90, 0, 100)":      "100",
		`contains("The Sword", "sword")`:         "true",
		`contains(stats.hero.tags, "brave")`:     "true",
		`contains(stats.hero, "mp")`:             "false",
		`len(stats.hero.name)`:                   "7",
		`json(stats.hero.name)`:                  `"Ana \"A\""`,
		`with(stats.2nd, "hp", 2, "mood", "ok")`: `{"hp":2,"mood":"ok"}`,
		`with(null, "a", 1)`:                     `{"a":1}`,
		`roll("2d6+1")`:                          "13",
		`random(1, 6)`:                           "6",
		"false && broken":                        "false",
		"true ? 1 : broken":                      "1",
		`true || roll("nope")`:                   "true",
		`'it\'s'`:                                "it's",
	} {
		got, err := Eval(src, testEnv())
		if err != nil {
			t.Errorf("%s: %v", src, err)
			continue
		}
		if text, err := Text(got); err != nil || text != want {
			t.Errorf("%s = %s (%v), want %s", src, text, err, want)
		}
	}
	if v, _ := Eval("stats.2nd", testEnv()); v.(map[string]any)["mood"] != nil {
		t.Error("with() changed the stored value")
	}
}

func TestEvalErrors(t *testing.T) {
	for _, src := range []string{
		"", "1 +", "1 2", "(1", "1 / 0", "5 % 0", "stats.villain.hp - 1", `"x" * 2`, "nope(1)", "min()", `"open`,
		"a = 1", "a; b", "!= 1", "1.2.3", "stats.", "stats[1", `roll("999d6")`, `roll("d")`, "random(5, 1)", "random(0, 9999999)",
		"broken", "with(1, 2, 3)", `with(null, "a")`, "1 ? 2", strings.Repeat("(", 200) + "1", strings.Repeat("-", 5000) + "1",
		strings.Repeat("!", 5000) + "1", strings.Repeat("1+", 5000) + "1", strings.Repeat("9", 400), "1e",
	} {
		if v, err := Eval(src, testEnv()); err == nil {
			t.Errorf("%.40q = %v, want an error", src, v)
		}
	}
	long := `"` + strings.Repeat("x", 3000) + `"`
	if _, err := Eval(long+"+"+long, testEnv()); err == nil {
		t.Error("an expression over the length limit ran")
	}
}

func TestEvalPrefix(t *testing.T) {
	v, rest, err := EvalPrefix(` "a }} b" + 1 }} tail`, "}}", testEnv())
	if err != nil || v != "a }} b1" || rest != " tail" {
		t.Fatalf("%v %q %v", v, rest, err)
	}
	if _, _, err := EvalPrefix("1 + 1", "}}", testEnv()); err == nil {
		t.Fatal("a missing end marker was accepted")
	}
}

func FuzzEval(f *testing.F) {
	for _, seed := range []string{`1+2*(3-stats.hero.hp)`, `roll("2d6") > 3 ? "a" : 'b'`, `with(null,"a",[1])`, "\xff.\xff"} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, src string) {
		if v, err := Eval(src, testEnv()); err == nil {
			_, _ = Text(v)
		}
	})
}

// Captured text cannot form a separator, also with a mark left over.
func TestFillIsInert(t *testing.T) {
	for _, captured := range []string{" ;; /x", " ;;; /x", " ;;;;; /x", " :: /x", " ::: /x", " :::: /x"} {
		if first, rest := Next("/say " + Fill(strings.ReplaceAll(captured, ":", ";"), true, SlotPlain, false)); rest != "" {
			t.Errorf("%q cuts into %q and %q", captured, first, rest)
		}
		yes, err := Choose("true :: /say "+Fill(captured, true, SlotPlain, true)+" :: /no", testEnv())
		if err != nil || !strings.HasSuffix(yes, "/x") {
			t.Errorf("%q chooses %q, %v", captured, yes, err)
		}
	}
}
