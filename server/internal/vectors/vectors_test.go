package vectors

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// fake embeds a text as the counts of two words.
type fake struct {
	texts atomic.Int32
	err   error
}

func (f *fake) Key() string        { return "fake" }
func (f *fake) Threshold() float64 { return 0.5 }
func (f *fake) Embed(_ context.Context, texts []string, _ bool) ([][]float32, error) {
	if f.err != nil {
		return nil, f.err
	}
	f.texts.Add(int32(len(texts)))
	out := make([][]float32, len(texts))
	for i, text := range texts {
		out[i] = []float32{float32(strings.Count(text, "salt")), float32(strings.Count(text, "sea")), 0.01}
	}
	return out, nil
}

func TestPassagesAreEmbeddedOnceAndKept(t *testing.T) {
	dir, e := t.TempDir(), &fake{}
	s := NewService(dir, nil)
	p := s.Prepare(context.Background(), e, []string{"salt"}, []string{"salt salt", "sea"})
	if sim, ok := p.Similarity("salt", "salt salt"); !ok || sim < 0.99 {
		t.Fatalf("similarity = %v %v", sim, ok)
	}
	if sim, _ := p.Similarity("salt", "sea"); sim > 0.1 {
		t.Fatalf("unrelated = %v", sim)
	}
	s.Prepare(context.Background(), e, []string{"salt"}, []string{"salt salt", "sea"})
	s.Close()
	if e.texts.Load() != 3 {
		t.Fatalf("embedded %d texts, want 3", e.texts.Load())
	}
	again := NewService(dir, nil)
	defer again.Close()
	again.Prepare(context.Background(), e, []string{"sea"}, []string{"salt salt", "sea"})
	if e.texts.Load() != 4 {
		t.Fatalf("after a restart embedded %d texts, want only the new query", e.texts.Load())
	}
}

func TestManyNewPassagesAreEmbeddedInTheBackground(t *testing.T) {
	e := &fake{}
	s := NewService(t.TempDir(), nil)
	defer s.Close()
	var passages []string
	for i := range 40 {
		passages = append(passages, fmt.Sprint("salt ", i))
	}
	if p := s.Prepare(context.Background(), e, []string{"salt"}, passages); p == nil {
		t.Fatal("the query alone must still be prepared")
	}
	s.work.Wait()
	p := s.Prepare(context.Background(), e, []string{"salt"}, passages)
	if _, ok := p.Similarity("salt", passages[39]); !ok {
		t.Fatal("the background did not finish them")
	}
}

func TestAFailedModelIsLeftAloneForAWhile(t *testing.T) {
	now := time.Now()
	e := &fake{err: errors.New("no model")}
	s := NewService(t.TempDir(), func() time.Time { return now })
	defer s.Close()
	if s.Prepare(context.Background(), e, []string{"salt"}, []string{"sea"}) != nil || s.Failure("fake") != "no model" {
		t.Fatal("want nothing and the reason")
	}
	e.err = nil
	if s.Prepare(context.Background(), e, []string{"salt"}, []string{"sea"}) != nil {
		t.Fatal("asked again at once")
	}
	now = now.Add(retryAfter)
	if s.Prepare(context.Background(), e, []string{"salt"}, []string{"sea"}) == nil || s.Failure("fake") != "" {
		t.Fatal("not asked again later")
	}
}
