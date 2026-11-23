package auth

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"time"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/storage"
)

// CreateInvitation issues a single pending invite for an account.
func (m *Manager) CreateInvitation(ctx context.Context, userID int64) (string, time.Time, error) {
	rec, err := m.store.GetUserByID(ctx, userID)
	if err != nil {
		return "", time.Time{}, err
	}
	if rec.PasswordHash != "" {
		return "", time.Time{}, fmt.Errorf("%w: account already has a password", apperr.ErrValidation)
	}
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", time.Time{}, fmt.Errorf("auth: invite token: %w", err)
	}
	token := base64.RawURLEncoding.EncodeToString(raw[:])
	expires := m.now().Add(invitationTTL)
	if err := m.store.UpsertInvitation(ctx, hashToken(token), userID, expires.Unix()); err != nil {
		return "", time.Time{}, err
	}
	return token, expires, nil
}

// ValidateInvitation resolves a pending invite without consuming it.
func (m *Manager) ValidateInvitation(ctx context.Context, token string) (InviteInfo, error) {
	acct, expires, err := m.invitationAccount(ctx, token)
	if err != nil {
		return InviteInfo{}, err
	}
	return InviteInfo{Username: acct.Username, Role: acct.Role, ExpiresAt: expires.Unix()}, nil
}

// AcceptInvitation sets the account password and consumes the invite.
func (m *Manager) AcceptInvitation(ctx context.Context, token, password string) (Account, error) {
	acct, _, err := m.invitationAccount(ctx, token)
	if err != nil {
		return Account{}, err
	}
	hash, err := hashPassword(password)
	if err != nil {
		return Account{}, err
	}
	if err := m.store.UpdatePassword(ctx, acct.ID, hash); err != nil {
		return Account{}, err
	}
	if err := m.store.DeleteInvitation(ctx, hashToken(token)); err != nil {
		return Account{}, err
	}
	return m.Get(ctx, acct.ID)
}

// CancelInvitation removes a pending invite for an account.
func (m *Manager) CancelInvitation(ctx context.Context, userID int64) error {
	return m.store.DeleteInvitationByUser(ctx, userID)
}

func (m *Manager) invitationAccount(ctx context.Context, token string) (Account, time.Time, error) {
	token = strings.TrimSpace(token)
	if token == "" {
		return Account{}, time.Time{}, ErrInvalidInvitation
	}
	rec, err := m.store.GetInvitation(ctx, hashToken(token))
	if errors.Is(err, storage.ErrNotFound) {
		return Account{}, time.Time{}, ErrInvalidInvitation
	}
	if err != nil {
		return Account{}, time.Time{}, err
	}
	expires := time.Unix(rec.ExpiresAt, 0)
	if !expires.After(m.now()) {
		_ = m.store.DeleteInvitation(ctx, rec.TokenHash)
		return Account{}, time.Time{}, ErrInvalidInvitation
	}
	acct, err := m.Get(ctx, rec.UserID)
	if err != nil {
		return Account{}, time.Time{}, err
	}
	if acct.PasswordSet {
		_ = m.store.DeleteInvitation(ctx, rec.TokenHash)
		return Account{}, time.Time{}, ErrInvalidInvitation
	}
	return acct, expires, nil
}

// CleanupInvitations prunes expired invites.
func (m *Manager) CleanupInvitations(ctx context.Context) error {
	return m.store.DeleteExpiredInvitations(ctx)
}
