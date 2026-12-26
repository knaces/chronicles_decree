package lore

import "testing"

func TestConvertScoreMatch(t *testing.T) {
	for _, tc := range []struct {
		before, after string
		changed       int
	}{
		{`{"name": "plain"}`, `{"name": "plain"}`, 0},
		{`{"text": "says \"score_match\""}`, `{"text": "says \"score_match\""}`, 0},
		{`{"match": {"score_match":`, `{"match": {"score_match":`, 0},
		{
			`{"lorebook":[{"spec":{"priority":12345678901234567,"match":{"keyword":{"list":["a b"]},"score_match":{"enabled":false}}}},{"spec":{"match":{"score_match":{"enabled":true,"BM25":{"k":2}}}}}]}`,
			`{"lorebook":[{"spec":{"match":{"keyword":{"list":["a b"],"word_order":"phrase"}},"priority":12345678901234567}},{"spec":{"match":{}}}]}`,
			2,
		},
	} {
		got, changed := ConvertScoreMatch([]byte(tc.before))
		if string(got) != tc.after || changed != tc.changed {
			t.Errorf("%s\n got %s, %d\nwant %s, %d", tc.before, got, changed, tc.after, tc.changed)
		}
	}
}
