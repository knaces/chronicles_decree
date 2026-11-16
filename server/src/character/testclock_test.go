package character_test

import "time"

// testNow pins the name-prefix date code for deterministic assertions.
var testNow = time.Date(2026, 11, 15, 12, 0, 0, 0, time.UTC)

const testCode = "7L7"

func fixedClock() func() time.Time {
	return func() time.Time { return testNow }
}
