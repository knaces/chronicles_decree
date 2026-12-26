package lore

import (
	"bytes"
	"encoding/json"
	"io"
)

// ConvertScoreMatch rewrites the score_match block of every entry in a card or
// lorebook file as word_order, as the database migration did for saved entries:
// a block that was off becomes "phrase", the rest had no effect beyond the
// default. It returns the file and how many entries it changed.
func ConvertScoreMatch(raw []byte) ([]byte, int) {
	if !bytes.Contains(raw, []byte(`"score_match"`)) {
		return raw, 0
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var doc, trailing any
	if dec.Decode(&doc) != nil || dec.Decode(&trailing) != io.EOF {
		return raw, 0 // the import reports what is wrong with it
	}
	changed := convertScoreMatch(doc)
	if changed == 0 {
		return raw, 0
	}
	out, err := json.Marshal(doc)
	if err != nil {
		return raw, 0
	}
	return out, changed
}

func convertScoreMatch(node any) int {
	changed := 0
	switch node := node.(type) {
	case []any:
		for _, item := range node {
			changed += convertScoreMatch(item)
		}
	case map[string]any:
		for _, item := range node {
			changed += convertScoreMatch(item)
		}
		match, _ := node["match"].(map[string]any)
		score, ok := match["score_match"]
		if !ok {
			break
		}
		delete(match, "score_match")
		changed++
		if block, _ := score.(map[string]any); block["enabled"] == false {
			keyword, ok := match["keyword"].(map[string]any)
			if !ok {
				keyword = map[string]any{}
				match["keyword"] = keyword
			}
			keyword["word_order"] = WordsPhrase
		}
	}
	return changed
}
