package tokenizer

import (
	"errors"
	"sync"
	"sync/atomic"
	"testing"
)

type fakeCounter struct {
	enc string
}

func (c *fakeCounter) Count(text string) int { return len(text) }

func (c *fakeCounter) Encoding() string { return c.enc }

func TestExplicitModelAndDefaultResolution(t *testing.T) {
	t.Parallel()
	var loads int
	loaded := map[string]Counter{}
	f := newFactoryWithLoader(func(name string) (Counter, error) {
		loads++
		c := &fakeCounter{enc: name}
		loaded[name] = c
		return c, nil
	})

	// Explicit BPE name beats model inference.
	c := f.ForConnection(EncCl100k, "gpt-4o")
	if c.Encoding() != EncCl100k {
		t.Fatalf("explicit encoding = %q, want %q", c.Encoding(), EncCl100k)
	}
	if _, ok := c.(*fakeCounter); !ok {
		t.Fatalf("explicit BPE counter type = %T", c)
	}

	cases := []struct {
		model string
		want  string
	}{
		{"gpt-4o", EncO200k},
		{"gpt-4o-mini", EncO200k},
		{"openai/gpt-4o", EncO200k},
		{"gpt-4", EncCl100k},
		{"gpt-3.5-turbo", EncCl100k},
		{"some-unknown-model", DefaultEncoding},
		{"", DefaultEncoding},
	}
	for _, tc := range cases {
		got := f.ForConnection("", tc.model)
		if got.Encoding() != tc.want {
			t.Errorf("model %q encoding = %q, want %q", tc.model, got.Encoding(), tc.want)
		}
	}

	// Unknown/empty explicit choice uses rune counts without loading BPE.
	runeC := f.ForConnection("llama3-sentencepiece", "gpt-4o")
	if runeC.Encoding() != RuneEncoding {
		t.Fatalf("unknown tokenizer encoding = %q, want %q", runeC.Encoding(), RuneEncoding)
	}
	if got := runeC.Count("héllo"); got != 5 {
		t.Fatalf("rune fallback count = %d, want 5", got)
	}
}

func TestBPECacheAndLoadFailureFallback(t *testing.T) {
	t.Parallel()
	var loads int
	f := newFactoryWithLoader(func(name string) (Counter, error) {
		loads++
		return &fakeCounter{enc: name}, nil
	})
	c1 := f.ForConnection(EncO200k, "")
	c2 := f.ForConnection(EncO200k, "gpt-4o")
	if c1 != c2 {
		t.Fatalf("BPE counter not cached: %p vs %p", c1, c2)
	}
	if loads != 1 {
		t.Fatalf("loader calls = %d, want 1", loads)
	}
	if _, ok := f.ForConnection(EncCl100k, "").(*fakeCounter); !ok {
		t.Fatal("cl100k counter not BPE")
	}
	if loads != 2 {
		t.Fatalf("loader calls after two encodings = %d, want 2", loads)
	}

	fail := newFactoryWithLoader(func(string) (Counter, error) {
		return nil, errors.New("download failed")
	})
	fallback := fail.ForConnection(EncCl100k, "gpt-4o")
	if fallback.Encoding() != RuneEncoding {
		t.Fatalf("load failure encoding = %q, want %q", fallback.Encoding(), RuneEncoding)
	}
	if got := fallback.Count("héllo"); got != 5 {
		t.Fatalf("load failure count = %d, want 5", got)
	}
	defaultFail := fail.ForConnection("", "")
	if defaultFail.Encoding() != RuneEncoding {
		t.Fatalf("default load failure encoding = %q, want %q", defaultFail.Encoding(), RuneEncoding)
	}
	if NewFactory() == nil {
		t.Fatal("NewFactory returned nil")
	}
}

func TestFactoryConcurrentRepeatedLoad(t *testing.T) {
	t.Parallel()
	var loads atomic.Int32
	release := make(chan struct{})
	started := make(chan struct{})
	var once sync.Once
	f := newFactoryWithLoader(func(name string) (Counter, error) {
		loads.Add(1)
		once.Do(func() { close(started) })
		<-release
		return &fakeCounter{enc: name}, nil
	})
	const callers = 16
	var wg sync.WaitGroup
	counters := make([]Counter, callers)
	for i := 0; i < callers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			counters[idx] = f.ForConnection(EncCl100k, "gpt-4o")
		}(i)
	}
	<-started
	close(release)
	wg.Wait()
	if got := loads.Load(); got != 1 {
		t.Fatalf("loader calls = %d, want 1", got)
	}
	first := counters[0]
	if first == nil || first.Encoding() != EncCl100k {
		t.Fatalf("first counter = %v", first)
	}
	for i := 1; i < callers; i++ {
		if counters[i] != first {
			t.Fatalf("counter[%d] = %p, want shared %p", i, counters[i], first)
		}
	}
	// Repeated sequential resolution reuses the cache.
	for i := 0; i < 5; i++ {
		if got := f.ForConnection(EncCl100k, "anything"); got != first {
			t.Fatalf("repeat %d returned %p, want %p", i, got, first)
		}
	}
	if got := loads.Load(); got != 1 {
		t.Fatalf("loader calls after repeats = %d, want 1", got)
	}
}

func TestReadyDefaultNeverWaitsForTheTable(t *testing.T) {
	t.Parallel()
	release := make(chan struct{})
	started := make(chan struct{}, 2)
	f := newFactoryWithLoader(func(name string) (Counter, error) {
		started <- struct{}{}
		<-release
		return &fakeCounter{enc: name}, nil
	})
	if c := f.ReadyDefault(); c != nil {
		t.Fatalf("counter before loading = %v, want nil", c)
	}
	<-started
	if c := f.ReadyDefault(); c != nil {
		t.Fatalf("counter while loading = %v, want nil", c)
	}
	close(release)
	// ForConnection waits for the load that is under way.
	if c := f.ForConnection("", ""); c.Encoding() != DefaultEncoding {
		t.Fatalf("encoding = %q, want %q", c.Encoding(), DefaultEncoding)
	}
	if c := f.ReadyDefault(); c == nil || c.Encoding() != DefaultEncoding {
		t.Fatalf("counter after loading = %v, want the default one", c)
	}
	if len(started) != 0 {
		t.Fatal("the table was loaded twice")
	}
}
