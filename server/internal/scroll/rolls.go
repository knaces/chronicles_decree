package scroll

import mathrand "math/rand/v2"

// rollTape draws each chance of a pull once. A pull that starts as an append and
// ends as a build evaluates the same entries again in the same order, and gets
// the same draws.
type rollTape struct {
	rand  func() float64
	drawn []float64
}

func (t *rollTape) replay() func() float64 {
	next := 0
	return func() float64 {
		if next == len(t.drawn) {
			draw := t.rand
			if draw == nil {
				draw = mathrand.Float64
			}
			t.drawn = append(t.drawn, draw())
		}
		next++
		return t.drawn[next-1]
	}
}
