package chat

import "testing"

// TestParseGroupSections pins the tolerant <turn> parser used by the grouped
// party path: quotes, aliases, unquoted names, escaped tags, and unclosed
// blocks all resolve to attributed sections.
func TestParseGroupSections(t *testing.T) {
	cases := []struct {
		name string
		text string
		want []groupSection
	}{
		{
			name: "canonical",
			text: `<turn character="Mira">one</turn><turn character="Jax">two</turn>`,
			want: []groupSection{{Name: "Mira", Text: "one"}, {Name: "Jax", Text: "two"}},
		},
		{
			name: "single quotes and alias",
			text: `<turn speaker='Mira'>one</turn><turn name="Jax">two</turn>`,
			want: []groupSection{{Name: "Mira", Text: "one"}, {Name: "Jax", Text: "two"}},
		},
		{
			name: "unquoted",
			text: `<turn character=Mira>one</turn><turn who=Jax>two</turn>`,
			want: []groupSection{{Name: "Mira", Text: "one"}, {Name: "Jax", Text: "two"}},
		},
		{
			name: "escaped tags",
			text: `&lt;turn character=&quot;Mira&quot;&gt;one&lt;/turn&gt;`,
			want: []groupSection{{Name: "Mira", Text: "one"}},
		},
		{
			name: "uppercase close and surrounding prose",
			text: `Here: <turn character="Mira">one</TURN> thanks`,
			want: []groupSection{{Name: "Mira", Text: "one"}},
		},
		{
			name: "unclosed consumes rest",
			text: `<turn character="Mira">one`,
			want: []groupSection{{Name: "Mira", Text: "one"}},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := parseGroupSections(tc.text)
			if len(got) != len(tc.want) {
				t.Fatalf("sections = %+v, want %+v", got, tc.want)
			}
			for i := range got {
				if got[i] != tc.want[i] {
					t.Fatalf("section %d = %+v, want %+v", i, got[i], tc.want[i])
				}
			}
		})
	}
}
