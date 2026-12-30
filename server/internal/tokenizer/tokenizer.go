// Package tokenizer resolves a per-connection token counter: explicit
// connection tokenizer -> model-name inference -> default cl100k_base BPE ->
// rune-count fallback. BPE tables ship in the binary (tables.go), load lazily
// and are cached per encoding.
package tokenizer

import (
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"unicode"
	"unicode/utf8"

	"github.com/pkoukk/tiktoken-go"
)

// Encoding names accepted as explicit BPE tokenizer names.
const (
	EncCl100k = "cl100k_base"
	EncO200k  = "o200k_base"
	EncP50k   = "p50k_base"
	EncR50k   = "r50k_base"
)

// DefaultEncoding is used when neither the connection tokenizer nor the model
// name selects an encoding.
const DefaultEncoding = EncCl100k

// RuneEncoding is the label reported by the rune-count fallback counter.
const RuneEncoding = "rune"

// Counter counts tokens for one connection.
type Counter interface {
	Count(text string) int
	Encoding() string
}

type bpeCounter struct {
	tke *tiktoken.Tiktoken
	enc string
}

func (c *bpeCounter) Count(text string) int {
	return len(c.tke.EncodeOrdinary(text))
}

func (c *bpeCounter) Encoding() string { return c.enc }

type runeCounter struct{}

func (c *runeCounter) Count(text string) int { return len([]rune(text)) }
func (c *runeCounter) Encoding() string      { return RuneEncoding }

// lazyCounter loads its table at the first count, not when it is resolved: a
// load unpacks and parses megabytes, and callers that only need the rest of a
// connection must not wait for that. The first outcome stays,
// so one counter never mixes BPE and rune counts.
type lazyCounter struct{ resolve func() Counter }

func (c *lazyCounter) Count(text string) int { return c.resolve().Count(text) }
func (c *lazyCounter) Encoding() string      { return c.resolve().Encoding() }

// SplitsAtLineBreak reports whether before + "\n" and after have together as
// many tokens as before + "\n" + after, whatever comes before and after them.
// Every encoding here first cuts a text into words, and a word that holds a
// line break goes on only over more white space, or over a slash (o200k).
func SplitsAtLineBreak(before, after string) bool {
	last, _ := utf8.DecodeLastRuneInString(before)
	first, _ := utf8.DecodeRuneInString(after)
	return before != "" && after != "" && !unicode.IsSpace(last) && !unicode.IsSpace(first) && first != '/'
}

// Factory shares lazy BPE encoding tables across connections in one space.
type Factory struct {
	mu    sync.Mutex
	cache map[string]Counter
	load  func(name string) (Counter, error)
	// warming is set while ReadyDefault loads the default encoding.
	warming atomic.Bool
}

// NewFactory creates a factory backed by tiktoken-go's BPE encodings.
func NewFactory() *Factory {
	return newFactoryWithLoader(func(name string) (Counter, error) {
		tke, err := tiktoken.GetEncoding(name)
		if err != nil {
			return nil, err
		}
		return &bpeCounter{tke: tke, enc: name}, nil
	})
}

func newFactoryWithLoader(load func(name string) (Counter, error)) *Factory {
	if load == nil {
		load = func(string) (Counter, error) { return nil, errors.New("tokenizer: encoding loader unavailable") }
	}
	return &Factory{
		cache: make(map[string]Counter),
		load:  load,
	}
}

// IsBPEEncoding reports whether name is an exact BPE encoding this package can
// load.
func IsBPEEncoding(name string) bool {
	switch name {
	case EncCl100k, EncO200k, EncP50k, EncR50k:
		return true
	}
	return false
}

// ForConnection resolves the counter: explicit tokenizer name (a known BPE
// name counts exactly, any other non-empty value uses rune counts) -> model
// name inference -> default cl100k_base BPE -> rune fallback on load failure.
// It never waits; the first Count or Encoding of a BPE counter may.
func (f *Factory) ForConnection(tokenizerName, model string) Counter {
	if f == nil {
		f = NewFactory()
	}
	enc := pickEncoding(tokenizerName, model)
	if !IsBPEEncoding(enc) {
		return &runeCounter{}
	}
	return &lazyCounter{resolve: sync.OnceValue(func() Counter {
		if c := f.bpeCounter(enc); c != nil {
			return c
		}
		return &runeCounter{}
	})}
}

func (f *Factory) bpeCounter(enc string) Counter {
	f.mu.Lock()
	defer f.mu.Unlock()
	if c, ok := f.cache[enc]; ok {
		return c
	}
	c, err := f.load(enc)
	if err != nil || c == nil {
		return nil
	}
	if f.cache == nil {
		f.cache = make(map[string]Counter)
	}
	f.cache[enc] = c
	return c
}

// ReadyDefault returns the default counter if its table is loaded. Otherwise it
// returns nil at once and loads the table in the background: a caller that can
// do with an estimate must not wait for the first load.
func (f *Factory) ReadyDefault() Counter {
	// A load in progress holds the lock.
	if f.mu.TryLock() {
		c := f.cache[DefaultEncoding]
		f.mu.Unlock()
		if c != nil {
			return c
		}
		if f.warming.CompareAndSwap(false, true) {
			go func() {
				defer f.warming.Store(false)
				f.bpeCounter(DefaultEncoding)
			}()
		}
	}
	return nil
}

func pickEncoding(tokenizerName, model string) string {
	if explicit := strings.TrimSpace(tokenizerName); explicit != "" {
		return explicit
	}
	if inferred := inferEncoding(model); inferred != "" {
		return inferred
	}
	return DefaultEncoding
}

func inferEncoding(model string) string {
	model = strings.TrimSpace(model)
	if model == "" {
		return ""
	}
	candidates := []string{model}
	if slash := strings.LastIndex(model, "/"); slash >= 0 && slash+1 < len(model) {
		candidates = append(candidates, model[slash+1:])
	}
	for _, candidate := range candidates {
		lower := strings.ToLower(candidate)
		if enc, ok := tiktoken.MODEL_TO_ENCODING[candidate]; ok {
			return enc
		}
		if enc, ok := tiktoken.MODEL_TO_ENCODING[lower]; ok {
			return enc
		}
	}
	longestPrefix := ""
	longestEnc := ""
	for _, candidate := range candidates {
		lower := strings.ToLower(candidate)
		for prefix, enc := range tiktoken.MODEL_PREFIX_TO_ENCODING {
			if strings.HasPrefix(candidate, prefix) || strings.HasPrefix(lower, strings.ToLower(prefix)) {
				if len(prefix) > len(longestPrefix) {
					longestPrefix = prefix
					longestEnc = enc
				}
			}
		}
	}
	return longestEnc
}
