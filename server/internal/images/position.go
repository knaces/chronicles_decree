package images

import (
	"context"
	"errors"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/storage"
)

var _ chat.PositionSource = PositionSource{}

// PositionSource is the chat_image position source on the chat manager's
// shared history allocator. It performs pure reads through the caller's tx. A
// picture that is no longer part of the story takes no place.
type PositionSource struct{}

// SourceName returns the allocator source name for image rows.
func (PositionSource) SourceName() string { return "chat_image" }

// Max reports the maximum image position and whether any image row exists.
func (PositionSource) Max(ctx context.Context, tx storage.Tx) (int64, bool, error) {
	var maxPos, count int64
	if err := tx.QueryRow(ctx,
		`SELECT COALESCE(MAX(position), 0), COUNT(*) FROM chat_image WHERE removed = 0`).Scan(&maxPos, &count); err != nil {
		return 0, false, err
	}
	return maxPos, count > 0, nil
}

// Occupied reports whether any image row occupies pos.
func (PositionSource) Occupied(ctx context.Context, tx storage.Tx, pos int64) (bool, error) {
	var one int
	err := tx.QueryRow(ctx, `SELECT 1 FROM chat_image WHERE position = ? AND removed = 0 LIMIT 1`, pos).Scan(&one)
	if err == nil {
		return true, nil
	}
	if errors.Is(err, storage.ErrNoRows) {
		return false, nil
	}
	return false, err
}

// After reports the lowest image position above pos.
func (PositionSource) After(ctx context.Context, tx storage.Tx, pos int64) (int64, bool, error) {
	var next, count int64
	err := tx.QueryRow(ctx, `SELECT COALESCE(MIN(position), 0), COUNT(*) FROM chat_image WHERE position > ? AND removed = 0`, pos).Scan(&next, &count)
	return next, count > 0, err
}
