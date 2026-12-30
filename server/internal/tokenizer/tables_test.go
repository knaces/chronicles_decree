package tokenizer

import (
	"errors"
	"math/rand"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/pkoukk/tiktoken-go"
)

type noNetwork struct{ t *testing.T }

func (n noNetwork) RoundTrip(r *http.Request) (*http.Response, error) {
	n.t.Errorf("counting reached for the network: %s", r.URL)
	return nil, errors.New("network unavailable")
}

// Every encoding a connection can select counts exactly on a machine that is
// offline and has never run the app. Not parallel: it swaps the process-wide
// transport and temp folder.
func TestCountsOfflineWithEmptyTempFolder(t *testing.T) {
	temp := t.TempDir()
	for _, name := range []string{"TMP", "TEMP", "TMPDIR"} {
		t.Setenv(name, temp)
	}
	t.Setenv("TIKTOKEN_CACHE_DIR", "")
	t.Setenv("DATA_GYM_CACHE_DIR", "")
	transport := http.DefaultTransport
	http.DefaultTransport = noNetwork{t}
	t.Cleanup(func() { http.DefaultTransport = transport })

	// Counts published in OpenAI's cookbook, "How to count tokens with tiktoken".
	texts := []string{"antidisestablishmentarianism", "2 + 2 = 4", "お誕生日おめでとう"}
	want := map[string][]int{
		EncR50k:   {5, 5, 14},
		EncP50k:   {5, 5, 14},
		EncCl100k: {6, 7, 9},
		EncO200k:  {6, 7, 8},
	}
	f := NewFactory()
	for enc, counts := range want {
		c := f.ForConnection(enc, "")
		if c.Encoding() != enc {
			t.Fatalf("encoding = %q, want %q", c.Encoding(), enc)
		}
		for i, text := range texts {
			if got := c.Count(text); got != counts[i] {
				t.Errorf("%s: %q = %d tokens, want %d", enc, text, got, counts[i])
			}
		}
	}

	// Whatever a model name leads to is shipped, or counts runes.
	for model, enc := range tiktoken.MODEL_TO_ENCODING {
		if !IsBPEEncoding(enc) {
			enc = RuneEncoding
		}
		if got := f.ForConnection("", model).Encoding(); got != enc {
			t.Errorf("model %q counts with %q, want %q", model, got, enc)
		}
	}

	left, err := os.ReadDir(temp)
	if err != nil {
		t.Fatal(err)
	}
	if len(left) != 0 {
		t.Errorf("counting wrote %d files to the temp folder", len(left))
	}
}

func TestTableThatIsNotShippedIsAnError(t *testing.T) {
	t.Parallel()
	if _, err := (shippedTables{}).LoadTiktokenBpe("https://example.test/other.tiktoken"); err == nil {
		t.Fatal("want an error for a table that is not shipped")
	}
}

// Counting a text in parts must give what counting it whole does.
func TestCountsAddUpAtALineBreak(t *testing.T) {
	parts := []string{"a", "Word", "é", "漢字", "7", "123", ".", "...", "\"", "*", "/", "'s", "'", "\n", "\n\n", "\r\n", " ", "  ", "\t",
		"\u00a0", "\u200b", "\u0301", "🙂", "-", "<think>", "<|endoftext|>", "\xff"}
	r := rand.New(rand.NewSource(1))
	text := func() string {
		var b strings.Builder
		for range 1 + r.Intn(6) {
			b.WriteString(parts[r.Intn(len(parts))])
		}
		return b.String()
	}
	f := NewFactory()
	for _, name := range []string{EncCl100k, EncO200k, EncP50k, EncR50k, RuneEncoding} {
		c, split := f.ForConnection(name, ""), 0
		if c.Encoding() != name {
			t.Fatalf("%s counts as %s", name, c.Encoding())
		}
		for range 5000 {
			before, after := text(), text()
			if !SplitsAtLineBreak(before, after) {
				continue
			}
			split++
			if whole, sum := c.Count(before+"\n"+after), c.Count(before+"\n")+c.Count(after); whole != sum {
				t.Fatalf("%s: %q + %q: %d tokens as one, %d in parts", name, before, after, whole, sum)
			}
		}
		if split < 1000 {
			t.Fatalf("only %d pairs could be split", split)
		}
	}
}
