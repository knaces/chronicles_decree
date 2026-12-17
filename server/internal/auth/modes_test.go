package auth

import (
	"context"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

func openDynamicManager(t *testing.T, policy Policy, initialMode string) (*Manager, *storage.DB, *fakeClock, func(string)) {
	t.Helper()
	db, err := storage.Open(context.Background(), filepath.Join(t.TempDir(), "system.db"), storage.System)
	if err != nil {
		t.Fatalf("open storage: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	clock := newFakeClock(testBaseTime)
	var mu sync.Mutex
	mode := initialMode
	m, err := Open(db, policy, clock.Now, func(context.Context) (string, error) {
		mu.Lock()
		defer mu.Unlock()
		return mode, nil
	})
	if err != nil {
		t.Fatalf("open auth: %v", err)
	}
	setMode := func(next string) {
		mu.Lock()
		mode = next
		mu.Unlock()
	}
	return m, db, clock, setMode
}

func TestSingleModeSetupPasswordlessAutoEnterAndLogout(t *testing.T) {
	m, _, _, _ := openDynamicManager(t, testPolicy(), ModeSingle)
	ci := testCI()
	sess, err := m.Setup(ctx(), "local", "", ci)
	if err != nil {
		t.Fatalf("single setup without password: %v", err)
	}
	if sess.Account.HasPassword || !sess.Account.IsAdmin || !sess.Account.Active {
		t.Fatalf("single setup account = %+v", sess.Account)
	}
	if sess.FamilyID == "" {
		t.Fatal("setup session missing family id")
	}
	designated, err := m.SingleAccountID(ctx())
	if err != nil || designated != sess.Account.ID {
		t.Fatalf("single account designation = %q, %v", designated, err)
	}
	if ac, err := m.Authenticate(ctx(), sess.AccessToken, sess.DeviceID, ci); err != nil || ac.Account.ID != sess.Account.ID {
		t.Fatalf("setup session authenticate = %+v, %v", ac, err)
	}

	// Non-loopback clients never auto-enter.
	remote := ci
	remote.Loopback = false
	if _, entered, err := m.AutoEnter(ctx(), remote); err != nil || entered {
		t.Fatalf("non-loopback auto-enter = entered %v err %v", entered, err)
	}

	// Loopback auto-enter creates a real session family + tokens.
	auto, entered, err := m.AutoEnter(ctx(), ci)
	if err != nil || !entered {
		t.Fatalf("loopback auto-enter = entered %v err %v", entered, err)
	}
	if auto.Account.ID != sess.Account.ID || auto.FamilyID == "" || auto.FamilyID == sess.FamilyID {
		t.Fatalf("auto-enter session = %+v", auto)
	}
	if auto.AccessToken == "" || auto.RefreshToken == "" || auto.DeviceID == "" {
		t.Fatalf("auto-enter tokens missing: %+v", auto)
	}
	if ac, err := m.Authenticate(ctx(), auto.AccessToken, auto.DeviceID, ci); err != nil || ac.FamilyID != auto.FamilyID {
		t.Fatalf("auto-enter session authenticate = %+v, %v", ac, err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE account_id = ?`, sess.Account.ID); n != 2 {
		t.Fatalf("session families after auto-enter = %d, want 2", n)
	}

	// Logout revokes the family; the next loopback request auto-enters fresh.
	if err := m.Logout(ctx(), auto.RefreshToken); err != nil {
		t.Fatalf("logout: %v", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE id = ? AND revoked_at <> 0`, auto.FamilyID); n != 1 {
		t.Fatal("logout did not revoke auto-enter family")
	}
	auto2, entered, err := m.AutoEnter(ctx(), ci)
	if err != nil || !entered || auto2.FamilyID == auto.FamilyID {
		t.Fatalf("auto-enter after logout = entered %v session %+v err %v", entered, auto2, err)
	}
}

func TestSetupPasswordRulesByMode(t *testing.T) {
	// Single allows an optional password (existing tests use passworded admins).
	mSingle, _, _, _ := openDynamicManager(t, testPolicy(), ModeSingle)
	sess, err := mSingle.Setup(ctx(), "admin", "password123", testCI())
	if err != nil || !sess.Account.HasPassword {
		t.Fatalf("single setup with password = %+v, %v", sess.Account, err)
	}
	if _, entered, err := mSingle.AutoEnter(ctx(), testCI()); err != nil || entered {
		t.Fatalf("passworded single admin auto-enter = entered %v err %v", entered, err)
	}

	// Multi requires a password at setup and never auto-enters.
	mMulti, _, _, _ := openDynamicManager(t, testPolicy(), ModeMulti)
	if _, err := mMulti.Setup(ctx(), "admin", "", testCI()); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("multi setup without password = %v, want validation", err)
	}
	sess, err = mMulti.Setup(ctx(), "admin", "password123", testCI())
	if err != nil || !sess.Account.HasPassword {
		t.Fatalf("multi setup with password = %+v, %v", sess.Account, err)
	}
	if key, err := mMulti.SingleAccountID(ctx()); err != nil || key != "" {
		t.Fatalf("multi single designation = %q, %v", key, err)
	}
	if _, entered, err := mMulti.AutoEnter(ctx(), testCI()); err != nil || entered {
		t.Fatalf("multi auto-enter = entered %v err %v", entered, err)
	}
	if _, err := mMulti.Login(ctx(), "admin", "", testCI()); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("multi login with empty password = %v", err)
	}
}

func TestSingleModeDesignatedAdminGuardsAndAccess(t *testing.T) {
	m, _, _, _ := openDynamicManager(t, testPolicy(), ModeSingle)
	ci := testCI()
	sAdmin := setupAdmin(t, m, ci)
	adminAc := authenticate(t, m, sAdmin, ci)

	// A second active admin does not weaken the single-mode admin guard.
	extra, err := m.CreateAccount(ctx(), "extra", true)
	if err != nil {
		t.Fatalf("create extra admin: %v", err)
	}
	extraRev := extra.Revision
	if _, err := m.UpdateAccount(ctx(), adminAc, sAdmin.Account.ID, sAdmin.Account.Revision, AccountPatch{IsAdmin: ptrBool(false)}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("demote single-mode admin = %v, want conflict", err)
	}
	if _, err := m.UpdateAccount(ctx(), adminAc, sAdmin.Account.ID, sAdmin.Account.Revision, AccountPatch{Active: ptrBool(false)}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("deactivate single-mode admin = %v, want conflict", err)
	}
	if err := m.DeleteAccount(ctx(), adminAc, sAdmin.Account.ID, sAdmin.Account.Revision); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("delete single-mode admin = %v, want conflict", err)
	}

	// Promote/demote still works for other accounts via PATCH.
	demoted, err := m.UpdateAccount(ctx(), adminAc, extra.ID, extraRev, AccountPatch{IsAdmin: ptrBool(false)})
	if err != nil || demoted.IsAdmin {
		t.Fatalf("demote extra = %+v, %v", demoted, err)
	}
	promoted, err := m.UpdateAccount(ctx(), adminAc, extra.ID, demoted.Revision, AccountPatch{IsAdmin: ptrBool(true)})
	if err != nil || !promoted.IsAdmin {
		t.Fatalf("promote extra = %+v, %v", promoted, err)
	}

	// Non-designated accounts cannot log in or receive invitations in single
	// mode; only the designated single-mode admin can.
	extraPw, err := m.UpdateAccount(ctx(), adminAc, extra.ID, promoted.Revision, AccountPatch{Password: ptrString("extrapass1")})
	if err != nil {
		t.Fatalf("set extra password: %v", err)
	}
	if _, err := m.Login(ctx(), "extra", "extrapass1", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("dormant account login in single mode = %v, want unauthorized", err)
	}
	bob, err := m.CreateAccount(ctx(), "bob", false)
	if err != nil {
		t.Fatalf("create bob: %v", err)
	}
	if _, err := m.CreateInvitation(ctx(), bob.ID); !apperr.Is(err, apperr.CodeForbidden) {
		t.Fatalf("invite non-designated in single mode = %v, want forbidden", err)
	}
	if _, err := m.CreateInvitation(ctx(), sAdmin.Account.ID); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("invite passworded single admin = %v, want conflict", err)
	}

	// Passwordless single admin can invite itself (sets a password on accept).
	mPwless, _, _, _ := openDynamicManager(t, testPolicy(), ModeSingle)
	pwlessSess, err := mPwless.Setup(ctx(), "local", "", ci)
	if err != nil {
		t.Fatalf("passwordless setup: %v", err)
	}
	inv, err := mPwless.CreateInvitation(ctx(), pwlessSess.Account.ID)
	if err != nil {
		t.Fatalf("invite designated passwordless admin: %v", err)
	}
	accepted, err := mPwless.AcceptInvitation(ctx(), inv.Token, "localpass1", ci)
	if err != nil || !accepted.Account.HasPassword {
		t.Fatalf("accept designated admin invitation = %+v, %v", accepted.Account, err)
	}
	if _, entered, err := mPwless.AutoEnter(ctx(), ci); err != nil || entered {
		t.Fatalf("auto-enter after password set = entered %v err %v", entered, err)
	}
	_ = extraPw
}

func TestPasswordlessSingleAdminStepUpAndInitialPassword(t *testing.T) {
	m, _, _, _ := openDynamicManager(t, testPolicy(), ModeSingle)
	ci := testCI()
	sess, err := m.Setup(ctx(), "local", "", ci)
	if err != nil {
		t.Fatalf("setup: %v", err)
	}
	ac := authenticate(t, m, sess, ci)

	// Signal drift is waived for the passwordless single-mode admin.
	otherCI := ClientInfo{IP: "10.9.9.9", UserAgent: "Other/2.0", Loopback: true}
	if _, err := m.Authenticate(ctx(), sess.AccessToken, sess.DeviceID, otherCI); err != nil {
		t.Fatalf("passwordless single admin drift should be waived: %v", err)
	}
	if err := m.StepUp(ctx(), ac, "", otherCI); err != nil {
		t.Fatalf("passwordless single admin step-up should be waived: %v", err)
	}

	// Initial password set works without a current password and revokes sessions.
	if err := m.ChangePassword(ctx(), ac, "", "short", ci); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("short initial password = %v, want validation", err)
	}
	if err := m.ChangePassword(ctx(), ac, "", "localpass1", ci); err != nil {
		t.Fatalf("initial password set: %v", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE account_id = ? AND revoked_at = 0`, sess.Account.ID); n != 0 {
		t.Fatalf("active families after initial password set = %d, want 0", n)
	}
	if _, entered, err := m.AutoEnter(ctx(), ci); err != nil || entered {
		t.Fatalf("auto-enter after initial password = entered %v err %v", entered, err)
	}
	if _, err := m.Login(ctx(), "local", "localpass1", ci); err != nil {
		t.Fatalf("login with initial password: %v", err)
	}
	if _, err := m.Login(ctx(), "local", "", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("empty password login after set = %v, want unauthorized", err)
	}
	loginSess, err := m.Login(ctx(), "local", "localpass1", ci)
	if err != nil {
		t.Fatalf("login for change: %v", err)
	}
	loginAc := authenticate(t, m, loginSess, ci)
	if err := m.ChangePassword(ctx(), loginAc, "wrong-current", "localpass2", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("wrong current change = %v, want unauthorized", err)
	}
}

func TestApplyModeSwitchMultiToSingleAndBack(t *testing.T) {
	m, _, _, setMode := openDynamicManager(t, testPolicy(), ModeMulti)
	ci := testCI()
	sAdmin := setupAdmin(t, m, ci)
	adminAc := authenticate(t, m, sAdmin, ci)
	bobSess, bobID := inviteAndAccept(t, m, "bob", "bobpass1", false, ci)
	carol, err := m.CreateAccount(ctx(), "carol", false)
	if err != nil {
		t.Fatalf("create carol: %v", err)
	}
	if _, err := m.CreateInvitation(ctx(), carol.ID); err != nil {
		t.Fatalf("invite carol: %v", err)
	}

	switchTx := func(actorID, targetID string) error {
		return m.db.Write(ctx(), func(tx storage.Tx) error {
			return m.ApplyModeSwitchTx(ctx(), tx, ModeMulti, ModeSingle, actorID, targetID)
		})
	}
	if err := switchTx(sAdmin.Account.ID, ""); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("multi->single without target = %v, want validation", err)
	}
	if err := switchTx("", sAdmin.Account.ID); !apperr.Is(err, apperr.CodeForbidden) {
		t.Fatalf("multi->single without actor = %v, want forbidden", err)
	}
	if err := switchTx(bobID, sAdmin.Account.ID); !apperr.Is(err, apperr.CodeForbidden) {
		t.Fatalf("multi->single by non-admin actor = %v, want forbidden", err)
	}
	if err := switchTx(sAdmin.Account.ID, bobID); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("multi->single with non-admin target = %v, want conflict", err)
	}
	if err := switchTx(sAdmin.Account.ID, sAdmin.Account.ID); err != nil {
		t.Fatalf("multi->single: %v", err)
	}
	setMode(ModeSingle)
	designated, err := m.SingleAccountID(ctx())
	if err != nil || designated != sAdmin.Account.ID {
		t.Fatalf("designation after switch = %q, %v", designated, err)
	}
	// Target session survives; other account sessions are revoked.
	if _, err := m.Authenticate(ctx(), sAdmin.AccessToken, sAdmin.DeviceID, ci); err != nil {
		t.Fatalf("target session revoked: %v", err)
	}
	if _, err := m.Authenticate(ctx(), bobSess.AccessToken, bobSess.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("dormant session authenticate = %v, want unauthorized", err)
	}
	if _, err := m.Refresh(ctx(), bobSess.RefreshToken, bobSess.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("dormant refresh = %v, want unauthorized", err)
	}
	if _, err := m.Login(ctx(), "bob", "bobpass1", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("dormant login in single = %v, want unauthorized", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM invitation WHERE account_id = ?`, carol.ID); n != 1 {
		t.Fatalf("dormant pending invitations after switch = %d, want 1 (kept dormant)", n)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM account WHERE id = ?`, bobID); n != 1 {
		t.Fatal("dormant account data removed")
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM auth_dormant WHERE account_id <> ?`, sAdmin.Account.ID); n != 2 {
		t.Fatalf("dormant markers after switch = %d, want 2", n)
	}

	// Switching back to multi restores account access and clears dormancy
	// without requiring dormant accounts to satisfy single->multi guards.
	if err := m.db.Write(ctx(), func(tx storage.Tx) error {
		return m.ApplyModeSwitchTx(ctx(), tx, ModeSingle, ModeMulti, sAdmin.Account.ID, "")
	}); err != nil {
		t.Fatalf("single->multi with dormant accounts: %v", err)
	}
	setMode(ModeMulti)
	if key, err := m.SingleAccountID(ctx()); err != nil || key != "" {
		t.Fatalf("designation after multi switch = %q, %v", key, err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM auth_dormant`); n != 0 {
		t.Fatalf("dormant markers after returning to multi = %d, want 0", n)
	}
	bobLogin, err := m.Login(ctx(), "bob", "bobpass1", ci)
	if err != nil {
		t.Fatalf("bob login after returning to multi: %v", err)
	}
	if _, err := m.Authenticate(ctx(), bobLogin.AccessToken, bobLogin.DeviceID, ci); err != nil {
		t.Fatalf("bob session after returning to multi: %v", err)
	}
	// Carol's dormant invitation still exists but was never usable in single.
	carolInv, err := m.CreateInvitation(ctx(), carol.ID)
	if err != nil {
		t.Fatalf("re-invite carol in multi: %v", err)
	}
	if carolInv.Token == "" {
		t.Fatal("carol invitation missing")
	}

	// Selecting a different active admin revokes the caller's session.
	dave, err := m.CreateAccount(ctx(), "dave", true)
	if err != nil {
		t.Fatalf("create dave: %v", err)
	}
	daveSet, err := m.UpdateAccount(ctx(), adminAc, dave.ID, dave.Revision, AccountPatch{Password: ptrString("davepass1")})
	if err != nil {
		t.Fatalf("set dave password: %v", err)
	}
	daveSess, err := m.Login(ctx(), "dave", "davepass1", ci)
	if err != nil {
		t.Fatalf("login dave: %v", err)
	}
	_ = daveSet
	if err := m.db.Write(ctx(), func(tx storage.Tx) error {
		return m.ApplyModeSwitchTx(ctx(), tx, ModeMulti, ModeSingle, sAdmin.Account.ID, dave.ID)
	}); err != nil {
		t.Fatalf("multi->single selecting dave: %v", err)
	}
	setMode(ModeSingle)
	if _, err := m.Authenticate(ctx(), sAdmin.AccessToken, sAdmin.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("caller session after selecting another admin = %v, want unauthorized", err)
	}
	if _, err := m.Authenticate(ctx(), daveSess.AccessToken, daveSess.DeviceID, ci); err != nil {
		t.Fatalf("selected admin session revoked: %v", err)
	}
}

func TestApplyModeSwitchSingleToMultiGuards(t *testing.T) {
	m, _, _, _ := openDynamicManager(t, testPolicy(), ModeSingle)
	ci := testCI()
	sess, err := m.Setup(ctx(), "local", "", ci)
	if err != nil {
		t.Fatalf("setup: %v", err)
	}
	ac := authenticate(t, m, sess, ci)
	// Single -> multi requires every active account to have a password.
	blockedErr := m.db.Write(ctx(), func(tx storage.Tx) error {
		return m.ApplyModeSwitchTx(ctx(), tx, ModeSingle, ModeMulti, sess.Account.ID, "")
	})
	if !apperr.Is(blockedErr, apperr.CodeConflict) {
		t.Fatalf("passwordless single->multi = %v, want conflict", blockedErr)
	}
	if !strings.Contains(blockedErr.Error(), "no password") {
		t.Fatalf("single->multi error missing remediation: %v", blockedErr)
	}
	if err := m.ChangePassword(ctx(), ac, "", "localpass1", ci); err != nil {
		t.Fatalf("set password: %v", err)
	}
	if err := m.db.Write(ctx(), func(tx storage.Tx) error {
		return m.ApplyModeSwitchTx(ctx(), tx, ModeSingle, ModeMulti, sess.Account.ID, "unexpected")
	}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("single_account_id on single->multi = %v, want validation", err)
	}
	if err := m.db.Write(ctx(), func(tx storage.Tx) error {
		return m.ApplyModeSwitchTx(ctx(), tx, ModeSingle, ModeMulti, "non-admin", "")
	}); !apperr.Is(err, apperr.CodeForbidden) {
		t.Fatalf("non-admin single->multi = %v, want forbidden", err)
	}
}
