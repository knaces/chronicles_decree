package provider

import "testing"

func TestReplyFit(t *testing.T) {
	for _, tc := range []struct{ size, window, prompt, want int }{
		{4000, 200000, 100000, 4000},    // fits: sent as set
		{100000, 200000, 100000, 95000}, // too large: what is left
		{200000, 200000, 195904, 4096},  // nothing counted left: the buffer
		{8000, 8192, 7000, 1024},        // small window
	} {
		if got := replyFit(tc.size, tc.window, tc.prompt); got != tc.want {
			t.Errorf("replyFit(%d, %d, %d) = %d, want %d", tc.size, tc.window, tc.prompt, got, tc.want)
		}
	}
}
