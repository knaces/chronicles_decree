package extensions

import (
	"encoding/json"
	"strings"
	"testing"
)

func layoutOf(t *testing.T, source string, value string) Layout {
	t.Helper()
	displays, _ := json.Marshal([]map[string]string{{"name": "people", "data": "stats", "layout": source}})
	defs := []Definition{{ExtUID: "demo", Displays: displays, Namespaces: []Namespace{{Name: "stats"}, {Name: "world"}}}}
	out, err := Layouts(defs, []Record{
		{ExtUID: "demo", Namespace: "stats", Entry: "Mira", ValueJSON: value},
		{ExtUID: "demo", Namespace: "world", Entry: "now", ValueJSON: `{"place":"pier"}`},
	}, nil)
	if err != nil || len(out) != 1 {
		t.Fatalf("%v, %v", out, err)
	}
	return out[0]
}

func TestLayoutIsFilledIn(t *testing.T) {
	value := `{"hp":4,"max_hp":20,"note":"<b>x</b> {{= 1 }}","items":["rope","sword x2"],"a":{"b":true}}`
	for source, want := range map[string]string{
		`<b>{{= entry }}</b> at {{= world.now.place }}`: `[{"tag":"b","children":[{"text":"Mira"}]},{"text":" at "},{"text":"pier"}]`,
		`{{= value.hp }}/{{= value.max_hp + 1 }}`:       `[{"text":"4","field":["hp"]},{"text":"/"},{"text":"21"}]`,
		`<p>{{= value.note }}</p>`:                      `[{"tag":"p","children":[{"text":"<b>x</b> {{= 1 }}","field":["note"]}]}]`,
		`{{= value.items }}{{= value.a.b }}`:            `[{"text":"rope, sword x2","field":["items"]},{"text":"Yes","field":["a","b"]}]`,
		`{{= value.none }}<p hidden="{{= value.hp > 3 }}">x</p><i hidden="{{= value.hp > 5 }}">y</i>`:                          `[{"tag":"i","children":[{"text":"y"}]}]`,
		`<progress class="{{= value.hp < 5 ? "bad" : 'good' }}" value="{{= value.hp }}" max="{{= value.max_hp }}"></progress>`: `[{"tag":"progress","class":["bad"],"value":4,"max":20}]`,
		"<!-- <script> -->a &lt;\n  b<br/>{{user}} 1 < 2":                                                                      `[{"text":"a < b"},{"tag":"br"},{"text":"{{user}} 1 < 2"}]`,
		`<meter value="{{= value.none }}">`:                                                                                    `[{"tag":"meter","value":0,"max":1}]`,
	} {
		got := layoutOf(t, source, value)
		if got.Error != "" {
			t.Errorf("%s: %s", source, got.Error)
			continue
		}
		var b strings.Builder
		enc := json.NewEncoder(&b)
		enc.SetEscapeHTML(false)
		_ = enc.Encode(got.Entries[0].Nodes)
		if strings.TrimSpace(b.String()) != want {
			t.Errorf("%s\n got %s\nwant %s", source, b.String(), want)
		}
	}
}

func TestLayoutMistakesAreNamed(t *testing.T) {
	for source, want := range map[string]string{
		"<b>a</b>\n<script>alert(1)</script>": "line 2: <script> cannot be used in a layout",
		"<div>\n<p>a</div>":                   "line 2: </div> comes before the <p> of line 2",
		"<div>\n<b>a</b>":                     "line 1: <div> is not closed",
		"a</b>":                               "line 1: </b> closes a tag that is not open",
		`<b onclick="x">a</b>`:                `"onclick" cannot be used on <b>`,
		`<b style="color:red">a</b>`:          `"style" cannot be used`,
		`<b class="fixed">a</b>`:              `class "fixed" is not known`,
		`<b class="{{= "z" }}">a</b>`:         `class "z" is not known`,
		`<b class=row>a</b>`:                  "needs quotes",
		`<b class="row>a</b>`:                 "is not closed",
		"\n\na\n{{= value.hp + }}":            "line 2: ",
		"{{= value.hp":                        "line 1: ",
		`{{= value.hp - "x" }}`:               "line 1: ",
		`{{= roll("1d6") }}`:                  "line 1: ",
		`<progress value="abc">`:              "is not a number",
		strings.Repeat("<div>", 30):           "inside each other",
	} {
		got := layoutOf(t, source, `{"hp":4}`)
		if !strings.Contains(got.Error, want) || got.Entries != nil {
			t.Errorf("%s: %q, want %q", source, got.Error, want)
		}
	}
	if got := layoutOf(t, strings.Repeat("{{= value.t }}", 200), `{"t":"`+strings.Repeat("a", 60000)+`"}`); !strings.Contains(got.Error, "too long") {
		t.Errorf("long output: %.80q", got.Error)
	}
}
