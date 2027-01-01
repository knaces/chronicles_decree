package httpapi

import (
	"errors"
	"testing"

	"chronicles-decree/server/internal/generation"
)

// A reply that is saved and ends while the chat is read is read, or still shown
// as running.
func TestReadAroundJobsSeesAReplyThatEndsMeanwhile(t *testing.T) {
	jobs := []generation.JobView{{ID: "reply"}}
	saved, seen, reads := false, false, 0
	got, err := readAroundJobs(func() []generation.JobView { return jobs }, func() error {
		reads++
		seen = saved
		if reads == 1 {
			saved, jobs = true, []generation.JobView{{ID: "picture"}}
		}
		return nil
	})
	if err != nil || !seen || reads != 2 || len(got) != 1 || got[0].ID != "picture" {
		t.Fatalf("seen=%v reads=%d jobs=%+v err=%v", seen, reads, got, err)
	}

	want := errors.New("unreadable")
	if _, err := readAroundJobs(func() []generation.JobView { return nil }, func() error { return want }); !errors.Is(err, want) {
		t.Fatalf("err = %v", err)
	}
}
