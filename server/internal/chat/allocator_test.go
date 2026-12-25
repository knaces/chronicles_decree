package chat

import (
	"context"
	"sync"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

type fakePositionSource struct {
	name      string
	mu        sync.Mutex
	positions map[int64]bool
	max       int64
	exists    bool
}

func newFakePositionSource(name string) *fakePositionSource {
	return &fakePositionSource{name: name, positions: map[int64]bool{}}
}

func (f *fakePositionSource) SourceName() string { return f.name }

func (f *fakePositionSource) Max(ctx context.Context, tx storage.Tx) (int64, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.max, f.exists, nil
}

func (f *fakePositionSource) Occupied(ctx context.Context, tx storage.Tx, pos int64) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.positions[pos], nil
}

func (f *fakePositionSource) After(ctx context.Context, tx storage.Tx, pos int64) (next int64, exists bool, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for p := range f.positions {
		if p > pos && (!exists || p < next) {
			next, exists = p, true
		}
	}
	return next, exists, nil
}

func (f *fakePositionSource) Add(pos int64) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.positions[pos] = true
	f.exists = true
	if pos > f.max {
		f.max = pos
	}
}

type fixedPositionSource struct {
	name   string
	max    int64
	exists bool
	at     int64
	hit    bool
}

func (f fixedPositionSource) SourceName() string { return f.name }
func (f fixedPositionSource) Max(ctx context.Context, tx storage.Tx) (int64, bool, error) {
	return f.max, f.exists, nil
}
func (f fixedPositionSource) Occupied(ctx context.Context, tx storage.Tx, pos int64) (bool, error) {
	return f.hit && pos == f.at, nil
}
func (f fixedPositionSource) After(ctx context.Context, tx storage.Tx, pos int64) (int64, bool, error) {
	return f.at, f.hit && f.at > pos, nil
}

func TestAllocatorGapSourcesAndReservations(t *testing.T) {
	ctx := context.Background()
	a := NewAllocator()
	pos, err := a.Next(ctx, nil, nil)
	if err != nil || pos != 0 {
		t.Fatalf("empty allocator Next = %d, %v; want 0", pos, err)
	}
	pos, err = a.Next(ctx, nil, []int64{500})
	if err != nil || pos != 500+PositionGap {
		t.Fatalf("reserved-only Next = %d, %v; want %d", pos, err, 500+PositionGap)
	}
	// Sources reporting exists=false are ignored even with a nonzero max.
	a.RegisterSource(fixedPositionSource{name: "nope", max: 99999, exists: false})
	pos, _ = a.Next(ctx, nil, nil)
	if pos != 0 {
		t.Fatalf("non-existing source affected Next = %d, want 0", pos)
	}
	a.RegisterSource(fixedPositionSource{name: "s1", max: 12000, exists: true})
	pos, _ = a.Next(ctx, nil, nil)
	if pos != 12000+PositionGap {
		t.Fatalf("single source Next = %d, want %d", pos, 12000+PositionGap)
	}
	a.RegisterSource(fixedPositionSource{name: "s2", max: 25000, exists: true})
	pos, _ = a.Next(ctx, nil, []int64{50000})
	if pos != 50000+PositionGap {
		t.Fatalf("reserved max Next = %d, want %d", pos, 50000+PositionGap)
	}
	pos, _ = a.Next(ctx, nil, []int64{100})
	if pos != 25000+PositionGap {
		t.Fatalf("source max Next = %d, want %d", pos, 25000+PositionGap)
	}

	// Point occupancy reports the first matching source name; OccupiedExcept
	// skips the named source and still checks remaining sources.
	b := NewAllocator()
	b.RegisterSource(fixedPositionSource{name: "row", at: 10, hit: true})
	b.RegisterSource(fixedPositionSource{name: "image", at: 10, hit: true})
	if src, hit, err := b.Occupied(ctx, nil, 10); err != nil || !hit || src != "row" {
		t.Fatalf("Occupied = %q, %v, %v; want row, true, nil", src, hit, err)
	}
	if src, hit, err := b.Occupied(ctx, nil, 11); err != nil || hit || src != "" {
		t.Fatalf("Occupied free = %q, %v, %v; want empty, false, nil", src, hit, err)
	}
	if src, hit, err := b.OccupiedExcept(ctx, nil, 10, "row"); err != nil || !hit || src != "image" {
		t.Fatalf("OccupiedExcept = %q, %v, %v; want image, true, nil", src, hit, err)
	}

	// Overflow guard matches the allocator maximum.
	c := NewAllocator()
	c.RegisterSource(fixedPositionSource{name: "huge", max: maxPosition + 1, exists: true})
	if _, err := c.Next(ctx, nil, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("overflow Next err = %v, want validation", err)
	}
}

func TestAllocatorIncludesChatRowSource(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Alloc"})
	env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(4000)})
	// The manager allocator includes the chat_row max source and overlay
	// reservation positions.
	allocNext := func() int64 {
		sess, err := env.store.Acquire(ctx, chat.ID)
		if err != nil {
			t.Fatalf("Acquire: %v", err)
		}
		defer sess.Release()
		var pos int64
		if err := sess.DB.Read(ctx, func(tx storage.Tx) error {
			var gerr error
			pos, gerr = env.mgr.alloc.Next(ctx, tx, env.mgr.reservedPositions(chat.ID))
			return gerr
		}); err != nil {
			t.Fatalf("allocator Next: %v", err)
		}
		return pos
	}
	if pos := allocNext(); pos != 4000+PositionGap {
		t.Fatalf("manager allocator Next = %d, want %d", pos, 4000+PositionGap)
	}
	if _, err := env.mgr.ReserveStage(ctx, chat.ID, "main", 9000); err != nil {
		t.Fatal(err)
	}
	if pos := allocNext(); pos != 9000+PositionGap {
		t.Fatalf("manager allocator with reservation = %d, want %d", pos, 9000+PositionGap)
	}
}

func TestManagerAllocatorImageSourceSessionHelpersAndCollisions(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Images"})
	images := newFakePositionSource("image")
	images.Add(2500)
	images.Add(7000)
	env.mgr.RegisterPositionSource(images)

	u := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
	env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "a", Position: posPtr(1000), Meta: RowMeta{Phase: "reply"}})
	env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "anchor", Position: posPtr(4000), Meta: RowMeta{Phase: "reply"}})
	p := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "p", Position: posPtr(6000), Meta: RowMeta{Phase: "reply"}})

	// Allocator max includes the image source (7000) and stage reservations.
	nextInSession := func() int64 {
		sess, err := env.store.Acquire(ctx, chat.ID)
		if err != nil {
			t.Fatalf("Acquire: %v", err)
		}
		defer sess.Release()
		var pos int64
		if err := sess.DB.Write(ctx, func(tx storage.Tx) error {
			var gerr error
			pos, gerr = env.mgr.NextHistoryPositionTx(ctx, chat.ID, tx)
			return gerr
		}); err != nil {
			t.Fatalf("NextHistoryPositionTx: %v", err)
		}
		return pos
	}
	if pos := nextInSession(); pos != 7000+PositionGap {
		t.Fatalf("NextHistoryPositionTx = %d, want %d (image max 7000)", pos, 7000+PositionGap)
	}

	// Stage reservation rejects an image-occupied position with typed detail.
	if _, err := env.mgr.ReserveStage(ctx, chat.ID, "blocked", 2500); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("ReserveStage image collision err = %v, want conflict", err)
	} else {
		ae, _ := apperr.From(err)
		if ae.Details[PositionConflictDetailSource] != "image" || ae.Details["position"] != int64(2500) {
			t.Fatalf("image conflict details = %#v", ae.Details)
		}
		if _, hasRow := ae.Details["existing_row"]; hasRow {
			t.Fatalf("image conflict detail should not carry existing_row: %#v", ae.Details)
		}
	}
	// Chat-row collision keeps existing_row.
	if _, err := env.mgr.ReserveStage(ctx, chat.ID, "rowhit", 0); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("ReserveStage row collision err = %v, want conflict", err)
	} else {
		ae, _ := apperr.From(err)
		if ae.Details["existing_row"] != u.ID {
			t.Fatalf("row conflict details = %#v", ae.Details)
		}
	}
	if _, err := env.mgr.ReserveStage(ctx, chat.ID, "main", 9000); err != nil {
		t.Fatalf("ReserveStage free: %v", err)
	}
	if pos := nextInSession(); pos != 9000+PositionGap {
		t.Fatalf("NextHistoryPositionTx with reservation = %d, want %d", pos, 9000+PositionGap)
	}

	// PositionOccupiedTx sees chat rows, other sources, and stage reservations.
	posCheckErr := func() error {
		sess, err := env.store.Acquire(ctx, chat.ID)
		if err != nil {
			return err
		}
		defer sess.Release()
		return sess.DB.Read(ctx, func(tx storage.Tx) error {
			cases := []struct {
				pos  int64
				want bool
			}{{0, true}, {1000, true}, {2500, true}, {4000, true}, {7000, true}, {9000, true}, {11000, false}}
			for _, tc := range cases {
				got, gerr := env.mgr.PositionOccupiedTx(ctx, chat.ID, tx, tc.pos)
				if gerr != nil {
					return gerr
				}
				if got != tc.want {
					t.Errorf("PositionOccupiedTx(%d) = %v, want %v", tc.pos, got, tc.want)
				}
			}
			return nil
		})
	}
	if err := posCheckErr(); err != nil {
		t.Fatalf("PositionOccupiedTx: %v", err)
	}

	// MoveRow midpoint 2500 collides with the image source (typed conflict).
	before := env.chatRowInDB(chat.ID, p.ID)
	anchorID := env.rows(chat.ID)[2].ID
	aID := env.rows(chat.ID)[1].ID
	if _, err := env.mgr.MoveRow(ctx, chat.ID, p.ID, aID, anchorID); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("MoveRow image collision err = %v, want conflict", err)
	} else {
		ae, _ := apperr.From(err)
		if ae.Details["position"] != int64(2500) || ae.Details[PositionConflictDetailSource] != "image" {
			t.Fatalf("MoveRow image collision details = %#v", ae.Details)
		}
		if _, hasRow := ae.Details["existing_row"]; hasRow {
			t.Fatalf("MoveRow image collision carries existing_row: %#v", ae.Details)
		}
	}
	if after := env.chatRowInDB(chat.ID, p.ID); after.Position != before.Position || after.Revision != before.Revision {
		t.Fatalf("rejected image-collision move mutated row: %+v", after)
	}
	// Moving before row at position 0 computes -PositionGap and is rejected.
	if _, err := env.mgr.MoveRow(ctx, chat.ID, p.ID, "", u.ID); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("move before position 0 err = %v, want validation", err)
	}
	// Explicit row insert at an image-occupied position rejects with typed
	// allocator conflict details.
	if _, err := env.mgr.AppendRow(ctx, chat.ID, RowInput{Role: "assistant", Text: "collide", Position: posPtr(2500)}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("AppendRow image collision err = %v, want conflict", err)
	} else {
		ae, _ := apperr.From(err)
		if ae.Details["position"] != int64(2500) || ae.Details[PositionConflictDetailSource] != "image" {
			t.Fatalf("AppendRow image collision details = %#v", ae.Details)
		}
	}
	// Explicit row insert at a committed chat-row position carries existing_row.
	if _, err := env.mgr.AppendRow(ctx, chat.ID, RowInput{Role: "assistant", Text: "rowcollide", Position: posPtr(0)}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("AppendRow row collision err = %v, want conflict", err)
	} else {
		ae, _ := apperr.From(err)
		if ae.Details["position"] != int64(0) || ae.Details["existing_row"] != u.ID {
			t.Fatalf("AppendRow row collision details = %#v", ae.Details)
		}
		if _, hasSource := ae.Details[PositionConflictDetailSource]; hasSource {
			t.Fatalf("AppendRow row collision carries %s: %#v", PositionConflictDetailSource, ae.Details)
		}
	}
	// Move after a row near maxPosition overflows and rejects without mutation.
	top := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "top", Position: posPtr(maxPosition)})
	if _, err := env.mgr.MoveRow(ctx, chat.ID, p.ID, top.ID, ""); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("move overflow err = %v, want validation", err)
	}
	if after := env.chatRowInDB(chat.ID, p.ID); after.Position != before.Position || after.Revision != before.Revision {
		t.Fatalf("rejected overflow move mutated row: %+v", after)
	}
}
