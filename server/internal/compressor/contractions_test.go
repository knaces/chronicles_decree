package compressor

import "testing"

func TestExpandNegations(t *testing.T) {
	in := "I don't know. Can't you? She won’t, it isn't, we shan't. Ain't that so? Don Quixote's ant."
	want := "I do not know. Can not you? She will not, it is not, we shall not. Is not that so? Don Quixote's ant."
	if got := expandNegations(in); got != want {
		t.Fatalf("expandNegations = %q, want %q", got, want)
	}
}
