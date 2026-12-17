package compress

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// Lease is one active compression claim on a chat row. Acquire and refresh
// share one protocol: each successful call issues a fresh token and expiry.
type Lease struct {
	TurnID    string `json:"turn_id"`
	Owner     string `json:"owner"`
	Token     string `json:"token"`
	GrantedAt int64  `json:"granted_at"`
	ExpiresAt int64  `json:"expires_at"`
}

// Acquire grants or refreshes the compression lease for turnID. An active
// lease held by another owner conflicts and returns the current lease as
// detail; an absent, expired, or same-owner lease is replaced with a new
// token and expiry.
func Acquire(ctx context.Context, db *storage.DB, turnID, owner string, ttl time.Duration, now time.Time) (Lease, error) {
	if strings.TrimSpace(turnID) == "" || strings.TrimSpace(owner) == "" || ttl <= 0 {
		return Lease{}, apperr.Validation("invalid compression lease", "turn_id, owner, and positive ttl are required")
	}
	nowMs := now.UnixMilli()
	var lease Lease
	err := db.Write(ctx, func(tx storage.Tx) error {
		exists, err := rowExistsTx(ctx, tx, turnID)
		if err != nil {
			return err
		}
		if !exists {
			return apperr.NotFound("turn not found")
		}
		existing, found, err := readLease(ctx, tx, turnID)
		if err != nil {
			return err
		}
		if found && existing.ExpiresAt > nowMs && existing.Owner != owner {
			return apperr.Conflict("turn is leased", existing)
		}
		token, err := newLeaseToken()
		if err != nil {
			return err
		}
		lease = Lease{
			TurnID:    turnID,
			Owner:     owner,
			Token:     token,
			GrantedAt: nowMs,
			ExpiresAt: nowMs + ttl.Milliseconds(),
		}
		_, err = tx.Exec(ctx,
			`INSERT INTO compression_lease (turn_id, owner, token, granted_at, expires_at)
			 VALUES (?, ?, ?, ?, ?)
			 ON CONFLICT(turn_id) DO UPDATE SET
			   owner = excluded.owner,
			   token = excluded.token,
			   granted_at = excluded.granted_at,
			   expires_at = excluded.expires_at`,
			lease.TurnID, lease.Owner, lease.Token, lease.GrantedAt, lease.ExpiresAt)
		return err
	})
	if err != nil {
		return Lease{}, err
	}
	return lease, nil
}

// Release deletes the lease for turnID when token matches. A missing lease or
// token mismatch is a no-op.
func Release(ctx context.Context, db *storage.DB, turnID, token string) error {
	if strings.TrimSpace(turnID) == "" {
		return apperr.Validation("invalid compression lease release", "turn_id is required")
	}
	return db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`DELETE FROM compression_lease WHERE turn_id = ? AND token = ?`,
			turnID, token)
		return err
	})
}

// RevokeLeaseTx deletes the lease row for turnID inside the caller's
// transaction. Absent leases are a no-op.
func RevokeLeaseTx(ctx context.Context, tx storage.Tx, turnID string) error {
	_, err := tx.Exec(ctx, `DELETE FROM compression_lease WHERE turn_id = ?`, turnID)
	return err
}

func newLeaseToken() (string, error) {
	var buf [16]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "", apperr.Internal(err)
	}
	return hex.EncodeToString(buf[:]), nil
}

func readLease(ctx context.Context, tx storage.Tx, turnID string) (Lease, bool, error) {
	var lease Lease
	err := tx.QueryRow(ctx,
		`SELECT turn_id, owner, token, granted_at, expires_at
		 FROM compression_lease WHERE turn_id = ?`, turnID).
		Scan(&lease.TurnID, &lease.Owner, &lease.Token, &lease.GrantedAt, &lease.ExpiresAt)
	if err != nil {
		if errors.Is(err, storage.ErrNoRows) {
			return Lease{}, false, nil
		}
		return Lease{}, false, err
	}
	return lease, true, nil
}
