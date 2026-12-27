// Package vectors turns text into embedding vectors for matching lore by
// meaning. A passage is embedded once per model and kept on disk; a prompt
// only embeds what is new. When the model cannot answer, matching goes on
// without it.
package vectors

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// Embedder is one model that turns text into vectors.
type Embedder interface {
	// Key names the source and model; vectors of different keys never mix.
	Key() string
	// Threshold is the lowest similarity that counts as being about the same.
	Threshold() float64
	// Embed returns one vector per text. query marks what is searched for.
	Embed(ctx context.Context, texts []string, query bool) ([][]float32, error)
}

const (
	batchSize = 16
	// A prompt embeds at most this many new passages itself, so an edited entry
	// counts at once; more are left to the background.
	inlinePassages = batchSize
	// A prompt waits this long for the model, and after a failure does without
	// it for a while.
	promptTimeout = 4 * time.Second
	retryAfter    = 30 * time.Second
	queryCacheMax = 512
)

type hash = [sha256.Size]byte

// table holds the passage vectors of one key.
type table struct {
	path    string
	vectors map[hash][]float32
}

// Service keeps the vectors and fills in the missing ones.
type Service struct {
	dir   string
	clock func() time.Time

	mu      sync.Mutex
	tables  map[string]*table
	queries map[string][]float32
	down    map[string]failure
	pending map[string]map[hash]bool
	closed  bool

	ctx    context.Context
	cancel context.CancelFunc
	work   sync.WaitGroup
}

type failure struct {
	at     time.Time
	reason string
}

// NewService keeps its files in dir.
func NewService(dir string, clock func() time.Time) *Service {
	if clock == nil {
		clock = time.Now
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &Service{
		dir: dir, clock: clock, ctx: ctx, cancel: cancel,
		tables: map[string]*table{}, queries: map[string][]float32{},
		down: map[string]failure{}, pending: map[string]map[hash]bool{},
	}
}

// Close stops the background work.
func (s *Service) Close() {
	s.mu.Lock()
	s.closed = true
	s.mu.Unlock()
	s.cancel()
	s.work.Wait()
}

// Failure is why the model of key did not answer last time; empty when it did.
func (s *Service) Failure(key string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.down[key].reason
}

// Prepared holds the vectors of one prompt.
type Prepared struct {
	threshold float64
	queries   map[string][]float32
	passages  map[string][]float32
}

// Threshold is the lowest similarity that counts.
func (p *Prepared) Threshold() float64 { return p.threshold }

// Similarity is the cosine of a query and a passage; false when either has no
// vector yet.
func (p *Prepared) Similarity(query, passage string) (float64, bool) {
	a, b := p.queries[query], p.passages[passage]
	if len(a) == 0 || len(a) != len(b) {
		return 0, false
	}
	sum := 0.0
	for i := range a {
		sum += float64(a[i]) * float64(b[i])
	}
	return sum, true
}

// Prepare embeds what one prompt compares. It returns nil when the model
// cannot be used now; passages still without a vector are embedded in the
// background and count from a later prompt on.
func (s *Service) Prepare(ctx context.Context, e Embedder, queries, passages []string) *Prepared {
	if len(queries) == 0 || len(passages) == 0 {
		return nil
	}
	key := e.Key()
	s.mu.Lock()
	if f, ok := s.down[key]; s.closed || ok && s.clock().Sub(f.at) < retryAfter {
		s.mu.Unlock()
		return nil
	}
	table := s.tableLocked(key)
	out := &Prepared{threshold: e.Threshold(), queries: map[string][]float32{}, passages: map[string][]float32{}}
	var missing, newQueries []string
	for _, text := range passages {
		if v, ok := table.vectors[sha256.Sum256([]byte(text))]; ok {
			out.passages[text] = v
		} else {
			missing = append(missing, text)
		}
	}
	for _, text := range queries {
		if v, ok := s.queries[key+"\x00"+text]; ok {
			out.queries[text] = v
		} else {
			newQueries = append(newQueries, text)
		}
	}
	s.mu.Unlock()

	ctx, cancel := context.WithTimeout(ctx, promptTimeout)
	defer cancel()
	for start := 0; start < len(newQueries); start += batchSize {
		batch := newQueries[start:min(start+batchSize, len(newQueries))]
		vectors, err := s.embed(ctx, e, batch, true)
		if err != nil {
			return nil
		}
		s.mu.Lock()
		if len(s.queries) > queryCacheMax {
			clear(s.queries)
		}
		for i, text := range batch {
			s.queries[key+"\x00"+text] = vectors[i]
			out.queries[text] = vectors[i]
		}
		s.mu.Unlock()
	}
	if len(missing) > inlinePassages {
		s.later(e, missing)
		return out
	}
	if len(missing) > 0 {
		vectors, err := s.embed(ctx, e, missing, false)
		if err != nil {
			return nil
		}
		s.keep(key, missing, vectors)
		for i, text := range missing {
			out.passages[text] = vectors[i]
		}
	}
	return out
}

func (s *Service) embed(ctx context.Context, e Embedder, texts []string, query bool) ([][]float32, error) {
	vectors, err := e.Embed(ctx, texts, query)
	if err == nil && len(vectors) != len(texts) {
		err = fmt.Errorf("the model answered %d vectors for %d texts", len(vectors), len(texts))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err != nil {
		s.down[e.Key()] = failure{at: s.clock(), reason: err.Error()}
		return nil, err
	}
	delete(s.down, e.Key())
	for _, v := range vectors {
		normalize(v)
	}
	return vectors, nil
}

func normalize(v []float32) {
	sum := 0.0
	for _, x := range v {
		sum += float64(x) * float64(x)
	}
	if sum == 0 {
		return
	}
	scale := float32(1 / math.Sqrt(sum))
	for i := range v {
		v[i] *= scale
	}
}

// later embeds passages in the background, each only once at a time.
func (s *Service) later(e Embedder, texts []string) {
	key := e.Key()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return
	}
	if s.pending[key] == nil {
		s.pending[key] = map[hash]bool{}
	}
	var todo []string
	for _, text := range texts {
		if h := sha256.Sum256([]byte(text)); !s.pending[key][h] {
			s.pending[key][h] = true
			todo = append(todo, text)
		}
	}
	if len(todo) == 0 {
		return
	}
	s.work.Add(1)
	go func() {
		defer s.work.Done()
		defer func() {
			s.mu.Lock()
			for _, text := range todo {
				delete(s.pending[key], sha256.Sum256([]byte(text)))
			}
			s.mu.Unlock()
		}()
		for start := 0; start < len(todo); start += batchSize {
			batch := todo[start:min(start+batchSize, len(todo))]
			vectors, err := s.embed(s.ctx, e, batch, false)
			if err != nil {
				return
			}
			s.keep(key, batch, vectors)
		}
	}()
}

// The file of a key is a row per passage: its hash, the length of its vector
// and the vector. A row cut off by a crash is dropped when it is read.

func (s *Service) tableLocked(key string) *table {
	if t, ok := s.tables[key]; ok {
		return t
	}
	name := sha256.Sum256([]byte(key))
	t := &table{path: filepath.Join(s.dir, hex.EncodeToString(name[:8])+".vec"), vectors: map[hash][]float32{}}
	s.tables[key] = t
	file, err := os.OpenFile(t.path, os.O_RDWR, 0o600)
	if err != nil {
		return t
	}
	defer file.Close()
	var good int64
	for {
		var head [sha256.Size + 4]byte
		if _, err := io.ReadFull(file, head[:]); err != nil {
			break
		}
		n := binary.LittleEndian.Uint32(head[sha256.Size:])
		if n == 0 || n > 1<<16 {
			break
		}
		body := make([]byte, 4*n)
		if _, err := io.ReadFull(file, body); err != nil {
			break
		}
		vector := make([]float32, n)
		for i := range vector {
			vector[i] = math.Float32frombits(binary.LittleEndian.Uint32(body[4*i:]))
		}
		t.vectors[hash(head[:sha256.Size])] = vector
		good += int64(len(head) + len(body))
	}
	_ = file.Truncate(good)
	return t
}

// keep stores vectors. A file that cannot be written only means they are made
// again after a restart.
func (s *Service) keep(key string, texts []string, vectors [][]float32) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t := s.tableLocked(key)
	var rows []byte
	for i, text := range texts {
		h := sha256.Sum256([]byte(text))
		if _, ok := t.vectors[h]; ok {
			continue
		}
		t.vectors[h] = vectors[i]
		rows = append(rows, h[:]...)
		rows = binary.LittleEndian.AppendUint32(rows, uint32(len(vectors[i])))
		for _, x := range vectors[i] {
			rows = binary.LittleEndian.AppendUint32(rows, math.Float32bits(x))
		}
	}
	if len(rows) == 0 || os.MkdirAll(s.dir, 0o700) != nil {
		return
	}
	file, err := os.OpenFile(t.path, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o600)
	if err != nil {
		return
	}
	defer file.Close()
	_, _ = file.Write(rows)
}
