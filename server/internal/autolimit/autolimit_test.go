package autolimit

import "testing"

func TestAllows(t *testing.T) {
	for _, tc := range []struct {
		name  string
		limit Limit
		made  []int
		now   int
		want  bool
	}{
		{"no limit", Limit{Every: 5}, []int{4, 5, 5}, 5, true},
		{"room in the window", Limit{Max: 2, Every: 5}, []int{1, 4}, 6, true},
		{"window full", Limit{Max: 2, Every: 5}, []int{2, 4}, 6, false},
		{"oldest leaves the window", Limit{Max: 2, Every: 5}, []int{2, 4}, 7, true},
		{"rest after a picture", Limit{Rest: 3}, []int{4}, 7, false},
		{"rest is over", Limit{Rest: 3}, []int{4}, 8, true},
		{"a second one on the same turn is no rest", Limit{Rest: 3}, []int{4}, 4, true},
		{"one per turn", Limit{Max: 1, Every: 1}, []int{4}, 4, false},
		{"one per turn, next turn", Limit{Max: 1, Every: 1}, []int{4}, 5, true},
	} {
		if got := tc.limit.Allows(tc.made, tc.now); got != tc.want {
			t.Errorf("%s: Allows = %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestAllowsName(t *testing.T) {
	for _, tc := range []struct {
		perName, have int
		want          bool
	}{{0, 9, true}, {1, 0, true}, {1, 1, false}, {3, 2, true}, {3, 3, false}} {
		if got := (Limit{PerName: tc.perName}).AllowsName(tc.have); got != tc.want {
			t.Errorf("%d of %d: AllowsName = %v, want %v", tc.have, tc.perName, got, tc.want)
		}
	}
}
