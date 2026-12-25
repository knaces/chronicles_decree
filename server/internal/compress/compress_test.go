package compress

import (
	"context"
	"encoding/hex"
	"errors"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

var baseTime = time.Date(2026, 3, 4, 5, 6, 7, 890_000_000, time.UTC)

func openChatDB(t *testing.T) *storage.DB {
	t.Helper()
	db, err := storage.Open(context.Background(), filepath.Join(t.TempDir(), "chat.db"), storage.Chat)
	if err != nil {
		t.Fatalf("open chat db: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func openBareDB(t *testing.T) *storage.DB {
	t.Helper()
	db, err := storage.Open(context.Background(), filepath.Join(t.TempDir(), "bare.db"), storage.System)
	if err != nil {
		t.Fatalf("open bare db: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func newContractDB(t *testing.T) *storage.DB {
	t.Helper()
	return openChatDB(t)
}

func insertRow(t *testing.T, db *storage.DB, id string, position int, role, text string) {
	t.Helper()
	if err := db.Write(context.Background(), func(tx storage.Tx) error {
		_, err := tx.Exec(context.Background(),
			`INSERT INTO chat_row (id, position, role, text, created_at, updated_at) VALUES (?, ?, ?, ?, 11, 22)`,
			id, position, role, text)
		return err
	}); err != nil {
		t.Fatalf("insert row %s: %v", id, err)
	}
}

func setCompressed(t *testing.T, db *storage.DB, id, text string, at int64, model string) {
	t.Helper()
	if err := db.Write(context.Background(), func(tx storage.Tx) error {
		_, err := tx.Exec(context.Background(),
			`UPDATE chat_row SET compressed_text = ?, compressed_at = ?, compressed_model = ? WHERE id = ?`,
			text, at, model, id)
		return err
	}); err != nil {
		t.Fatalf("set compressed %s: %v", id, err)
	}
}

func putLeaseRow(t *testing.T, db *storage.DB, lease Lease) {
	t.Helper()
	if err := db.Write(context.Background(), func(tx storage.Tx) error {
		_, err := tx.Exec(context.Background(),
			`INSERT INTO compression_lease (turn_id, owner, token, granted_at, expires_at)
			 VALUES (?, ?, ?, ?, ?)`,
			lease.TurnID, lease.Owner, lease.Token, lease.GrantedAt, lease.ExpiresAt)
		return err
	}); err != nil {
		t.Fatalf("put lease %s: %v", lease.TurnID, err)
	}
}

type rowState struct {
	id              string
	position        int
	role            string
	text            string
	summary         string
	compressedText  string
	compressedAt    int64
	compressedModel string
	createdAt       int64
	updatedAt       int64
	revision        int64
}

func getRow(t *testing.T, db *storage.DB, id string) (rowState, bool) {
	t.Helper()
	var s rowState
	err := db.Read(context.Background(), func(tx storage.Tx) error {
		return tx.QueryRow(context.Background(),
			`SELECT id, position, role, text, summary, compressed_text, compressed_at,
			        compressed_model, created_at, updated_at, revision
			 FROM chat_row WHERE id = ?`, id).
			Scan(&s.id, &s.position, &s.role, &s.text, &s.summary, &s.compressedText,
				&s.compressedAt, &s.compressedModel, &s.createdAt, &s.updatedAt, &s.revision)
	})
	if err != nil {
		if errors.Is(err, storage.ErrNoRows) {
			return rowState{}, false
		}
		t.Fatalf("get row %s: %v", id, err)
	}
	return s, true
}

func getLeaseRow(t *testing.T, db *storage.DB, turnID string) (Lease, bool) {
	t.Helper()
	var lease Lease
	err := db.Read(context.Background(), func(tx storage.Tx) error {
		return tx.QueryRow(context.Background(),
			`SELECT turn_id, owner, token, granted_at, expires_at FROM compression_lease WHERE turn_id = ?`, turnID).
			Scan(&lease.TurnID, &lease.Owner, &lease.Token, &lease.GrantedAt, &lease.ExpiresAt)
	})
	if err != nil {
		if errors.Is(err, storage.ErrNoRows) {
			return Lease{}, false
		}
		t.Fatalf("get lease %s: %v", turnID, err)
	}
	return lease, true
}

func ids(rows []Candidate) string {
	parts := make([]string, len(rows))
	for i, row := range rows {
		parts[i] = row.TurnID
	}
	return strings.Join(parts, ",")
}

func TestProfileNormalize(t *testing.T) {
	cases := []struct{ in, want string }{
		{"off", ProfileOff},
		{"light", ProfileLight},
		{"balanced", ProfileBalanced},
		{"strong", ProfileStrong},
		{"custom", ProfileCustom},
		{" Light ", ProfileLight},
		{"BALANCED", ProfileBalanced},
		{"Strong", ProfileStrong},
		{" Custom ", ProfileCustom},
		{"OFF", ProfileOff},
		{"", ProfileBalanced},
		{"  ", ProfileBalanced},
		{"unknown", ProfileBalanced},
		{"high", ProfileBalanced},
		{"middle", ProfileBalanced},
		{"low", ProfileBalanced},
		{" HIGH ", ProfileBalanced},
	}
	for _, tc := range cases {
		if got := NormalizeProfile(tc.in); got != tc.want {
			t.Errorf("NormalizeProfile(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestRateFor(t *testing.T) {
	cases := []struct {
		profile string
		custom  float64
		want    float64
	}{
		{ProfileOff, 0.5, 0},
		{ProfileOff, 2, 0},
		{ProfileLight, 0, 0.8},
		{ProfileBalanced, 0.2, 0.65},
		{ProfileStrong, 0.2, 0.5},
		{ProfileCustom, 0.42, 0.42},
		{ProfileCustom, 1, 1},
		{ProfileCustom, 0, 0.65},
		{ProfileCustom, -0.2, 0.65},
		{ProfileCustom, 1.01, 0.65},
		{"", 0.3, 0.65},
		{"unknown", 0.3, 0.65},
		{"high", 0.4, 0.65},
		{"middle", 0.4, 0.65},
		{"low", 0.4, 0.65},
		{" Custom ", 0.35, 0.35},
		{" off ", 0.4, 0},
	}
	for _, tc := range cases {
		if got := RateFor(tc.profile, tc.custom); got != tc.want {
			t.Errorf("RateFor(%q, %v) = %v, want %v", tc.profile, tc.custom, got, tc.want)
		}
	}
}

func TestAcquireCreatesLease(t *testing.T) {
	ctx := context.Background()
	db := newContractDB(t)
	insertRow(t, db, "turn-1", 0, "assistant", "text one")
	insertRow(t, db, "turn-2", 1, "assistant", "text two")
	now := baseTime
	nowMs := now.UnixMilli()
	lease, err := Acquire(ctx, db, "turn-1", "worker-a", 30*time.Second, now)
	if err != nil {
		t.Fatalf("Acquire: %v", err)
	}
	if lease.TurnID != "turn-1" || lease.Owner != "worker-a" {
		t.Fatalf("lease identity = %+v", lease)
	}
	if lease.GrantedAt != nowMs || lease.ExpiresAt != nowMs+30_000 {
		t.Fatalf("lease times = %d/%d, want %d/%d", lease.GrantedAt, lease.ExpiresAt, nowMs, nowMs+30_000)
	}
	raw, err := hex.DecodeString(lease.Token)
	if err != nil || len(raw) != 16 {
		t.Fatalf("token %q not 16 random bytes hex: %v (len %d)", lease.Token, err, len(raw))
	}
	stored, ok := getLeaseRow(t, db, "turn-1")
	if !ok || stored != lease {
		t.Fatalf("stored lease = %+v, %v; want %+v", stored, ok, lease)
	}
	other, err := Acquire(ctx, db, "turn-2", "worker-a", 30*time.Second, now)
	if err != nil {
		t.Fatalf("Acquire second turn: %v", err)
	}
	if other.Token == lease.Token {
		t.Fatal("distinct turns reused a token")
	}
}

func TestAcquireSameOwnerRefresh(t *testing.T) {
	ctx := context.Background()
	db := newContractDB(t)
	insertRow(t, db, "turn-1", 0, "assistant", "text one")
	first, err := Acquire(ctx, db, "turn-1", "worker-a", 10*time.Second, baseTime)
	if err != nil {
		t.Fatalf("first Acquire: %v", err)
	}
	later := baseTime.Add(5 * time.Second)
	second, err := Acquire(ctx, db, "turn-1", "worker-a", 20*time.Second, later)
	if err != nil {
		t.Fatalf("refresh Acquire: %v", err)
	}
	if second.Token == first.Token {
		t.Fatal("refresh kept the old token, want a fresh token")
	}
	if second.Owner != "worker-a" || second.TurnID != "turn-1" {
		t.Fatalf("refreshed lease identity = %+v", second)
	}
	if second.GrantedAt != later.UnixMilli() {
		t.Fatalf("GrantedAt = %d, want %d", second.GrantedAt, later.UnixMilli())
	}
	wantExpiry := later.UnixMilli() + 20_000
	if second.ExpiresAt != wantExpiry || second.ExpiresAt <= first.ExpiresAt {
		t.Fatalf("ExpiresAt = %d, want %d (> %d)", second.ExpiresAt, wantExpiry, first.ExpiresAt)
	}
	stored, ok := getLeaseRow(t, db, "turn-1")
	if !ok || stored != second {
		t.Fatalf("stored lease = %+v, %v; want %+v", stored, ok, second)
	}
}

func TestAcquireConflictOtherOwner(t *testing.T) {
	ctx := context.Background()
	db := newContractDB(t)
	insertRow(t, db, "turn-1", 0, "assistant", "text one")
	first, err := Acquire(ctx, db, "turn-1", "worker-a", 10*time.Second, baseTime)
	if err != nil {
		t.Fatalf("Acquire first: %v", err)
	}
	_, err = Acquire(ctx, db, "turn-1", "worker-b", 10*time.Second, baseTime.Add(5*time.Second))
	if !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("Acquire other owner err = %v, want conflict", err)
	}
	ae, ok := apperr.From(err)
	if !ok {
		t.Fatalf("conflict is not apperr: %v", err)
	}
	current, ok := ae.Details["current"].(Lease)
	if !ok || current != first {
		t.Fatalf("conflict current detail = %#v, want %+v", ae.Details["current"], first)
	}
	stored, found := getLeaseRow(t, db, "turn-1")
	if !found || stored != first {
		t.Fatalf("lease changed on conflict: %+v, %v", stored, found)
	}
}

func TestAcquireExpired(t *testing.T) {
	ctx := context.Background()
	db := newContractDB(t)
	insertRow(t, db, "turn-1", 0, "assistant", "text one")
	first, err := Acquire(ctx, db, "turn-1", "worker-a", 10*time.Second, baseTime)
	if err != nil {
		t.Fatalf("Acquire first: %v", err)
	}
	// expires_at == now is no longer active.
	atExpiry := baseTime.Add(10 * time.Second)
	second, err := Acquire(ctx, db, "turn-1", "worker-b", 5*time.Second, atExpiry)
	if err != nil {
		t.Fatalf("Acquire at expiry: %v", err)
	}
	if second.Owner != "worker-b" || second.Token == first.Token {
		t.Fatalf("expired lease takeover = %+v (old %+v)", second, first)
	}
	// Same owner after expiry gets a fresh grant and token.
	afterExpiry := atExpiry.Add(6 * time.Second)
	third, err := Acquire(ctx, db, "turn-1", "worker-b", 5*time.Second, afterExpiry)
	if err != nil {
		t.Fatalf("Acquire same owner after expiry: %v", err)
	}
	if third.Token == second.Token || third.ExpiresAt != afterExpiry.UnixMilli()+5000 {
		t.Fatalf("post-expiry same owner lease = %+v", third)
	}
	stored, ok := getLeaseRow(t, db, "turn-1")
	if !ok || stored != third {
		t.Fatalf("stored lease = %+v, %v; want %+v", stored, ok, third)
	}
}

func TestAcquireValidation(t *testing.T) {
	ctx := context.Background()
	db := newContractDB(t)
	cases := []struct {
		name          string
		turnID, owner string
		ttl           time.Duration
	}{
		{"empty turn", "", "owner", time.Second},
		{"blank turn", "  ", "owner", time.Second},
		{"empty owner", "turn", "", time.Second},
		{"blank owner", "turn", "  ", time.Second},
		{"zero ttl", "turn", "owner", 0},
		{"negative ttl", "turn", "owner", -time.Second},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := Acquire(ctx, db, tc.turnID, tc.owner, tc.ttl, baseTime)
			if !apperr.Is(err, apperr.CodeValidation) {
				t.Fatalf("Acquire err = %v, want validation", err)
			}
		})
	}
}

func TestAcquireRequiresCommittedRow(t *testing.T) {
	ctx := context.Background()
	db := newContractDB(t)
	_, err := Acquire(ctx, db, "missing-turn", "worker-a", 10*time.Second, baseTime)
	if !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Acquire missing row err = %v, want not_found", err)
	}
	ae, _ := apperr.From(err)
	if ae.Message != "turn not found" {
		t.Fatalf("Acquire missing row message = %q, want %q", ae.Message, "turn not found")
	}
	if _, ok := getLeaseRow(t, db, "missing-turn"); ok {
		t.Fatal("Acquire created a lease for a missing row")
	}

	// An orphan lease row does not satisfy row existence.
	putLeaseRow(t, db, Lease{TurnID: "orphan", Owner: "owner", Token: "tok", GrantedAt: 1, ExpiresAt: baseTime.UnixMilli() + 100000})
	if _, err := Acquire(ctx, db, "orphan", "worker-a", time.Second, baseTime); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Acquire orphan lease err = %v, want not_found", err)
	}
	if lease, ok := getLeaseRow(t, db, "orphan"); !ok || lease.Token != "tok" {
		t.Fatalf("orphan lease changed on missing-row acquire: %+v, %v", lease, ok)
	}

	// Refresh also requires the committed row to still exist.
	insertRow(t, db, "r1", 0, "assistant", "text")
	if _, err := Acquire(ctx, db, "r1", "worker-a", time.Second, baseTime); err != nil {
		t.Fatalf("Acquire committed row: %v", err)
	}
	if err := db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `DELETE FROM chat_row WHERE id = 'r1'`)
		return err
	}); err != nil {
		t.Fatalf("delete row: %v", err)
	}
	if _, err := Acquire(ctx, db, "r1", "worker-a", time.Second, baseTime); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("refresh after row deletion err = %v, want not_found", err)
	}
}

func TestRelease(t *testing.T) {
	ctx := context.Background()
	db := newContractDB(t)
	insertRow(t, db, "turn-1", 0, "assistant", "text one")
	lease, err := Acquire(ctx, db, "turn-1", "worker-a", 10*time.Second, baseTime)
	if err != nil {
		t.Fatalf("Acquire: %v", err)
	}
	if err := Release(ctx, db, "turn-1", "wrong-token"); err != nil {
		t.Fatalf("Release wrong token: %v", err)
	}
	if _, ok := getLeaseRow(t, db, "turn-1"); !ok {
		t.Fatal("lease deleted by wrong token")
	}
	if err := Release(ctx, db, "turn-2", lease.Token); err != nil {
		t.Fatalf("Release missing lease: %v", err)
	}
	if err := Release(ctx, db, "turn-1", lease.Token); err != nil {
		t.Fatalf("Release matching token: %v", err)
	}
	if _, ok := getLeaseRow(t, db, "turn-1"); ok {
		t.Fatal("lease still present after matching release")
	}
	if err := Release(ctx, db, "turn-1", lease.Token); err != nil {
		t.Fatalf("Release idempotent retry: %v", err)
	}
	if err := Release(ctx, db, "  ", lease.Token); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Release empty turn err = %v, want validation", err)
	}
}

func TestWriteCompressedSuccess(t *testing.T) {
	ctx := context.Background()
	db := newContractDB(t)
	insertRow(t, db, "r1", 0, "assistant", "original text")
	now := baseTime
	nowMs := now.UnixMilli()
	written, err := WriteCompressed(ctx, db, "r1", "original text", "short text", "", "model-x", now)
	if err != nil {
		t.Fatalf("WriteCompressed: %v", err)
	}
	if !written {
		t.Fatal("WriteCompressed wrote=false, want true")
	}
	row, ok := getRow(t, db, "r1")
	if !ok {
		t.Fatal("row missing")
	}
	if row.compressedText != "short text" || row.compressedAt != nowMs || row.compressedModel != "model-x" {
		t.Fatalf("compressed fields = %+v", row)
	}
	if row.text != "original text" || row.summary != "" {
		t.Fatalf("source/summary changed: %+v", row)
	}
	if row.revision != 2 || row.updatedAt != nowMs || row.createdAt != 11 {
		t.Fatalf("revision/timestamps = %+v", row)
	}
}

func TestWriteCompressedStaleSource(t *testing.T) {
	ctx := context.Background()
	db := newContractDB(t)
	insertRow(t, db, "r1", 0, "assistant", "current text")
	written, err := WriteCompressed(ctx, db, "r1", "stale text", "short", "", "m", baseTime)
	if err != nil || written {
		t.Fatalf("WriteCompressed stale source = %v, %v; want false, nil", written, err)
	}
	row, _ := getRow(t, db, "r1")
	if row.compressedText != "" || row.compressedAt != 0 || row.compressedModel != "" || row.revision != 1 || row.updatedAt != 22 {
		t.Fatalf("stale write mutated row: %+v", row)
	}
}

func TestWriteCompressedAlreadyCompressed(t *testing.T) {
	ctx := context.Background()
	db := newContractDB(t)
	insertRow(t, db, "r1", 0, "assistant", "current text")
	setCompressed(t, db, "r1", "prior", 333, "old-model")
	lease, err := Acquire(ctx, db, "r1", "worker-a", 10*time.Second, baseTime)
	if err != nil {
		t.Fatalf("Acquire: %v", err)
	}
	written, err := WriteCompressed(ctx, db, "r1", "current text", "new", lease.Token, "m", baseTime)
	if err != nil || written {
		t.Fatalf("WriteCompressed already compressed = %v, %v; want false, nil", written, err)
	}
	row, _ := getRow(t, db, "r1")
	if row.compressedText != "prior" || row.compressedAt != 333 || row.compressedModel != "old-model" || row.revision != 1 {
		t.Fatalf("already-compressed row changed: %+v", row)
	}
}

func TestWriteCompressedLeaseRules(t *testing.T) {
	ctx := context.Background()
	db := newContractDB(t)
	insertRow(t, db, "r1", 0, "assistant", "source one")
	lease, err := Acquire(ctx, db, "r1", "worker-a", 10*time.Second, baseTime)
	if err != nil {
		t.Fatalf("Acquire: %v", err)
	}

	cases := []struct{ name, token string }{
		{"empty token", ""},
		{"wrong token", "deadbeef"},
	}
	for _, tc := range cases {
		written, err := WriteCompressed(ctx, db, "r1", "source one", "short", tc.token, "m", baseTime)
		if err != nil || written {
			t.Fatalf("%s: WriteCompressed = %v, %v; want false, nil", tc.name, written, err)
		}
	}
	row, _ := getRow(t, db, "r1")
	if row.compressedText != "" || row.revision != 1 {
		t.Fatalf("rejected lease writes mutated row: %+v", row)
	}

	// Lease match but source is stale -> no-op.
	written, err := WriteCompressed(ctx, db, "r1", "stale", "short", lease.Token, "m", baseTime)
	if err != nil || written {
		t.Fatalf("stale source with lease = %v, %v; want false, nil", written, err)
	}

	written, err = WriteCompressed(ctx, db, "r1", "source one", "short", lease.Token, "m", baseTime)
	if err != nil || !written {
		t.Fatalf("matching lease write = %v, %v; want true, nil", written, err)
	}
	row, _ = getRow(t, db, "r1")
	if row.compressedText != "short" || row.compressedModel != "m" || row.revision != 2 {
		t.Fatalf("lease write row = %+v", row)
	}
	if stored, ok := getLeaseRow(t, db, "r1"); !ok || stored != lease {
		t.Fatalf("write altered lease: %+v, %v", stored, ok)
	}

	// No lease: non-empty token is rejected, empty token accepted.
	insertRow(t, db, "r2", 1, "assistant", "source two")
	written, err = WriteCompressed(ctx, db, "r2", "source two", "short", "some-token", "m", baseTime)
	if err != nil || written {
		t.Fatalf("unleased write with token = %v, %v; want false, nil", written, err)
	}
	written, err = WriteCompressed(ctx, db, "r2", "source two", "short", "", "m", baseTime)
	if err != nil || !written {
		t.Fatalf("unleased write without token = %v, %v; want true, nil", written, err)
	}

	// Expired lease: non-empty token rejected, empty token accepted.
	insertRow(t, db, "r3", 2, "assistant", "source three")
	expired, err := Acquire(ctx, db, "r3", "worker-a", 10*time.Second, baseTime)
	if err != nil {
		t.Fatalf("Acquire r3: %v", err)
	}
	afterExpiry := baseTime.Add(10 * time.Second)
	written, err = WriteCompressed(ctx, db, "r3", "source three", "short", expired.Token, "m", afterExpiry)
	if err != nil || written {
		t.Fatalf("expired lease with old token = %v, %v; want false, nil", written, err)
	}
	written, err = WriteCompressed(ctx, db, "r3", "source three", "short", "", "m", afterExpiry)
	if err != nil || !written {
		t.Fatalf("expired lease without token = %v, %v; want true, nil", written, err)
	}
}

func TestWriteCompressedMissingTurn(t *testing.T) {
	ctx := context.Background()
	db := newContractDB(t)
	written, err := WriteCompressed(ctx, db, "missing", "source", "short", "", "m", baseTime)
	if written || !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("WriteCompressed missing = %v, %v; want false, not_found", written, err)
	}
}

func TestWriteCompressedValidation(t *testing.T) {
	ctx := context.Background()
	db := newContractDB(t)
	insertRow(t, db, "r1", 0, "assistant", "source")
	for _, text := range []string{"", "   ", "\n\t "} {
		written, err := WriteCompressed(ctx, db, "r1", "source", text, "", "m", baseTime)
		if written || !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("WriteCompressed text %q = %v, %v; want false, validation", text, written, err)
		}
	}
	row, _ := getRow(t, db, "r1")
	if row.compressedText != "" || row.revision != 1 {
		t.Fatalf("validation mutated row: %+v", row)
	}
}

func TestClearCompressed(t *testing.T) {
	ctx := context.Background()
	db := newContractDB(t)
	insertRow(t, db, "r1", 0, "assistant", "source one")
	lease, err := Acquire(ctx, db, "r1", "worker-a", 10*time.Second, baseTime)
	if err != nil {
		t.Fatalf("Acquire: %v", err)
	}
	written, err := WriteCompressed(ctx, db, "r1", "source one", "short", lease.Token, "m", baseTime)
	if err != nil || !written {
		t.Fatalf("setup WriteCompressed = %v, %v", written, err)
	}
	before, _ := getRow(t, db, "r1")

	clearAt := baseTime.Add(time.Minute)
	if changed, err := ClearCompressed(ctx, db, "r1", clearAt); err != nil || !changed {
		t.Fatalf("ClearCompressed = %v, %v; want true, nil", changed, err)
	}
	after, ok := getRow(t, db, "r1")
	if !ok {
		t.Fatal("row missing after clear")
	}
	if after.compressedText != "" || after.compressedAt != 0 || after.compressedModel != "" {
		t.Fatalf("compressed fields not cleared: %+v", after)
	}
	if after.text != "source one" || after.summary != "" {
		t.Fatalf("non-compression fields changed: %+v", after)
	}
	if after.revision != before.revision+1 || after.updatedAt != clearAt.UnixMilli() {
		t.Fatalf("revision/updatedAt = %+v (before %+v)", after, before)
	}
	if _, found := getLeaseRow(t, db, "r1"); found {
		t.Fatal("lease not revoked by ClearCompressed")
	}

	// Idempotent retry and absent rows/leases are no-ops.
	if changed, err := ClearCompressed(ctx, db, "r1", clearAt.Add(time.Second)); err != nil || changed {
		t.Fatalf("ClearCompressed retry = %v, %v; want false, nil", changed, err)
	}
	if changed, err := ClearCompressed(ctx, db, "missing", clearAt); err != nil || changed {
		t.Fatalf("ClearCompressed missing turn = %v, %v; want false, nil", changed, err)
	}
	if _, ok := getRow(t, db, "missing"); ok {
		t.Fatal("ClearCompressed created a row")
	}

	// Empty compressed row with no lease is a no-op (no revision bump); an
	// orphan lease on it is revoked and reports changed.
	insertRow(t, db, "empty-row", 1, "assistant", "empty state")
	beforeEmpty, _ := getRow(t, db, "empty-row")
	if changed, err := ClearCompressed(ctx, db, "empty-row", clearAt); err != nil || changed {
		t.Fatalf("ClearCompressed empty row = %v, %v; want false, nil", changed, err)
	}
	afterEmpty, _ := getRow(t, db, "empty-row")
	if afterEmpty != beforeEmpty {
		t.Fatalf("empty row clear mutated row: %+v, want %+v", afterEmpty, beforeEmpty)
	}
	putLeaseRow(t, db, Lease{TurnID: "empty-row", Owner: "o", Token: "t", GrantedAt: 1, ExpiresAt: 2})
	if changed, err := ClearCompressed(ctx, db, "empty-row", clearAt); err != nil || !changed {
		t.Fatalf("ClearCompressed empty row lease = %v, %v; want true, nil", changed, err)
	}
	if _, found := getLeaseRow(t, db, "empty-row"); found {
		t.Fatal("lease on empty row not revoked")
	}
	if after, _ := getRow(t, db, "empty-row"); after.revision != beforeEmpty.revision {
		t.Fatalf("lease-only clear bumped empty row revision: %+v", after)
	}

	putLeaseRow(t, db, Lease{TurnID: "orphan", Owner: "o", Token: "t", GrantedAt: 1, ExpiresAt: 2})
	if changed, err := ClearCompressed(ctx, db, "orphan", clearAt); err != nil || !changed {
		t.Fatalf("ClearCompressed lease-only turn = %v, %v; want true, nil", changed, err)
	}
	if _, found := getLeaseRow(t, db, "orphan"); found {
		t.Fatal("orphan lease not revoked by ClearCompressed")
	}
}

func TestClearCompressedTxCommitAndRollback(t *testing.T) {
	ctx := context.Background()
	db := newContractDB(t)

	insertRow(t, db, "r1", 0, "assistant", "source one")
	setCompressed(t, db, "r1", "short", 111, "old-model")
	putLeaseRow(t, db, Lease{TurnID: "r1", Owner: "worker-a", Token: "tok-1", GrantedAt: 1, ExpiresAt: 2})
	before, _ := getRow(t, db, "r1")
	clearAt := baseTime

	var insideCompressedText, insideCompressedModel string
	var insideCompressedAt int64
	var insideLeases int
	var insideChanged bool
	if err := db.Write(ctx, func(tx storage.Tx) error {
		var cerr error
		insideChanged, cerr = ClearCompressedTx(ctx, tx, "r1", clearAt)
		if cerr != nil {
			return cerr
		}
		if err := tx.QueryRow(ctx,
			`SELECT compressed_text, compressed_at, compressed_model FROM chat_row WHERE id = ?`, "r1").
			Scan(&insideCompressedText, &insideCompressedAt, &insideCompressedModel); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `SELECT COUNT(*) FROM compression_lease WHERE turn_id = ?`, "r1").Scan(&insideLeases)
	}); err != nil {
		t.Fatalf("caller tx clear: %v", err)
	}
	if !insideChanged {
		t.Fatal("ClearCompressedTx inside tx changed = false, want true")
	}
	if insideCompressedText != "" || insideCompressedAt != 0 || insideCompressedModel != "" {
		t.Fatalf("row not cleared inside caller tx: %q/%d/%q", insideCompressedText, insideCompressedAt, insideCompressedModel)
	}
	if insideLeases != 0 {
		t.Fatalf("lease not revoked inside caller tx: %d", insideLeases)
	}
	after, _ := getRow(t, db, "r1")
	if after.compressedText != "" || after.compressedAt != 0 || after.compressedModel != "" {
		t.Fatalf("post-commit row = %+v", after)
	}
	if after.revision != before.revision+1 || after.updatedAt != clearAt.UnixMilli() {
		t.Fatalf("post-commit revision/updatedAt = %+v", after)
	}
	if _, ok := getLeaseRow(t, db, "r1"); ok {
		t.Fatal("lease still present after commit")
	}

	// Absent row/lease is a no-op inside a caller tx.
	var absentChanged bool
	if err := db.Write(ctx, func(tx storage.Tx) error {
		var cerr error
		absentChanged, cerr = ClearCompressedTx(ctx, tx, "missing", clearAt)
		return cerr
	}); err != nil {
		t.Fatalf("ClearCompressedTx absent: %v", err)
	}
	if absentChanged {
		t.Fatal("ClearCompressedTx absent changed = true, want false")
	}

	// Rollback restores row and lease.
	insertRow(t, db, "r2", 1, "assistant", "source two")
	setCompressed(t, db, "r2", "kept", 222, "old")
	putLeaseRow(t, db, Lease{TurnID: "r2", Owner: "worker-b", Token: "tok-2", GrantedAt: 3, ExpiresAt: 4})
	beforeRollback, _ := getRow(t, db, "r2")
	sentinel := errors.New("rollback probe")
	err := db.Write(ctx, func(tx storage.Tx) error {
		if _, cerr := ClearCompressedTx(ctx, tx, "r2", clearAt); cerr != nil {
			return cerr
		}
		return sentinel
	})
	if !errors.Is(err, sentinel) {
		t.Fatalf("rollback tx err = %v, want sentinel", err)
	}
	rolled, _ := getRow(t, db, "r2")
	if rolled != beforeRollback {
		t.Fatalf("rollback changed row: %+v, want %+v", rolled, beforeRollback)
	}
	if lease, ok := getLeaseRow(t, db, "r2"); !ok || lease.Token != "tok-2" {
		t.Fatalf("rollback lost lease: %+v, %v", lease, ok)
	}
}

func TestRevokeLeaseTx(t *testing.T) {
	ctx := context.Background()
	db := newContractDB(t)
	insertRow(t, db, "r1", 0, "user", "text")
	putLeaseRow(t, db, Lease{TurnID: "r1", Owner: "o", Token: "t", GrantedAt: 1, ExpiresAt: 100})
	if err := db.Write(ctx, func(tx storage.Tx) error {
		return RevokeLeaseTx(ctx, tx, "r1")
	}); err != nil {
		t.Fatalf("RevokeLeaseTx: %v", err)
	}
	if _, ok := getLeaseRow(t, db, "r1"); ok {
		t.Fatal("lease still present after RevokeLeaseTx")
	}
	if err := db.Write(ctx, func(tx storage.Tx) error {
		return RevokeLeaseTx(ctx, tx, "r1")
	}); err != nil {
		t.Fatalf("RevokeLeaseTx idempotent: %v", err)
	}
}

func TestSelectScan(t *testing.T) {
	rows := []Candidate{
		{TurnID: "p5", Position: 5, Text: "newest long text"},
		{TurnID: "p1", Position: 1, Text: "short"},
		{TurnID: "p0", Position: 0, Text: "oldest long text"},
		{TurnID: "p4", Position: 4, Text: "older long text"},
		{TurnID: "p3", Position: 3, Text: "leased long text", Leased: true},
		{TurnID: "p2", Position: 2, Text: "compressed long text", CompressedText: "x"},
	}
	original := append([]Candidate(nil), rows...)

	got := SelectScan(rows, ScanPolicy{KeepTurns: 1, MinChars: 8})
	if ids(got) != "p0,p4" {
		t.Fatalf("selected = %s, want p0,p4", ids(got))
	}
	if !reflect.DeepEqual(rows, original) {
		t.Fatalf("SelectScan mutated input: %+v", rows)
	}

	got = SelectScan(rows, ScanPolicy{KeepTurns: 1, MinChars: 8, MaxPerScan: 1})
	if ids(got) != "p0" {
		t.Fatalf("capped selected = %s, want p0", ids(got))
	}
	got = SelectScan(rows, ScanPolicy{KeepTurns: 1, MinChars: 8, MaxPerScan: -1})
	if ids(got) != "p0,p4" {
		t.Fatalf("negative cap selected = %s, want p0,p4", ids(got))
	}
	got = SelectScan(rows, ScanPolicy{KeepTurns: 0, MinChars: 8})
	if ids(got) != "p0,p4,p5" {
		t.Fatalf("KeepTurns 0 selected = %s, want p0,p4,p5", ids(got))
	}
	got = SelectScan(rows, ScanPolicy{KeepTurns: -2, MinChars: 8})
	if ids(got) != "p0,p4,p5" {
		t.Fatalf("negative KeepTurns selected = %s, want p0,p4,p5", ids(got))
	}
	if got := SelectScan(rows, ScanPolicy{KeepTurns: len(rows), MinChars: 0}); len(got) != 0 {
		t.Fatalf("KeepTurns=len selected %s, want none", ids(got))
	}
	if got := SelectScan(rows, ScanPolicy{KeepTurns: 99, MinChars: 0}); len(got) != 0 {
		t.Fatalf("KeepTurns>len selected %s, want none", ids(got))
	}
}

func TestSelectScanKeepTurnsCountsFullInput(t *testing.T) {
	rows := []Candidate{
		{TurnID: "p0", Position: 0, Text: "good long text"},
		{TurnID: "p1", Position: 1, Text: "good long text"},
		{TurnID: "p2", Position: 2, Text: "good long text", CompressedText: "done"},
		{TurnID: "p3", Position: 3, Text: "ab"},
	}
	got := SelectScan(rows, ScanPolicy{KeepTurns: 2, MinChars: 8})
	if ids(got) != "p0,p1" {
		t.Fatalf("selected = %s, want p0,p1", ids(got))
	}
}

func TestSelectScanRunesAndTieBreak(t *testing.T) {
	runeRows := []Candidate{
		{TurnID: "two", Position: 0, Text: "éé"},
		{TurnID: "three", Position: 1, Text: "ééé"},
	}
	if got := SelectScan(runeRows, ScanPolicy{MinChars: 3}); ids(got) != "three" {
		t.Fatalf("rune selection = %s, want three", ids(got))
	}

	tieRows := []Candidate{
		{TurnID: "t2", Position: 1, Text: "long enough"},
		{TurnID: "t1", Position: 1, Text: "long enough"},
		{TurnID: "t0", Position: 0, Text: "long enough"},
	}
	if got := SelectScan(tieRows, ScanPolicy{MinChars: 1}); ids(got) != "t0,t1,t2" {
		t.Fatalf("tie selection = %s, want t0,t1,t2", ids(got))
	}
}

func TestScanDB(t *testing.T) {
	ctx := context.Background()
	db := newContractDB(t)
	now := baseTime
	nowMs := now.UnixMilli()
	insertRow(t, db, "u1", 0, "user", "first user long enough")
	insertRow(t, db, "a1", 1, "assistant", "assistant reply long enough")
	insertRow(t, db, "s1", 2, "system", "system prompt long enough")
	insertRow(t, db, "a2", 3, "assistant", "compressed reply long enough")
	setCompressed(t, db, "a2", "short", 5, "m")
	insertRow(t, db, "u2", 4, "user", "second user long enough")
	putLeaseRow(t, db, Lease{TurnID: "u2", Owner: "worker", Token: "active", GrantedAt: nowMs - 1000, ExpiresAt: nowMs + 10_000})
	insertRow(t, db, "a3", 5, "assistant", "expired lease reply")
	putLeaseRow(t, db, Lease{TurnID: "a3", Owner: "worker", Token: "expired", GrantedAt: nowMs - 2000, ExpiresAt: nowMs})
	insertRow(t, db, "h1", 6, "assistant", "hidden reply long enough")
	if err := db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE chat_row SET meta_json = '{"hidden":true}' WHERE id = 'h1'`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	insertRow(t, db, "u3", 7, "user", "newest user long enough")

	got, err := Scan(ctx, db, ScanPolicy{KeepTurns: 1, MinChars: 4}, now)
	if err != nil {
		t.Fatalf("Scan: %v", err)
	}
	if ids(got) != "u1,a1,a3" {
		t.Fatalf("Scan selected = %s, want u1,a1,a3", ids(got))
	}
	if got[2].Leased {
		t.Fatalf("expired lease reported active: %+v", got[2])
	}
	for _, c := range got {
		if c.TurnID == "s1" {
			t.Fatalf("system row selected: %+v", c)
		}
	}

	capped, err := Scan(ctx, db, ScanPolicy{MinChars: 4, MaxPerScan: 2}, now)
	if err != nil {
		t.Fatalf("Scan capped: %v", err)
	}
	if ids(capped) != "u1,a1" {
		t.Fatalf("Scan capped = %s, want u1,a1", ids(capped))
	}
}

func TestUnknownTableErrorsSurface(t *testing.T) {
	ctx := context.Background()
	db := openBareDB(t)

	if _, err := Acquire(ctx, db, "turn", "owner", time.Second, baseTime); err == nil {
		t.Fatal("Acquire on missing table returned nil error")
	} else if apperr.Is(err, apperr.CodeConflict) || errors.Is(err, storage.ErrNoRows) {
		t.Fatalf("Acquire missing table error misclassified: %v", err)
	}
	if err := Release(ctx, db, "turn", "token"); err == nil {
		t.Fatal("Release on missing table returned nil error")
	}
	if _, err := WriteCompressed(ctx, db, "turn", "src", "text", "", "m", baseTime); err == nil {
		t.Fatal("WriteCompressed on missing table returned nil error")
	} else if apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("WriteCompressed missing table reported not_found: %v", err)
	}
	if _, err := Scan(ctx, db, ScanPolicy{}, baseTime); err == nil {
		t.Fatal("Scan on missing table returned nil error")
	}
}
