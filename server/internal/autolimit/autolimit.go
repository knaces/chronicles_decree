// Package autolimit decides whether a chat has room for one more thing that
// nobody asked for by hand, such as a picture. Who asks says what was made
// before and what happens without room; what a user asks for never comes here.
package autolimit

// Limit bounds what is made: at most Max in Every turns, none in the Rest turns
// that follow one, and PerName of one name, such as a place (0 = no such bound).
type Limit struct {
	Max     int
	Every   int
	Rest    int
	PerName int
}

// Allows reports whether one more fits now, given the turns the earlier ones
// were made in.
func (l Limit) Allows(made []int, now int) bool {
	inWindow := 0
	for _, turn := range made {
		if since := now - turn; since > 0 && since <= l.Rest {
			return false
		} else if since < max(l.Every, 1) {
			inWindow++
		}
	}
	return l.Max <= 0 || inWindow < l.Max
}

// AllowsName reports whether one more of a name that has some already fits.
func (l Limit) AllowsName(have int) bool { return l.PerName <= 0 || have < l.PerName }
