package auth

import (
	"context"
	"errors"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// AuthSummary is the derived auth state computed from account rows. Modes are
// never stored or configured: multi means more than one account row.
type AuthSummary struct {
	UserCount     int64
	HasAccounts   bool
	Mode          string
	LoginRequired bool
	AutoLogin     bool
}

func accountCountTx(ctx context.Context, tx storage.Tx) (int64, error) {
	var count int64
	err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM account`).Scan(&count)
	return count, err
}

func loadSoleAccountTx(ctx context.Context, tx storage.Tx) (accountRow, error) {
	return scanAccount(tx.QueryRow(ctx, `SELECT `+accountColumns+` FROM account LIMIT 1`))
}

// Summary derives auth mode, login requirement, and auto-login eligibility
// from account rows in one read transaction. Mode is single for zero or one
// account row and multi above one. LoginRequired is true when more than one
// account row exists or the sole account has a password. AutoLogin is true
// only for a sole active passwordless admin.
func (m *Manager) Summary(ctx context.Context) (AuthSummary, error) {
	var out AuthSummary
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = summaryTx(ctx, tx)
		return err
	})
	if err != nil {
		return AuthSummary{}, normalizeErr(err)
	}
	return out, nil
}

func summaryTx(ctx context.Context, tx storage.Tx) (AuthSummary, error) {
	count, err := accountCountTx(ctx, tx)
	if err != nil {
		return AuthSummary{}, err
	}
	out := AuthSummary{UserCount: count, HasAccounts: count > 0, Mode: ModeSingle}
	if count > 1 {
		out.Mode = ModeMulti
		out.LoginRequired = true
		return out, nil
	}
	if count == 1 {
		acct, err := loadSoleAccountTx(ctx, tx)
		if err != nil {
			return AuthSummary{}, err
		}
		out.LoginRequired = acct.HasPassword
		out.AutoLogin = acct.Active && acct.IsAdmin && !acct.HasPassword
	}
	return out, nil
}

// MayViewProviderText reports whether an account may read upstream provider
// error text: the sole account of a single-user install, or an active admin of
// a shared one. The answer follows the account rows at call time, and any read
// failure answers no.
func (m *Manager) MayViewProviderText(ctx context.Context, accountID string) bool {
	allowed := false
	// The failure being described may be a canceled or expired request.
	ctx = context.WithoutCancel(ctx)
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		acct, err := loadAccount(ctx, tx, accountID)
		if err != nil {
			return err
		}
		count, err := accountCountTx(ctx, tx)
		if err != nil {
			return err
		}
		allowed = acct.Active && (acct.IsAdmin || count == 1)
		return nil
	})
	return err == nil && allowed
}

// solePasswordlessAdminTx reports whether acct is the only account row and is
// an active passwordless admin (the auto-login state).
func solePasswordlessAdminTx(ctx context.Context, tx storage.Tx, acct accountRow) (bool, error) {
	if !acct.Active || !acct.IsAdmin || acct.HasPassword {
		return false, nil
	}
	count, err := accountCountTx(ctx, tx)
	if err != nil {
		return false, err
	}
	return count == 1, nil
}

// AutoEnter creates a real session family for the sole active passwordless
// admin when the caller is on this machine or in the home network and exactly
// one account row exists. It
// is explicit auto-login behavior, never a fallback: clients from elsewhere, zero or
// multiple accounts, passworded admins, and inactive/non-admin accounts
// return entered=false.
func (m *Manager) AutoEnter(ctx context.Context, ci ClientInfo) (Session, bool, error) {
	if !ci.EntersWithoutPassword() {
		return Session{}, false, nil
	}
	deviceID, err := randomHex(randomIDBytes)
	if err != nil {
		return Session{}, false, apperr.Internal(err)
	}
	now := m.now()
	var (
		out     Session
		entered bool
	)
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		count, err := accountCountTx(ctx, tx)
		if err != nil {
			return err
		}
		if count != 1 {
			return nil
		}
		acct, err := loadSoleAccountTx(ctx, tx)
		if errors.Is(err, storage.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if !acct.Active || !acct.IsAdmin || acct.HasPassword {
			return nil
		}
		fam, err := m.createFamilyTx(ctx, tx, acct, ci, deviceID, now)
		if err != nil {
			return err
		}
		out, err = m.buildSession(fam, acct, now)
		if err != nil {
			return err
		}
		detail := map[string]any{"family_id": fam.ID}
		if prefix := ipPrefix(ci.IP); prefix != "" {
			detail["ip_prefix"] = prefix
		}
		m.auditTx(ctx, tx, acct.ID, AuditEventAutoEnter, detail)
		entered = true
		return nil
	})
	if err != nil {
		return Session{}, false, normalizeErr(err)
	}
	return out, entered, nil
}
