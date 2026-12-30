// Package music decides what a chat plays: which tracks it may use, and which of
// them fit what the user or the story last asked for. The tracks themselves
// belong to internal/media, the playing to the client.
package music

import (
	"slices"
	"strings"

	"chronicles-decree/server/internal/media"
)

// Modes are who chooses the music of a chat.
const (
	ModeOff    = "off"    // no music
	ModeMe     = "me"     // the user
	ModeChoose = "choose" // the story, among the tracks that exist
	ModeCreate = "create" // the story, and a mood without a track gets one
)

// ValidMode reports whether a chat can hold the mode.
func ValidMode(mode string) bool {
	return mode == ModeOff || mode == ModeMe || storyChooses(mode)
}

func storyChooses(mode string) bool { return mode == ModeChoose || mode == ModeCreate }

// None is what is asked for to have silence.
const None = "none"

// Track is one the chat may play.
type Track struct {
	EntityKind string   `json:"entity_kind"`
	EntityID   string   `json:"entity_id"`
	ID         string   `json:"id"`
	ShortID    string   `json:"short_id"`
	Revision   int64    `json:"revision"`
	Name       string   `json:"name"`
	Moods      []string `json:"moods"`
	// Categories are the user's own; a track of a card has none.
	Categories []string     `json:"categories"`
	Sound      *media.Sound `json:"sound,omitempty"`
	// MadeIn is the chat the track was made in.
	MadeIn string `json:"made_in,omitempty"`
	madeAt int64
	tags   []string
}

// TrackOf reads the moods and categories of a track from its tags.
func TrackOf(asset media.Asset) Track {
	track := Track{
		madeAt:     asset.CreatedAt,
		EntityKind: asset.EntityKind, EntityID: asset.EntityID, ID: asset.ID, ShortID: asset.ShortID, Revision: asset.Revision,
		Name: asset.Note, Sound: asset.Sound, Moods: []string{}, Categories: []string{},
	}
	if asset.Made != nil {
		track.MadeIn = asset.Made.ChatID
	}
	if track.Name == "" {
		track.Name = asset.ShortID // as the track lists show it
	}
	for _, tag := range asset.Tags {
		if mood, ok := cut(tag, media.MoodPrefix); ok {
			track.Moods = append(track.Moods, mood)
			track.tags = append(track.tags, norm(mood))
		} else if category, ok := cut(tag, media.CategoryPrefix); ok {
			track.Categories = append(track.Categories, category)
		} else {
			track.tags = append(track.tags, norm(tag))
		}
	}
	return track
}

func cut(tag, prefix string) (string, bool) {
	if len(tag) < len(prefix) || !strings.EqualFold(tag[:len(prefix)], prefix) {
		return "", false
	}
	value := strings.TrimSpace(tag[len(prefix):])
	return value, value != ""
}

// norm is the form in which moods and tags are compared.
func norm(text string) string {
	return strings.Join(strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return r == ' ' || r == '_' || r == '-' }), " ")
}

// Find returns the tracks that fit what was asked for, from the first group that
// has one. A track fits by its id, or when it has all the words between commas as
// moods or tags; when none does, the first word alone decides.
func Find(groups [][]Track, play string) []Track {
	var words []string
	for word := range strings.SplitSeq(play, ",") {
		if word = norm(word); word != "" {
			words = append(words, word)
		}
	}
	if len(words) == 0 {
		return nil
	}
	fits := []func(Track) bool{
		func(t Track) bool { return norm(t.ShortID) == words[0] || t.ID == strings.TrimSpace(play) },
		func(t Track) bool {
			return !slices.ContainsFunc(words, func(word string) bool { return !slices.Contains(t.tags, word) })
		},
		func(t Track) bool { return slices.Contains(t.tags, words[0]) },
	}
	for _, fit := range fits {
		for _, group := range groups {
			var out []Track
			for _, track := range group {
				if fit(track) {
					out = append(out, track)
				}
			}
			if len(out) > 0 {
				return out
			}
		}
	}
	return nil
}

// inCategories keeps the tracks that are in one of the categories; none named
// keeps them all.
func inCategories(tracks []Track, categories []string) []Track {
	if len(categories) == 0 {
		return tracks
	}
	return slices.DeleteFunc(tracks, func(track Track) bool {
		return !slices.ContainsFunc(track.Categories, func(own string) bool {
			return slices.ContainsFunc(categories, func(asked string) bool { return norm(asked) == norm(own) })
		})
	})
}
