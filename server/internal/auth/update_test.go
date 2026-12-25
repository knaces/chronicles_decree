package auth

import (
	"testing"
	"time"

	"chronicles-decree/server/internal/storage"
)

func TestEndSessionsOnUpdate(t *testing.T) {
	m, _, _ := openTestManager(t, testPolicy())
	ci := testCI()
	run := func(build string, want bool) {
		t.Helper()
		if ended, err := m.EndSessionsOnUpdate(ctx(), build); err != nil || ended != want {
			t.Fatalf("build %q: ended %v err %v, want %v", build, ended, err, want)
		}
	}
	run("a", true)
	sess, err := m.Setup(ctx(), "local", "", ci)
	if err != nil {
		t.Fatal(err)
	}
	valid := func() bool {
		_, _, err := m.ResolveSession(ctx(), sess.AccessToken, sess.DeviceID, ci)
		return err == nil
	}

	run("a", false)
	if !valid() {
		t.Fatal("a restart of the same build ended the session")
	}
	run("b", true)
	if valid() {
		t.Fatal("the session outlived an update")
	}
	if _, err := m.Refresh(ctx(), sess.RefreshToken, sess.DeviceID, ci); err == nil {
		t.Fatal("an ended session was refreshed")
	}
	if _, entered, err := m.AutoEnter(ctx(), ci); err != nil || !entered {
		t.Fatalf("sign-in after an update: entered %v err %v", entered, err)
	}
	run("b", false)
	run("a", true)
}

// Ending sessions without recording the build would repeat at every start.
func TestEndSessionsOnUpdateNeedsItsRecord(t *testing.T) {
	m, _, _ := openTestManager(t, testPolicy())
	sess, err := m.Setup(ctx(), "local", "", testCI())
	if err != nil {
		t.Fatal(err)
	}
	if err := m.db.Write(ctx(), func(tx storage.Tx) error {
		_, err := tx.Exec(ctx(), `CREATE TRIGGER full BEFORE INSERT ON auth_audit BEGIN SELECT RAISE(ABORT, 'full'); END`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if ended, err := m.EndSessionsOnUpdate(ctx(), "a"); err == nil || ended {
		t.Fatalf("ended %v err %v, want a failure", ended, err)
	}
	if _, _, err := m.ResolveSession(ctx(), sess.AccessToken, sess.DeviceID, testCI()); err != nil {
		t.Fatalf("the failed update ended the session: %v", err)
	}
}

func TestSignInPrunesOldRows(t *testing.T) {
	m, _, clock := openTestManager(t, testPolicy())
	if _, err := m.EndSessionsOnUpdate(ctx(), "a"); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Setup(ctx(), "local", "", testCI()); err != nil {
		t.Fatal(err)
	}
	clock.Advance(auditRetention + time.Hour)
	if _, entered, err := m.AutoEnter(ctx(), testCI()); err != nil || !entered {
		t.Fatalf("entered %v err %v", entered, err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM session_family`); n != 1 {
		t.Errorf("%d sessions, want only the new one", n)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM auth_audit`); n != 2 {
		t.Errorf("%d audit events, want the build record and the new sign-in", n)
	}
	if ended, err := m.EndSessionsOnUpdate(ctx(), "a"); err != nil || ended {
		t.Errorf("the build record was lost: ended %v err %v", ended, err)
	}
}
