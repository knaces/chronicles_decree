package auth

import "testing"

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
