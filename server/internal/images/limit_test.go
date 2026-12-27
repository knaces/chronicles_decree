package images

import "testing"

func TestAutoLimitAllows(t *testing.T) {
	for _, tc := range []struct {
		name  string
		limit AutoLimit
		made  []int
		now   int
		want  bool
	}{
		{"no limit", AutoLimit{Every: 5}, []int{4, 5, 5}, 5, true},
		{"room in the window", AutoLimit{Max: 2, Every: 5}, []int{1, 4}, 6, true},
		{"window full", AutoLimit{Max: 2, Every: 5}, []int{2, 4}, 6, false},
		{"oldest leaves the window", AutoLimit{Max: 2, Every: 5}, []int{2, 4}, 7, true},
		{"rest after a picture", AutoLimit{Rest: 3}, []int{4}, 7, false},
		{"rest is over", AutoLimit{Rest: 3}, []int{4}, 8, true},
		{"a second one on the same turn is no rest", AutoLimit{Rest: 3}, []int{4}, 4, true},
		{"one per turn", AutoLimit{Max: 1, Every: 1}, []int{4}, 4, false},
		{"one per turn, next turn", AutoLimit{Max: 1, Every: 1}, []int{4}, 5, true},
	} {
		if got := tc.limit.allows(tc.made, tc.now); got != tc.want {
			t.Errorf("%s: allows = %v, want %v", tc.name, got, tc.want)
		}
	}
}
