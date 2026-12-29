package auth

import (
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

func TestDerivedAuthSummaryMatrix(t *testing.T) {
	m, _, _ := openTestManager(t, testPolicy())
	ci := testCI()

	s, err := m.Summary(ctx())
	if err != nil {
		t.Fatalf("fresh summary: %v", err)
	}
	if s.UserCount != 0 || s.HasAccounts || s.Mode != ModeSingle || s.LoginRequired || s.AutoLogin {
		t.Fatalf("fresh summary = %+v", s)
	}

	sess, err := m.Setup(ctx(), "local", "", ci)
	if err != nil {
		t.Fatalf("passwordless setup: %v", err)
	}
	s, err = m.Summary(ctx())
	if err != nil {
		t.Fatalf("passwordless summary: %v", err)
	}
	if s.UserCount != 1 || !s.HasAccounts || s.Mode != ModeSingle || s.LoginRequired || !s.AutoLogin {
		t.Fatalf("sole passwordless admin summary = %+v", s)
	}

	// Adding a user row makes mode multi and login required; actor password is
	// set atomically because the actor was passwordless.
	bob, err := m.CreateAccount(ctx(), AuthContext{Account: sess.Account, FamilyID: sess.FamilyID}, CreateAccountParams{
		Username: "bob", Password: "bobpass1", ActorPassword: "localpass1",
	})
	if err != nil {
		t.Fatalf("create bob: %v", err)
	}
	s, _ = m.Summary(ctx())
	if s.UserCount != 2 || s.Mode != ModeMulti || !s.LoginRequired || s.AutoLogin {
		t.Fatalf("two-account summary = %+v", s)
	}

	// Removing the other account returns to single with a passworded sole
	// account, so login stays required.
	adminSess, err := m.Login(ctx(), "local", "localpass1", ci)
	if err != nil {
		t.Fatalf("login admin: %v", err)
	}
	adminAc := authenticate(t, m, adminSess, ci)
	if err := m.DeleteAccount(ctx(), adminAc, bob.ID, bob.Revision); err != nil {
		t.Fatalf("delete bob: %v", err)
	}
	s, _ = m.Summary(ctx())
	if s.UserCount != 1 || s.Mode != ModeSingle || !s.LoginRequired || s.AutoLogin {
		t.Fatalf("single passworded summary = %+v", s)
	}

	// Clearing the sole password returns to auto-login.
	if err := m.ClearPassword(ctx(), adminAc, "localpass1", ci); err != nil {
		t.Fatalf("clear password: %v", err)
	}
	s, _ = m.Summary(ctx())
	if s.UserCount != 1 || s.Mode != ModeSingle || s.LoginRequired || !s.AutoLogin {
		t.Fatalf("single passwordless summary = %+v", s)
	}
}

func TestAutoEnterMatrix(t *testing.T) {
	ci := testCI()

	// No accounts: nothing to enter.
	empty, _, _ := openTestManager(t, testPolicy())
	if _, entered, err := empty.AutoEnter(ctx(), ci); err != nil || entered {
		t.Fatalf("empty auto-enter = entered %v err %v", entered, err)
	}
	if n := dbCount(t, empty, `SELECT COUNT(*) FROM session_family`); n != 0 {
		t.Fatalf("empty auto-enter created families = %d", n)
	}

	m, _, _ := openTestManager(t, testPolicy())
	sess, err := m.Setup(ctx(), "local", "", ci)
	if err != nil {
		t.Fatalf("passwordless setup: %v", err)
	}

	// Non-loopback never auto-enters.
	remote := ci
	remote.Loopback = false
	if _, entered, err := m.AutoEnter(ctx(), remote); err != nil || entered {
		t.Fatalf("non-loopback auto-enter = entered %v err %v", entered, err)
	}

	// Loopback auto-enter creates a real session family + tokens + audit.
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
	if n := dbCount(t, m, `SELECT COUNT(*) FROM auth_audit WHERE account_id = ? AND event = ?`, sess.Account.ID, AuditEventAutoEnter); n != 1 {
		t.Fatalf("auto_enter audit count = %d, want 1", n)
	}

	// Logout revokes the family; the next loopback request auto-enters fresh.
	if err := m.Logout(ctx(), auto.RefreshToken, false); err != nil {
		t.Fatalf("logout: %v", err)
	}
	auto2, entered, err := m.AutoEnter(ctx(), ci)
	if err != nil || !entered || auto2.FamilyID == auto.FamilyID {
		t.Fatalf("auto-enter after logout = entered %v session %+v err %v", entered, auto2, err)
	}

	// Sole active admin must be active, admin, and passwordless.
	if err := m.db.Write(ctx(), func(tx storage.Tx) error {
		_, err := tx.Exec(ctx(), `UPDATE account SET active = 0 WHERE id = ?`, sess.Account.ID)
		return err
	}); err != nil {
		t.Fatalf("deactivate sole account: %v", err)
	}
	if _, entered, err := m.AutoEnter(ctx(), ci); err != nil || entered {
		t.Fatalf("inactive admin auto-enter = entered %v err %v", entered, err)
	}
	if err := m.db.Write(ctx(), func(tx storage.Tx) error {
		_, err := tx.Exec(ctx(), `UPDATE account SET active = 1, is_admin = 0 WHERE id = ?`, sess.Account.ID)
		return err
	}); err != nil {
		t.Fatalf("demote sole account: %v", err)
	}
	if _, entered, err := m.AutoEnter(ctx(), ci); err != nil || entered {
		t.Fatalf("non-admin auto-enter = entered %v err %v", entered, err)
	}
	if err := m.db.Write(ctx(), func(tx storage.Tx) error {
		_, err := tx.Exec(ctx(), `UPDATE account SET is_admin = 1 WHERE id = ?`, sess.Account.ID)
		return err
	}); err != nil {
		t.Fatalf("restore admin: %v", err)
	}
	if _, entered, err := m.AutoEnter(ctx(), ci); err != nil || !entered {
		t.Fatalf("restored admin auto-enter = entered %v err %v", entered, err)
	}

	// Multiple account rows never auto-enter, even if one is an active
	// passwordless admin.
	if err := m.db.Write(ctx(), func(tx storage.Tx) error {
		_, err := tx.Exec(ctx(),
			`INSERT INTO account (id, username, is_admin, active, password_hash, created_at, updated_at, revision) VALUES ('extra','extra',0,0,'',1,1,1)`)
		return err
	}); err != nil {
		t.Fatalf("insert extra account: %v", err)
	}
	if _, entered, err := m.AutoEnter(ctx(), ci); err != nil || entered {
		t.Fatalf("multi-row auto-enter = entered %v err %v", entered, err)
	}

	// Passworded sole admin never auto-enters.
	pw, _, _ := openTestManager(t, testPolicy())
	pwSess, err := pw.Setup(ctx(), "admin", "password123", ci)
	if err != nil {
		t.Fatalf("passworded setup: %v", err)
	}
	if pwSess.Account.HasPassword != true {
		t.Fatalf("setup account missing password: %+v", pwSess.Account)
	}
	if _, entered, err := pw.AutoEnter(ctx(), ci); err != nil || entered {
		t.Fatalf("passworded admin auto-enter = entered %v err %v", entered, err)
	}
}

func TestSetupPasswordOptionalAndLoginRules(t *testing.T) {
	ci := testCI()

	// Fresh passworded setup.
	m, _, _ := openTestManager(t, testPolicy())
	if _, err := m.Setup(ctx(), "  ", "password123", ci); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("empty username: %v", err)
	}
	if _, err := m.Setup(ctx(), "admin", "short", ci); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("short setup password: %v", err)
	}
	if has, _ := m.HasAccounts(ctx()); has {
		t.Fatal("failed setup created an account")
	}
	adminSess, err := m.Setup(ctx(), "admin", "password123", ci)
	if err != nil {
		t.Fatalf("setup with password: %v", err)
	}
	if !adminSess.Account.HasPassword || !adminSess.Account.IsAdmin || !adminSess.Account.Active {
		t.Fatalf("setup account = %+v", adminSess.Account)
	}
	adminAc := authenticate(t, m, adminSess, ci)
	if _, err := m.Login(ctx(), "  ADMIN  ", "password123", ci); err != nil {
		t.Fatalf("normalized login: %v", err)
	}
	if _, err := m.Login(ctx(), "admin", "wrong-password", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("wrong password login: %v", err)
	}

	// Passwordless accounts cannot log in.
	pwless, _, _ := openTestManager(t, testPolicy())
	pwlessSess, err := pwless.Setup(ctx(), "local", "", ci)
	if err != nil {
		t.Fatalf("passwordless setup: %v", err)
	}
	if pwlessSess.Account.HasPassword {
		t.Fatal("blank setup password created a password hash")
	}
	if _, err := pwless.Login(ctx(), "local", "", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("passwordless login empty = %v, want unauthorized", err)
	}
	if _, err := pwless.Login(ctx(), "local", "anything1", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("passwordless login non-empty = %v, want unauthorized", err)
	}

	// Every active passworded account can log in (no single-account
	// designation restriction); inactive passworded accounts cannot.
	bob, err := m.CreateAccount(ctx(), adminAc, CreateAccountParams{Username: "bob", Password: "bobpass123"})
	if err != nil {
		t.Fatalf("create bob: %v", err)
	}
	if _, err := m.Login(ctx(), "bob", "bobpass123", ci); err != nil {
		t.Fatalf("bob login: %v", err)
	}
	invitee, err := m.CreateAccount(ctx(), adminAc, CreateAccountParams{Username: "erin", Invite: true})
	if err != nil {
		t.Fatalf("create erin: %v", err)
	}
	if _, err := m.UpdateAccount(ctx(), adminAc, invitee.ID, invitee.Revision, AccountPatch{Password: ptrString("erinpass123")}); err != nil {
		t.Fatalf("set erin password: %v", err)
	}
	if _, err := m.Login(ctx(), "erin", "erinpass123", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("inactive passworded login = %v, want unauthorized", err)
	}
	_ = bob
}

func TestPasswordlessStepUpInitialPasswordAndClear(t *testing.T) {
	m, _, _ := openTestManager(t, testPolicy())
	ci := testCI()
	sess, err := m.Setup(ctx(), "local", "", ci)
	if err != nil {
		t.Fatalf("setup: %v", err)
	}
	ac := authenticate(t, m, sess, ci)

	// Signal drift is waived for the sole passwordless admin.
	otherCI := ClientInfo{IP: "10.9.9.9", UserAgent: "Other/2.0", Loopback: true}
	if _, err := m.Authenticate(ctx(), sess.AccessToken, sess.DeviceID, otherCI); err != nil {
		t.Fatalf("passwordless admin drift should be waived: %v", err)
	}
	if err := m.StepUp(ctx(), ac, "", otherCI); err != nil {
		t.Fatalf("passwordless admin step-up should be waived: %v", err)
	}

	// Initial password set works without a current password, rejects empty,
	// and revokes sessions.
	if err := m.ChangePassword(ctx(), ac, "", "", ci); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("empty initial password = %v, want validation", err)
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
	loginSess, err := m.Login(ctx(), "local", "localpass1", ci)
	if err != nil {
		t.Fatalf("login with initial password: %v", err)
	}
	loginAc := authenticate(t, m, loginSess, ci)
	if err := m.ChangePassword(ctx(), loginAc, "wrong-current", "localpass2", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("wrong current change = %v, want unauthorized", err)
	}
	if err := m.ChangePassword(ctx(), loginAc, "localpass1", "localpass2", ci); err != nil {
		t.Fatalf("self password change: %v", err)
	}
	if _, err := m.Authenticate(ctx(), loginSess.AccessToken, loginSess.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("self change did not revoke session: %v", err)
	}

	// Clear password requires the current password and keeps the session.
	clearSess, err := m.Login(ctx(), "local", "localpass2", ci)
	if err != nil {
		t.Fatalf("login for clear: %v", err)
	}
	clearAc := authenticate(t, m, clearSess, ci)
	// From outside the home network it would lock itself out.
	if err := m.ClearPassword(ctx(), clearAc, "localpass2", ClientInfo{IP: "203.0.113.9"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("clear from the internet = %v", err)
	}
	if err := m.ClearPassword(ctx(), clearAc, "wrongp", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("clear with wrong current = %v, want unauthorized", err)
	}
	if err := m.ClearPassword(ctx(), clearAc, "localpass2", ci); err != nil {
		t.Fatalf("clear password: %v", err)
	}
	if acct, err := m.Authenticate(ctx(), clearSess.AccessToken, clearSess.DeviceID, ci); err != nil || acct.Account.HasPassword {
		t.Fatalf("session after clear = %+v, %v", acct.Account, err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE id = ? AND revoked_at = 0`, clearSess.FamilyID); n != 1 {
		t.Fatal("clear password revoked the current family")
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM auth_audit WHERE account_id = ? AND event = ?`, sess.Account.ID, AuditEventPasswordCleared); n == 0 {
		t.Fatal("password_cleared audit missing")
	}
	if err := m.ClearPassword(ctx(), clearAc, "", ci); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("clear already passwordless = %v, want conflict", err)
	}
	if _, entered, err := m.AutoEnter(ctx(), ci); err != nil || !entered {
		t.Fatalf("auto-enter after clear = entered %v err %v", entered, err)
	}

	// Clear is rejected once another account row exists.
	m2, _, _ := openTestManager(t, testPolicy())
	adminSess, err := m2.Setup(ctx(), "admin", "password123", ci)
	if err != nil {
		t.Fatalf("setup m2: %v", err)
	}
	adminAc := authenticate(t, m2, adminSess, ci)
	inviteAndAccept(t, m2, adminAc, "bob", "bobpass1", false, ci)
	if err := m2.ClearPassword(ctx(), adminAc, "password123", ci); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("clear with other users = %v, want conflict", err)
	} else if !strings.Contains(err.Error(), "remove all other users") {
		t.Fatalf("clear with other users error = %v", err)
	}
}

func TestCreateAccountActorPasswordAtomicAndSessionPreserved(t *testing.T) {
	m, _, _ := openTestManager(t, testPolicy())
	ci := testCI()
	sess, err := m.Setup(ctx(), "local", "", ci)
	if err != nil {
		t.Fatalf("passwordless setup: %v", err)
	}
	// A second actor family via auto-enter; the actor creates from this family.
	auto, entered, err := m.AutoEnter(ctx(), ci)
	if err != nil || !entered {
		t.Fatalf("auto-enter: entered %v err %v", entered, err)
	}
	actor := AuthContext{Account: auto.Account, FamilyID: auto.FamilyID}

	if _, err := m.CreateAccount(ctx(), actor, CreateAccountParams{Username: "bob", Password: "bobpass123"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("missing actor_password = %v, want validation", err)
	}
	if _, err := m.CreateAccount(ctx(), actor, CreateAccountParams{Username: "bob", Password: "bobpass123", ActorPassword: "short"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("short actor_password = %v, want validation", err)
	}
	bob, err := m.CreateAccount(ctx(), actor, CreateAccountParams{Username: "bob", Password: "bobpass123", ActorPassword: "localpass1"})
	if err != nil {
		t.Fatalf("create with actor_password: %v", err)
	}
	if !bob.Active || !bob.HasPassword || bob.IsAdmin {
		t.Fatalf("created bob = %+v", bob)
	}
	// Actor password set in the same transaction; current family preserved,
	// older actor family revoked.
	if _, err := m.Login(ctx(), "local", "localpass1", ci); err != nil {
		t.Fatalf("actor login with new password: %v", err)
	}
	if _, err := m.Authenticate(ctx(), auto.AccessToken, auto.DeviceID, ci); err != nil {
		t.Fatalf("actor current family revoked: %v", err)
	}
	if _, err := m.Authenticate(ctx(), sess.AccessToken, sess.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("actor other family not revoked: %v", err)
	}
	// Actor already has a password now: actor_password must be absent.
	nowAc := authenticate(t, m, auto, ci)
	if _, err := m.CreateAccount(ctx(), nowAc, CreateAccountParams{Username: "carol", Invite: true, ActorPassword: "whatever1"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("actor_password with passworded actor = %v, want validation", err)
	}
	// Password set during create is audited on the actor; account creation
	// records the flag.
	if n := dbCount(t, m, `SELECT COUNT(*) FROM auth_audit WHERE account_id = ? AND event = ?`, sess.Account.ID, AuditEventPasswordChanged); n != 1 {
		t.Fatalf("actor password_changed audit count = %d, want 1", n)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM auth_audit WHERE account_id = ? AND event = ? AND detail_json LIKE '%actor_password_set%'`, bob.ID, AuditEventAccountCreated); n != 1 {
		t.Fatalf("account_created actor_password_set audit count = %d, want 1", n)
	}

	// Invited creation also requires actor_password from a passwordless actor.
	m2, _, _ := openTestManager(t, testPolicy())
	s2, err := m2.Setup(ctx(), "local", "", ci)
	if err != nil {
		t.Fatalf("setup m2: %v", err)
	}
	ac2 := authenticate(t, m2, s2, ci)
	if _, err := m2.CreateAccount(ctx(), ac2, CreateAccountParams{Username: "carol", Invite: true}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invite create without actor_password = %v, want validation", err)
	}
	carol, err := m2.CreateAccount(ctx(), ac2, CreateAccountParams{Username: "carol", Invite: true, ActorPassword: "localpass1"})
	if err != nil {
		t.Fatalf("invite create with actor_password: %v", err)
	}
	if carol.Active || carol.HasPassword {
		t.Fatalf("invited carol should be inactive passwordless: %+v", carol)
	}
	if _, err := m2.CreateInvitation(ctx(), ac2, carol.ID); err != nil {
		t.Fatalf("invite carol after actor password set: %v", err)
	}

	// With no family id in the actor context, no actor family is revoked so
	// the actor stays signed in.
	m3, _, _ := openTestManager(t, testPolicy())
	s3, err := m3.Setup(ctx(), "local", "", ci)
	if err != nil {
		t.Fatalf("setup m3: %v", err)
	}
	if _, err := m3.CreateAccount(ctx(), AuthContext{Account: s3.Account}, CreateAccountParams{
		Username: "dave", Invite: true, ActorPassword: "localpass1",
	}); err != nil {
		t.Fatalf("create without family id: %v", err)
	}
	if n := dbCount(t, m3, `SELECT COUNT(*) FROM session_family WHERE account_id = ? AND revoked_at = 0`, s3.Account.ID); n != 1 {
		t.Fatalf("active families after create without family id = %d, want 1", n)
	}
}

func TestUpdateAccountLockoutGuards(t *testing.T) {
	m, _, _ := openTestManager(t, testPolicy())
	ci := testCI()
	adminSess := setupAdmin(t, m, ci)
	adminAc := authenticate(t, m, adminSess, ci)

	// Self role/active changes are rejected with a clear message.
	if _, err := m.UpdateAccount(ctx(), adminAc, adminSess.Account.ID, adminSess.Account.Revision, AccountPatch{IsAdmin: ptrBool(false)}); !apperr.Is(err, apperr.CodeConflict) || !strings.Contains(err.Error(), "another admin") {
		t.Fatalf("self demote = %v, want conflict mentioning another admin", err)
	}
	if _, err := m.UpdateAccount(ctx(), adminAc, adminSess.Account.ID, adminSess.Account.Revision, AccountPatch{Active: ptrBool(false)}); !apperr.Is(err, apperr.CodeConflict) || !strings.Contains(err.Error(), "another admin") {
		t.Fatalf("self deactivate = %v, want conflict mentioning another admin", err)
	}
	if err := m.DeleteAccount(ctx(), adminAc, adminSess.Account.ID, adminSess.Account.Revision); !apperr.Is(err, apperr.CodeConflict) || !strings.Contains(err.Error(), "another admin") {
		t.Fatalf("self delete = %v, want conflict mentioning another admin", err)
	}

	// Another active admin can demote the original admin.
	bobSess, bobID := inviteAndAccept(t, m, adminAc, "bob", "bobpass123", true, ci)
	bobAc := authenticate(t, m, bobSess, ci)
	demoted, err := m.UpdateAccount(ctx(), bobAc, adminSess.Account.ID, adminSess.Account.Revision, AccountPatch{IsAdmin: ptrBool(false)})
	if err != nil || demoted.IsAdmin {
		t.Fatalf("another admin demote original = %+v, %v", demoted, err)
	}
	// Now bob is the only active admin: bob cannot self-demote or self-delete.
	bobRev := dbInt(t, m, `SELECT revision FROM account WHERE id = ?`, bobID)
	if _, err := m.UpdateAccount(ctx(), bobAc, bobID, bobRev, AccountPatch{IsAdmin: ptrBool(false)}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("last admin self demote = %v, want conflict", err)
	}
	if err := m.DeleteAccount(ctx(), bobAc, bobID, bobRev); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("last admin self delete = %v, want conflict", err)
	}
	// Promoted another admin so bob can delete the former admin? Original is
	// now non-admin; bob can delete it.
	if err := m.DeleteAccount(ctx(), bobAc, adminSess.Account.ID, demoted.Revision); err != nil {
		t.Fatalf("delete other account: %v", err)
	}
	// Deleting other accounts returns to single derived mode with login.
	s, _ := m.Summary(ctx())
	if s.UserCount != 1 || s.Mode != ModeSingle || !s.LoginRequired || s.AutoLogin {
		t.Fatalf("summary after deleting other account = %+v", s)
	}

	// clear_password requires sole account, rejects password combination, and
	// keeps the sole account's session while auditing password_cleared.
	if _, err := m.UpdateAccount(ctx(), bobAc, bobID, bobRev, AccountPatch{ClearPassword: true, Password: ptrString("newpass123")}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("clear+password = %v, want validation", err)
	}
	// With another account row present clear_password conflicts.
	carol, err := m.CreateAccount(ctx(), bobAc, CreateAccountParams{Username: "carol", Invite: true})
	if err != nil {
		t.Fatalf("create carol: %v", err)
	}
	if _, err := m.UpdateAccount(ctx(), bobAc, bobID, bobRev, AccountPatch{ClearPassword: true}); !apperr.Is(err, apperr.CodeConflict) || !strings.Contains(err.Error(), "remove all other users before clearing the password") {
		t.Fatalf("clear with other users = %v, want conflict with remediation", err)
	}
	// Remove carol and clear the sole password.
	carolNow := carol
	if err := m.DeleteAccount(ctx(), bobAc, carolNow.ID, carolNow.Revision); err != nil {
		t.Fatalf("delete carol: %v", err)
	}
	bobRev = dbInt(t, m, `SELECT revision FROM account WHERE id = ?`, bobID)
	cleared, err := m.UpdateAccount(ctx(), bobAc, bobID, bobRev, AccountPatch{ClearPassword: true})
	if err != nil || cleared.HasPassword {
		t.Fatalf("clear sole password = %+v, %v", cleared, err)
	}
	if _, err := m.Authenticate(ctx(), bobSess.AccessToken, bobSess.DeviceID, ci); err != nil {
		t.Fatalf("sole account session did not survive clear: %v", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM auth_audit WHERE account_id = ? AND event = ?`, bobID, AuditEventPasswordCleared); n == 0 {
		t.Fatal("password_cleared audit missing")
	}
	if _, err := m.UpdateAccount(ctx(), bobAc, bobID, cleared.Revision, AccountPatch{ClearPassword: true}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("clear already passwordless = %v, want conflict", err)
	}
	s, _ = m.Summary(ctx())
	if s.UserCount != 1 || s.Mode != ModeSingle || s.LoginRequired || !s.AutoLogin {
		t.Fatalf("summary after clear = %+v", s)
	}
}

func TestDeleteAccountSelfAndLastAdminGuards(t *testing.T) {
	m, _, _ := openTestManager(t, testPolicy())
	ci := testCI()

	// Sole passworded admin cannot delete self; another admin can.
	adminSess := setupAdmin(t, m, ci)
	adminAc := authenticate(t, m, adminSess, ci)
	if err := m.DeleteAccount(ctx(), adminAc, adminSess.Account.ID, adminSess.Account.Revision); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("sole admin self delete = %v, want conflict", err)
	}
	bob, err := m.CreateAccount(ctx(), adminAc, CreateAccountParams{Username: "bob", Password: "bobpass123", IsAdmin: true})
	if err != nil {
		t.Fatalf("create bob admin: %v", err)
	}
	bobSess, err := m.Login(ctx(), "bob", "bobpass123", ci)
	if err != nil {
		t.Fatalf("login bob: %v", err)
	}
	bobAc := authenticate(t, m, bobSess, ci)
	if err := m.DeleteAccount(ctx(), bobAc, adminSess.Account.ID, adminSess.Account.Revision); err != nil {
		t.Fatalf("another admin delete original: %v", err)
	}
	// Deleting the other admin leaves bob sole; bob cannot delete self.
	if err := m.DeleteAccount(ctx(), bobAc, bob.ID, bob.Revision); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("self delete after sole = %v, want conflict", err)
	}
	s, _ := m.Summary(ctx())
	if s.UserCount != 1 || s.Mode != ModeSingle || !s.LoginRequired {
		t.Fatalf("summary after delete = %+v", s)
	}
}

func TestActivationRequiresPasswordWhenMultipleAccounts(t *testing.T) {
	m, _, _ := openTestManager(t, testPolicy())
	ci := testCI()
	adminSess := setupAdmin(t, m, ci)
	adminAc := authenticate(t, m, adminSess, ci)
	bob, err := m.CreateAccount(ctx(), adminAc, CreateAccountParams{Username: "bob", Invite: true})
	if err != nil {
		t.Fatalf("create bob: %v", err)
	}
	if _, err := m.UpdateAccount(ctx(), adminAc, bob.ID, bob.Revision, AccountPatch{Active: ptrBool(true)}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("activate passwordless invited account = %v, want conflict", err)
	}
	withPass, err := m.UpdateAccount(ctx(), adminAc, bob.ID, bob.Revision, AccountPatch{Password: ptrString("bobpass123")})
	if err != nil {
		t.Fatalf("set invited password: %v", err)
	}
	active, err := m.UpdateAccount(ctx(), adminAc, bob.ID, withPass.Revision, AccountPatch{Active: ptrBool(true)})
	if err != nil || !active.Active {
		t.Fatalf("activate passworded account = %+v, %v", active, err)
	}
}

func TestMayViewProviderText(t *testing.T) {
	m, _, _ := openTestManager(t, testPolicy())
	sess, err := m.Setup(ctx(), "local", "", testCI())
	if err != nil {
		t.Fatal(err)
	}
	if !m.MayViewProviderText(ctx(), sess.Account.ID) {
		t.Fatal("the sole account cannot read provider text")
	}
	bob, err := m.CreateAccount(ctx(), AuthContext{Account: sess.Account, FamilyID: sess.FamilyID},
		CreateAccountParams{Username: "bob", Password: "bobpass123", ActorPassword: "localpass1"})
	if err != nil {
		t.Fatal(err)
	}
	if !m.MayViewProviderText(ctx(), sess.Account.ID) {
		t.Fatal("an admin of a shared install cannot read provider text")
	}
	if m.MayViewProviderText(ctx(), bob.ID) || m.MayViewProviderText(ctx(), "missing") {
		t.Fatal("a non-admin or unknown account can read provider text")
	}
}
