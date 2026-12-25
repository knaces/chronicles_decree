// Package publiclink owns the links that show one picture to someone without
// an account. The rows live in the system database, because a request that
// carries only a token must find the account before its profile can be opened.
package publiclink

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/storage"
)

// Kinds of picture a link can name.
const (
	KindChat      = "chat"
	KindCharacter = "character"
	KindUniverse  = "universe"
)

const tokenBytes = 32

// Ref names one picture: a chat's image or an entry of a gallery.
type Ref struct {
	Kind    string
	OwnerID string
	MediaID string
}

// Link is one stored link. Version tells the picture it was made for from a
// later one under the same id.
type Link struct {
	ID        string
	AccountID string
	Ref       Ref
	Version   string
	CreatedAt int64
	ExpiresAt int64 // 0 = never
}

// Manager is the only writer of public_link.
type Manager struct {
	db    *storage.DB
	clock func() time.Time
}

// New builds a manager over the system database.
func New(db *storage.DB, clock func() time.Time) *Manager {
	if clock == nil {
		clock = time.Now
	}
	return &Manager{db: db, clock: clock}
}

// Create stores a link and returns it with its token, which is not kept and
// cannot be read again.
func (m *Manager) Create(ctx context.Context, accountID string, ref Ref, version string, expiresAt int64) (Link, string, error) {
	now := m.clock().UTC().UnixMilli()
	if expiresAt != 0 && expiresAt <= now {
		return Link{}, "", apperr.Validation("invalid expires_at", "expires_at must be in the future, or 0 for no end")
	}
	secret := make([]byte, tokenBytes)
	if _, err := rand.Read(secret); err != nil {
		return Link{}, "", err
	}
	token := base64.RawURLEncoding.EncodeToString(secret)
	link := Link{ID: library.NewID(), AccountID: accountID, Ref: ref, Version: version, CreatedAt: now, ExpiresAt: expiresAt}
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO public_link (id, account_id, token_hash, kind, owner_id, media_id, version, created_at, expires_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			link.ID, accountID, hashToken(token), ref.Kind, ref.OwnerID, ref.MediaID, version, now, expiresAt)
		return err
	})
	return link, token, err
}

const selectLink = `SELECT l.id, l.account_id, l.kind, l.owner_id, l.media_id, l.version, l.created_at, l.expires_at FROM public_link l `

func scanLink(row storage.Row) (Link, error) {
	var l Link
	err := row.Scan(&l.ID, &l.AccountID, &l.Ref.Kind, &l.Ref.OwnerID, &l.Ref.MediaID, &l.Version, &l.CreatedAt, &l.ExpiresAt)
	return l, err
}

// List returns an account's links, newest first, and drops the expired ones.
func (m *Manager) List(ctx context.Context, accountID string) ([]Link, error) {
	out := []Link{}
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM public_link WHERE expires_at > 0 AND expires_at <= ?`,
			m.clock().UTC().UnixMilli()); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, selectLink+`WHERE l.account_id = ? ORDER BY l.created_at DESC, l.id DESC`, accountID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			link, err := scanLink(rows)
			if err != nil {
				return err
			}
			out = append(out, link)
		}
		return rows.Err()
	})
	return out, err
}

// Find returns the live link of a token. Unknown, expired, revoked, and
// belonging to a disabled account are the same not-found error.
func (m *Manager) Find(ctx context.Context, token string) (Link, error) {
	var link Link
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		link, err = scanLink(tx.QueryRow(ctx, selectLink+
			`JOIN account a ON a.id = l.account_id
			 WHERE l.token_hash = ? AND a.active = 1 AND (l.expires_at = 0 OR l.expires_at > ?)`,
			hashToken(token), m.clock().UTC().UnixMilli()))
		return err
	})
	if errors.Is(err, storage.ErrNoRows) {
		return Link{}, apperr.NotFound("not found")
	}
	return link, err
}

// Revoke deletes one link of an account.
func (m *Manager) Revoke(ctx context.Context, accountID, id string) error {
	return m.db.Write(ctx, func(tx storage.Tx) error {
		ok, err := storage.ExecCAS(ctx, tx, `DELETE FROM public_link WHERE id = ? AND account_id = ?`, id, accountID)
		if err == nil && !ok {
			return apperr.NotFound("link not found")
		}
		return err
	})
}

// RevokeRestored deletes every link of a system database that comes from a
// backup: it can hold links that were revoked after the backup was made.
func RevokeRestored(ctx context.Context, db *storage.DB) error {
	return db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `DELETE FROM public_link`)
		return err
	})
}

func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}
