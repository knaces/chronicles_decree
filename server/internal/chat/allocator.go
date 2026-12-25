package chat

import (
	"context"
	"sync"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// PositionGap is the spacing between allocated history positions. In-memory
// stage reservations compute primary/party/universe slots from the same gap.
const PositionGap int64 = 1000

// MainPositionAfter returns the primary main stage position after a turn
// boundary at boundaryPosition.
func MainPositionAfter(boundaryPosition int64) int64 {
	return boundaryPosition + PositionGap
}

// PositionConflictDetailSource is the typed conflict detail key naming a
// non-chat-row position source that occupies a requested position. Chat-row
// collisions keep the existing_row detail.
const PositionConflictDetailSource = "existing_source"

// chatRowSourceName is the registered source name of committed chat rows.
const chatRowSourceName = "chat_row"

// maxPosition is the highest position accepted by the allocator, move math,
// and history allocators. Positions above it are rejected as overflow.
const maxPosition int64 = (1 << 62) - PositionGap

// MaxHistoryPosition is the exported highest position accepted by the shared
// history allocator and move math (aliases maxPosition for cross-owner use).
const MaxHistoryPosition int64 = maxPosition

// PositionSource reports one history position source (committed chat rows, W5
// image rows). Max reports the maximum existing position and whether the
// source has any rows; Occupied reports whether any row of the source occupies
// pos; After reports the lowest position above pos. SourceName identifies the source in conflict details.
type PositionSource interface {
	SourceName() string
	Max(ctx context.Context, tx storage.Tx) (max int64, exists bool, err error)
	Occupied(ctx context.Context, tx storage.Tx, pos int64) (bool, error)
	After(ctx context.Context, tx storage.Tx, pos int64) (next int64, exists bool, err error)
}

// after returns the lowest occupied position above pos over every source.
func (a *Allocator) after(ctx context.Context, tx storage.Tx, pos int64) (next int64, exists bool, err error) {
	for _, src := range a.snapshotSources() {
		n, ok, err := src.After(ctx, tx, pos)
		if err != nil {
			return 0, false, err
		}
		if ok && (!exists || n < next) {
			next, exists = n, true
		}
	}
	return next, exists, nil
}

// stageSlotsTx returns positions for the planned stages that follow anchor. The
// planned ones stay while nothing occupies them. Otherwise, for example when an
// image was made before the reply it follows, the stages share the room between
// anchor and the next occupied position, so they keep their order and never
// collide. vacated names positions whose rows the caller is about to delete.
func (m *Manager) stageSlotsTx(ctx context.Context, tx storage.Tx, anchor int64, planned []int64, vacated map[int64]bool) ([]int64, error) {
	free := true
	for _, pos := range planned {
		if vacated[pos] {
			continue
		}
		_, occupied, err := m.alloc.Occupied(ctx, tx, pos)
		if err != nil {
			return nil, err
		}
		free = free && !occupied
	}
	if free {
		return planned, nil
	}
	next, exists := anchor, true
	for exists {
		var err error
		if next, exists, err = m.alloc.after(ctx, tx, next); err != nil {
			return nil, err
		}
		if !vacated[next] {
			break
		}
	}
	step := (next - anchor) / int64(len(planned)+1)
	if step < 1 {
		return nil, apperr.New(apperr.CodeConflict, "no room for the reply before the next message", map[string]any{"position": next})
	}
	slots := make([]int64, len(planned))
	for i := range slots {
		slots[i] = anchor + step*int64(i+1)
	}
	return slots, nil
}

// StageSlots is stageSlotsTx for stages that follow a committed row.
func (m *Manager) StageSlots(ctx context.Context, chatID string, anchor int64, planned []int64) ([]int64, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return nil, err
	}
	defer sess.Release()
	var slots []int64
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		var err error
		slots, err = m.stageSlotsTx(ctx, tx, anchor, planned, nil)
		return err
	})
	return slots, err
}

// Allocator is the single chat position allocator shared by chat rows and
// future image rows. It returns the next free position after all registered
// sources and in-memory reservations.
type Allocator struct {
	mu      sync.Mutex
	sources []PositionSource
}

// NewAllocator creates an empty allocator. Sources are registered by the
// owning manager.
func NewAllocator() *Allocator { return &Allocator{} }

// RegisterSource appends a position source.
func (a *Allocator) RegisterSource(src PositionSource) {
	if src == nil {
		return
	}
	a.mu.Lock()
	a.sources = append(a.sources, src)
	a.mu.Unlock()
}

func (a *Allocator) snapshotSources() []PositionSource {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]PositionSource(nil), a.sources...)
}

// Next returns the next allocated position. With no source rows and no
// reservations it returns 0; otherwise it returns the maximum of all source
// maxima and reserved positions plus PositionGap.
func (a *Allocator) Next(ctx context.Context, tx storage.Tx, reserved []int64) (int64, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	maxPos := int64(0)
	any := false
	for _, src := range a.snapshotSources() {
		max, exists, err := src.Max(ctx, tx)
		if err != nil {
			return 0, err
		}
		if !exists {
			continue
		}
		if !any || max > maxPos {
			maxPos = max
		}
		any = true
	}
	for _, r := range reserved {
		if !any || r > maxPos {
			maxPos = r
		}
		any = true
	}
	if !any {
		return 0, nil
	}
	if maxPos > maxPosition {
		return 0, apperr.Validation("position overflow", "position allocator overflow")
	}
	return maxPos + PositionGap, nil
}

// Occupied reports the first registered source occupying pos. Sources are
// checked in registration order (chat rows first on the manager allocator).
func (a *Allocator) Occupied(ctx context.Context, tx storage.Tx, pos int64) (source string, occupied bool, err error) {
	return a.occupiedExcept(ctx, tx, pos, "")
}

// OccupiedExcept is Occupied while skipping the named source. An empty except
// checks every source.
func (a *Allocator) OccupiedExcept(ctx context.Context, tx storage.Tx, pos int64, except string) (source string, occupied bool, err error) {
	return a.occupiedExcept(ctx, tx, pos, except)
}

func (a *Allocator) occupiedExcept(ctx context.Context, tx storage.Tx, pos int64, except string) (string, bool, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	for _, src := range a.snapshotSources() {
		if except != "" && src.SourceName() == except {
			continue
		}
		hit, err := src.Occupied(ctx, tx, pos)
		if err != nil {
			return "", false, err
		}
		if hit {
			return src.SourceName(), true, nil
		}
	}
	return "", false, nil
}
