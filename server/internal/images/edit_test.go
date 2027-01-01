package images

import (
	"bytes"
	"context"
	"errors"
	"maps"
	"slices"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/storage"
)

func requireValidationImage(t *testing.T, err error) *apperr.Error {
	t.Helper()
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("err = %v, want validation", err)
	}
	ae, ok := apperr.From(err)
	if !ok {
		t.Fatalf("err = %v, want typed validation", err)
	}
	return ae
}

func requireNotFoundImage(t *testing.T, err error) {
	t.Helper()
	if !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("err = %v, want not_found", err)
	}
}

func requireImageConflict(t *testing.T, err error, wantID string, wantRevision int64) Image {
	t.Helper()
	if !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("err = %v, want conflict", err)
	}
	ae, ok := apperr.From(err)
	if !ok {
		t.Fatalf("err = %v, want typed conflict", err)
	}
	cur, ok := ae.Details["current"].(Image)
	if !ok {
		t.Fatalf("conflict current = %#v, want Image", ae.Details["current"])
	}
	if wantID != "" && cur.ID != wantID {
		t.Fatalf("conflict current id = %q, want %q", cur.ID, wantID)
	}
	if wantRevision > 0 && cur.Revision != wantRevision {
		t.Fatalf("conflict current revision = %d, want %d", cur.Revision, wantRevision)
	}
	return cur
}

func requirePositionConflict(t *testing.T, err error, position int64) *apperr.Error {
	t.Helper()
	if !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("err = %v, want conflict", err)
	}
	ae, ok := apperr.From(err)
	if !ok {
		t.Fatalf("err = %v, want typed conflict", err)
	}
	if ae.Details["position"] != position {
		t.Fatalf("position conflict details = %#v, want position %d", ae.Details, position)
	}
	if _, has := ae.Details["current"]; has {
		t.Fatalf("position conflict must not carry current: %#v", ae.Details)
	}
	return ae
}

func requirePositionRowCollision(t *testing.T, err error, position int64, rowID string) {
	t.Helper()
	ae := requirePositionConflict(t, err, position)
	if ae.Details["existing_row"] != rowID {
		t.Fatalf("existing_row = %#v, want %q (details=%#v)", ae.Details["existing_row"], rowID, ae.Details)
	}
	if _, has := ae.Details[chat.PositionConflictDetailSource]; has {
		t.Fatalf("row collision carries existing_source: %#v", ae.Details)
	}
}

func requirePositionSourceCollision(t *testing.T, err error, position int64, source string) {
	t.Helper()
	ae := requirePositionConflict(t, err, position)
	if ae.Details[chat.PositionConflictDetailSource] != source {
		t.Fatalf("existing_source = %#v, want %q (details=%#v)",
			ae.Details[chat.PositionConflictDetailSource], source, ae.Details)
	}
	if _, has := ae.Details["existing_row"]; has {
		t.Fatalf("source collision carries existing_row: %#v", ae.Details)
	}
}

func rawImageByID(t *testing.T, env *testEnv, chatID, imageID string) Image {
	t.Helper()
	for _, img := range env.rawImages(chatID) {
		if img.ID == imageID {
			return img
		}
	}
	t.Fatalf("raw image %q not found in chat %q", imageID, chatID)
	return Image{}
}

func setRawStoragePath(t *testing.T, env *testEnv, chatID, imageID, path string) {
	t.Helper()
	if err := env.chat.WriteTx(context.Background(), chatID, func(tx storage.Tx) error {
		_, err := tx.Exec(context.Background(), `UPDATE chat_image SET storage_path = ? WHERE id = ?`, path, imageID)
		return err
	}); err != nil {
		t.Fatalf("set raw storage path: %v", err)
	}
}

func readSeededBytes(t *testing.T, env *testEnv, img Image) []byte {
	t.Helper()
	data, err := env.mediaStore.Read(context.Background(), img.StoragePath)
	if err != nil {
		t.Fatalf("read bytes %q: %v", img.StoragePath, err)
	}
	return data
}

func requireBytesMissing(t *testing.T, env *testEnv, path string) {
	t.Helper()
	if _, err := env.mediaStore.Read(context.Background(), path); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("bytes %q err = %v, want not_found", path, err)
	}
}

func TestUpdateImageRow(t *testing.T) {
	env := newTestEnv(t)
	ctx := context.Background()
	ch := env.createChat("update")

	img := env.seedImage(ch.ID, Image{
		ID: "img-update", Position: 2500, Prompt: "old prompt", Negative: "old neg", Focus: "old focus",
		Width: 512, Height: 768, Seed: 42, Steps: 12, Cfg: 7.5, Provider: "openai", Model: "img-model",
	}, testPNG)
	before := env.clock.Now()
	env.clock.Advance(time.Second)

	updated, err := env.mgr.Update(ctx, ch.ID, img.ID, img.Revision, ImageUpdate{
		Prompt: "  new prompt  ", Negative: " new neg ", Focus: " new focus ",
	})
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if updated.ID != img.ID || updated.Prompt != "new prompt" || updated.Negative != "new neg" ||
		updated.Focus != "new focus" || updated.Revision != img.Revision+1 || updated.UpdatedAt <= before.UnixMilli() {
		t.Fatalf("updated image = %+v", updated)
	}
	if updated.Position != img.Position || updated.Width != 512 || updated.Height != 768 || updated.Seed != 42 ||
		updated.Steps != 12 || updated.Cfg != 7.5 || updated.Provider != "openai" || updated.Model != "img-model" ||
		updated.Status != StatusReady || updated.Origin != OriginManual || updated.MIME != img.MIME ||
		updated.StoragePath != img.StoragePath || updated.CreatedAt != img.CreatedAt {
		t.Fatalf("immutable/provenance fields changed: %+v", updated)
	}
	if got := readSeededBytes(t, env, img); !bytes.Equal(got, testPNG) {
		t.Fatalf("bytes changed after update: len=%d", len(got))
	}
	raw := rawImageByID(t, env, ch.ID, img.ID)
	if raw.Prompt != "new prompt" || raw.Revision != 2 || raw.UpdatedAt != updated.UpdatedAt {
		t.Fatalf("raw persisted row = %+v", raw)
	}

	// Stale revision is a conflict carrying the current row.
	_, err = env.mgr.Update(ctx, ch.ID, img.ID, img.Revision, ImageUpdate{Prompt: "stale"})
	cur := requireImageConflict(t, err, img.ID, 2)
	if cur.Prompt != "new prompt" || cur.UpdatedAt != updated.UpdatedAt {
		t.Fatalf("conflict current = %+v", cur)
	}

	// Missing image and missing chat are typed NotFound.
	_, err = env.mgr.Update(ctx, ch.ID, "missing", 1, ImageUpdate{Prompt: "x"})
	requireNotFoundImage(t, err)
	_, err = env.mgr.Update(ctx, "missing-chat", img.ID, 2, ImageUpdate{Prompt: "x"})
	requireNotFoundImage(t, err)

	// Active rows reject all metadata edits with the active conflict shape.
	for _, status := range []string{StatusQueued, StatusGenerating} {
		active := env.seedImage(ch.ID, Image{ID: "img-" + status, Position: 3000, Status: status, Prompt: "q"}, nil)
		_, err := env.mgr.Update(ctx, ch.ID, active.ID, active.Revision, ImageUpdate{Prompt: "nope"})
		cur := requireImageConflict(t, err, active.ID, active.Revision)
		if cur.Status != status || cur.Prompt != "q" {
			t.Fatalf("active conflict current = %+v, want status %q", cur, status)
		}
	}
}

// Chat pictures are called by a short id and tags, as gallery pictures are.
func TestChatPictureIDsAndTags(t *testing.T) {
	env := newTestEnv(t)
	ch := env.createChat("names")
	first := env.seedImage(ch.ID, Image{ID: "a", Position: 1, Tags: []string{"harbor", " night ", "night"}}, testPNG)
	second := env.seedImage(ch.ID, Image{ID: "b", Position: 2, Tags: []string{"harbor"}}, testPNG)
	third := env.seedImage(ch.ID, Image{ID: "c", Position: 3}, testPNG)
	if first.ShortID != "harbor-1" || !slices.Equal(first.Tags, []string{"harbor", "night"}) || second.ShortID != "harbor-2" || third.ShortID != "picture-1" {
		t.Fatalf("ids = %q %v, %q, %q", first.ShortID, first.Tags, second.ShortID, third.ShortID)
	}
	update := func(id string, tags ...string) (Image, error) {
		cur, err := env.mgr.Get(env.ctx, ch.ID, first.ID)
		if err != nil {
			t.Fatal(err)
		}
		return env.mgr.Update(env.ctx, ch.ID, first.ID, cur.Revision, ImageUpdate{ShortID: id, Tags: tags, Prompt: "p"})
	}
	if got, err := update("Old Pier", "pier"); err != nil || got.ShortID != "old-pier" || !slices.Equal(got.Tags, []string{"pier"}) {
		t.Fatalf("update = %+v, %v", got, err)
	}
	if got, err := update("", "pier", "fog"); err != nil || got.ShortID != "old-pier" {
		t.Fatalf("an empty id = %+v, %v", got, err)
	}
	for _, bad := range []string{"harbor-2", "a,b"} {
		if _, err := update(bad); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("id %q = %v, want refused", bad, err)
		}
	}
}

func TestSetAnchorImageRow(t *testing.T) {
	env := newTestEnv(t)
	ctx := context.Background()
	ch := env.createChat("anchor")

	boundary := env.appendRow(ch.ID, "user", "boundary", posPtr(1000))
	nonBoundary := env.appendRow(ch.ID, "assistant", "reply", posPtr(2000))
	img := env.seedImage(ch.ID, Image{ID: "img-anchor", Position: 4000}, testPNG)
	before := env.clock.Now()
	env.clock.Advance(time.Second)

	anchored, err := env.mgr.SetAnchor(ctx, ch.ID, img.ID, img.Revision, &boundary.ID)
	if err != nil {
		t.Fatalf("SetAnchor boundary: %v", err)
	}
	if anchored.AnchorTurnID == nil || *anchored.AnchorTurnID != boundary.ID ||
		anchored.Revision != img.Revision+1 || anchored.UpdatedAt <= before.UnixMilli() {
		t.Fatalf("anchored image = %+v", anchored)
	}
	if anchored.Position != img.Position || anchored.Prompt != img.Prompt || anchored.StoragePath != img.StoragePath {
		t.Fatalf("anchor changed unrelated fields: %+v", anchored)
	}
	raw := rawImageByID(t, env, ch.ID, img.ID)
	if raw.AnchorTurnID == nil || *raw.AnchorTurnID != boundary.ID || raw.Revision != 2 {
		t.Fatalf("raw anchored row = %+v", raw)
	}

	// Non-boundary row, missing row, and empty string reject without mutating.
	_, err = env.mgr.SetAnchor(ctx, ch.ID, img.ID, anchored.Revision, &nonBoundary.ID)
	requireValidationImage(t, err)
	missing := "missing-row"
	_, err = env.mgr.SetAnchor(ctx, ch.ID, img.ID, anchored.Revision, &missing)
	requireNotFoundImage(t, err)
	empty := ""
	_, err = env.mgr.SetAnchor(ctx, ch.ID, img.ID, anchored.Revision, &empty)
	requireValidationImage(t, err)
	blank := "   "
	_, err = env.mgr.SetAnchor(ctx, ch.ID, img.ID, anchored.Revision, &blank)
	requireValidationImage(t, err)
	if got := rawImageByID(t, env, ch.ID, img.ID); got.Revision != 2 || got.AnchorTurnID == nil || *got.AnchorTurnID != boundary.ID {
		t.Fatalf("invalid anchors mutated row: %+v", got)
	}

	// Stale revision is a conflict carrying the current row.
	_, err = env.mgr.SetAnchor(ctx, ch.ID, img.ID, img.Revision, nil)
	cur := requireImageConflict(t, err, img.ID, 2)
	if cur.AnchorTurnID == nil || *cur.AnchorTurnID != boundary.ID {
		t.Fatalf("stale anchor conflict current = %+v", cur)
	}

	// Nil anchor detaches with SQL NULL and never re-resolves the latest boundary.
	detached, err := env.mgr.SetAnchor(ctx, ch.ID, img.ID, anchored.Revision, nil)
	if err != nil {
		t.Fatalf("SetAnchor detach: %v", err)
	}
	if detached.AnchorTurnID != nil || detached.Revision != anchored.Revision+1 {
		t.Fatalf("detached image = %+v", detached)
	}
	if got := rawImageByID(t, env, ch.ID, img.ID); got.AnchorTurnID != nil || got.Revision != 3 {
		t.Fatalf("raw detached row = %+v, want NULL anchor", got)
	}

	// Re-setting a boundary anchor after detach works.
	reanchored, err := env.mgr.SetAnchor(ctx, ch.ID, img.ID, detached.Revision, &boundary.ID)
	if err != nil {
		t.Fatalf("SetAnchor re-anchor: %v", err)
	}
	if reanchored.AnchorTurnID == nil || *reanchored.AnchorTurnID != boundary.ID || reanchored.Revision != detached.Revision+1 {
		t.Fatalf("reanchored image = %+v", reanchored)
	}

	// Missing image/chat and active rows.
	_, err = env.mgr.SetAnchor(ctx, ch.ID, "missing", 1, nil)
	requireNotFoundImage(t, err)
	_, err = env.mgr.SetAnchor(ctx, "missing-chat", img.ID, reanchored.Revision, nil)
	requireNotFoundImage(t, err)
	active := env.seedImage(ch.ID, Image{ID: "img-anchor-active", Position: 5000, Status: StatusGenerating}, nil)
	_, err = env.mgr.SetAnchor(ctx, ch.ID, active.ID, active.Revision, nil)
	cur = requireImageConflict(t, err, active.ID, active.Revision)
	if cur.Status != StatusGenerating {
		t.Fatalf("active anchor conflict current = %+v", cur)
	}
}

func TestMoveImageRow(t *testing.T) {
	env := newTestEnv(t)
	ctx := context.Background()
	ch := env.createChat("move")

	r0 := env.appendRow(ch.ID, "user", "r0", posPtr(500))
	r1 := env.appendRow(ch.ID, "user", "r1", posPtr(1500))
	r2 := env.appendRow(ch.ID, "assistant", "r2", posPtr(2500))
	rTop := env.appendRow(ch.ID, "assistant", "rTop", posPtr(10000))
	target := env.seedImage(ch.ID, Image{ID: "target", Position: 3500, AnchorTurnID: &r0.ID}, testPNG)
	other := env.seedImage(ch.ID, Image{ID: "other", Position: 4500}, testPNG)
	variant := env.seedImage(ch.ID, Image{ID: "variant", Position: 5500, VariantOf: target.ID}, testPNG)

	expected := target
	checkUnchanged := func(label string) {
		t.Helper()
		raw := rawImageByID(t, env, ch.ID, target.ID)
		if raw.Position != expected.Position || raw.Revision != expected.Revision {
			t.Fatalf("%s mutated target: %+v, want position=%d revision=%d", label, raw, expected.Position, expected.Revision)
		}
	}
	rowNeighbor := func(id string) *Neighbor { return &Neighbor{Kind: "row", ID: id} }
	imgNeighbor := func(id string) *Neighbor { return &Neighbor{Kind: "image", ID: id} }

	// Structural validation errors.
	for _, tc := range []struct {
		name          string
		before, after *Neighbor
	}{
		{"no neighbors", nil, nil},
		{"bad kind", &Neighbor{Kind: "bogus", ID: r1.ID}, nil},
		{"blank kind", &Neighbor{Kind: " ", ID: r1.ID}, nil},
		{"empty id", &Neighbor{Kind: "row", ID: "  "}, nil},
		{"self before image", imgNeighbor(target.ID), nil},
		{"self after image", nil, imgNeighbor(target.ID)},
		{"same row neighbor", rowNeighbor(r1.ID), rowNeighbor(r1.ID)},
		{"same image neighbor", imgNeighbor(other.ID), imgNeighbor(other.ID)},
	} {
		_, err := env.mgr.Move(ctx, ch.ID, target.ID, target.Revision, tc.before, tc.after)
		requireValidationImage(t, err)
		checkUnchanged(tc.name)
	}

	// Missing neighbors, missing image, and missing chat are NotFound.
	_, err := env.mgr.Move(ctx, ch.ID, target.ID, target.Revision, rowNeighbor("missing-row"), nil)
	requireNotFoundImage(t, err)
	_, err = env.mgr.Move(ctx, ch.ID, target.ID, target.Revision, imgNeighbor("missing-image"), nil)
	requireNotFoundImage(t, err)
	_, err = env.mgr.Move(ctx, ch.ID, "missing-image", target.Revision, rowNeighbor(r1.ID), nil)
	requireNotFoundImage(t, err)
	_, err = env.mgr.Move(ctx, "missing-chat", target.ID, target.Revision, rowNeighbor(r1.ID), nil)
	requireNotFoundImage(t, err)

	// One-neighbor collisions use the shared allocator conflict shapes.
	_, err = env.mgr.Move(ctx, ch.ID, target.ID, target.Revision, rowNeighbor(r0.ID), nil)
	// before r0(500): 1500 collides with boundary row r1.
	requirePositionRowCollision(t, err, 1500, r1.ID)
	checkUnchanged("chat row collision")
	_, err = env.mgr.Move(ctx, ch.ID, target.ID, target.Revision, nil, imgNeighbor(variant.ID))
	// after variant(5500): 4500 collides with image row other.
	requirePositionSourceCollision(t, err, 4500, "chat_image")
	checkUnchanged("image collision")

	// One-neighbor position equal to current is validation.
	_, err = env.mgr.Move(ctx, ch.ID, target.ID, target.Revision, rowNeighbor(r2.ID), nil)
	// before r2(2500): 3500 equals current.
	requireValidationImage(t, err)
	checkUnchanged("equal current")

	// Bounds validation.
	_, err = env.mgr.Move(ctx, ch.ID, target.ID, target.Revision, nil, rowNeighbor(r0.ID))
	// after r0(500): -500.
	requireValidationImage(t, err)
	checkUnchanged("negative position")

	// Happy path: one before neighbor.
	before := env.clock.Now()
	env.clock.Advance(time.Second)
	moved, err := env.mgr.Move(ctx, ch.ID, target.ID, target.Revision, rowNeighbor(rTop.ID), nil)
	if err != nil {
		t.Fatalf("Move before rTop: %v", err)
	}
	if moved.Position != 11000 || moved.Revision != target.Revision+1 || moved.UpdatedAt <= before.UnixMilli() {
		t.Fatalf("moved image = %+v", moved)
	}
	expected = moved
	if moved.AnchorTurnID == nil || *moved.AnchorTurnID != r0.ID {
		t.Fatalf("move changed anchor: %+v", moved.AnchorTurnID)
	}
	if got := readSeededBytes(t, env, target); !bytes.Equal(got, testPNG) {
		t.Fatalf("move changed bytes")
	}
	// Happy path: one after neighbor.
	moved2, err := env.mgr.Move(ctx, ch.ID, target.ID, moved.Revision, nil, rowNeighbor(rTop.ID))
	if err != nil {
		t.Fatalf("Move after rTop: %v", err)
	}
	if moved2.Position != 9000 || moved2.Revision != moved.Revision+1 {
		t.Fatalf("after-neighbor moved image = %+v", moved2)
	}
	expected = moved2

	// Both ordered neighbors use the integer midpoint (row/image mixed).
	moved3, err := env.mgr.Move(ctx, ch.ID, target.ID, moved2.Revision, rowNeighbor(r1.ID), rowNeighbor(r2.ID))
	if err != nil {
		t.Fatalf("Move midpoint: %v", err)
	}
	if moved3.Position != 2000 || moved3.Revision != moved2.Revision+1 {
		t.Fatalf("midpoint moved image = %+v", moved3)
	}
	expected = moved3
	moved4, err := env.mgr.Move(ctx, ch.ID, target.ID, moved3.Revision, rowNeighbor(r2.ID), imgNeighbor(other.ID))
	if err != nil {
		t.Fatalf("Move mixed midpoint: %v", err)
	}
	if moved4.Position != 3500 || moved4.Revision != moved3.Revision+1 {
		t.Fatalf("mixed midpoint moved image = %+v", moved4)
	}
	expected = moved4

	// Both-neighbor ordering, gap, and repeat-equal validations.
	_, err = env.mgr.Move(ctx, ch.ID, target.ID, moved4.Revision, imgNeighbor(other.ID), rowNeighbor(r2.ID))
	requireValidationImage(t, err) // before 4500 after 2500 not ordered
	rTopNext := env.appendRow(ch.ID, "assistant", "rTopNext", posPtr(10001))
	_, err = env.mgr.Move(ctx, ch.ID, target.ID, moved4.Revision, rowNeighbor(rTop.ID), rowNeighbor(rTopNext.ID))
	requireValidationImage(t, err) // gap 1
	// Equal positions order by id: before id < after id has gap 0 (reject);
	// reversed id order fails before/after ordering.
	tieA := env.seedImage(ch.ID, Image{ID: "tie-a", Position: 12000}, nil)
	tieB := env.seedImage(ch.ID, Image{ID: "tie-b", Position: 12000}, nil)
	_, err = env.mgr.Move(ctx, ch.ID, target.ID, moved4.Revision, imgNeighbor(tieB.ID), imgNeighbor(tieA.ID))
	requireValidationImage(t, err)
	_, err = env.mgr.Move(ctx, ch.ID, target.ID, moved4.Revision, imgNeighbor(tieA.ID), imgNeighbor(tieB.ID))
	requireValidationImage(t, err)
	checkUnchanged("rejected both-neighbor moves")

	// Overflow validation.
	maxRow := env.appendRow(ch.ID, "assistant", "max", posPtr(chat.MaxHistoryPosition))
	_, err = env.mgr.Move(ctx, ch.ID, target.ID, moved4.Revision, rowNeighbor(maxRow.ID), nil)
	requireValidationImage(t, err)

	// Stale revision conflict.
	_, err = env.mgr.Move(ctx, ch.ID, target.ID, moved4.Revision-1, rowNeighbor(r1.ID), nil)
	cur := requireImageConflict(t, err, target.ID, moved4.Revision)
	if cur.Position != moved4.Position {
		t.Fatalf("stale move conflict current = %+v", cur)
	}

	// Active target guard.
	env.rawUpdateStatus(ch.ID, target.ID, StatusQueued)
	activeRev := rawImageByID(t, env, ch.ID, target.ID).Revision
	_, err = env.mgr.Move(ctx, ch.ID, target.ID, activeRev, rowNeighbor(r1.ID), nil)
	cur = requireImageConflict(t, err, target.ID, activeRev)
	if cur.Status != StatusQueued {
		t.Fatalf("active move conflict current = %+v", cur)
	}

	// Neighbors were never mutated.
	if got := rawImageByID(t, env, ch.ID, other.ID); got.Revision != other.Revision || got.Position != other.Position {
		t.Fatalf("other image mutated: %+v", got)
	}
	if got := rawImageByID(t, env, ch.ID, variant.ID); got.Revision != variant.Revision || got.Position != variant.Position {
		t.Fatalf("variant image mutated: %+v", got)
	}
}

func TestDeleteImageRow(t *testing.T) {
	env := newTestEnv(t)
	ctx := context.Background()
	ch := env.createChat("delete")

	root := env.seedImage(ch.ID, Image{ID: "root", Position: 1000}, testPNG)
	child := env.seedImage(ch.ID, Image{ID: "child", Position: 2000, VariantOf: root.ID}, testPNG)
	solo := env.seedImage(ch.ID, Image{ID: "solo", Position: 3000}, testPNG)

	// Missing image/chat.
	requireNotFoundImage(t, env.mgr.Delete(ctx, ch.ID, "missing", 1))
	requireNotFoundImage(t, env.mgr.Delete(ctx, "missing-chat", solo.ID, solo.Revision))

	// Stale revision conflicts carrying current.
	requireImageConflict(t, env.mgr.Delete(ctx, ch.ID, solo.ID, solo.Revision+5), solo.ID, solo.Revision)

	// Root with variants rejects single delete; nothing removed.
	cur := requireImageConflict(t, env.mgr.Delete(ctx, ch.ID, root.ID, root.Revision), root.ID, root.Revision)
	if cur.ID != root.ID {
		t.Fatalf("root-with-variants current = %+v", cur)
	}
	if len(env.rawImages(ch.ID)) != 3 {
		t.Fatalf("root-with-variants delete removed rows")
	}
	readSeededBytes(t, env, root)
	readSeededBytes(t, env, child)

	// Active rows reject with current carrying the active row.
	for _, status := range []string{StatusQueued, StatusGenerating} {
		active := env.seedImage(ch.ID, Image{ID: "active-" + status, Position: 4000, Status: status}, testPNG)
		cur := requireImageConflict(t, env.mgr.Delete(ctx, ch.ID, active.ID, active.Revision), active.ID, active.Revision)
		if cur.Status != status {
			t.Fatalf("active delete current = %+v", cur)
		}
		readSeededBytes(t, env, active)
	}
	// Remove the active test rows via group delete after marking them ready.
	for _, status := range []string{StatusQueued, StatusGenerating} {
		env.rawUpdateStatus(ch.ID, "active-"+status, StatusReady)
	}
	if _, err := env.mgr.DeleteGroup(ctx, ch.ID, "active-queued", rawImageByID(t, env, ch.ID, "active-queued").Revision); err != nil {
		t.Fatalf("cleanup active-queued: %v", err)
	}
	if _, err := env.mgr.DeleteGroup(ctx, ch.ID, "active-generating", rawImageByID(t, env, ch.ID, "active-generating").Revision); err != nil {
		t.Fatalf("cleanup active-generating: %v", err)
	}

	// Single delete of a variant child succeeds and leaves root and bytes.
	if err := env.mgr.Delete(ctx, ch.ID, child.ID, child.Revision); err != nil {
		t.Fatalf("Delete variant child: %v", err)
	}
	requireBytesMissing(t, env, child.StoragePath)
	readSeededBytes(t, env, root)
	if len(env.rawImages(ch.ID)) != 2 {
		t.Fatalf("rows after child delete = %d, want 2", len(env.rawImages(ch.ID)))
	}

	// Single delete of a standalone root removes row and bytes.
	if err := env.mgr.Delete(ctx, ch.ID, solo.ID, solo.Revision); err != nil {
		t.Fatalf("Delete solo: %v", err)
	}
	requireBytesMissing(t, env, solo.StoragePath)
	if len(env.rawImages(ch.ID)) != 1 {
		t.Fatalf("rows after solo delete = %d, want 1", len(env.rawImages(ch.ID)))
	}
	// Root now has no variants and deletes cleanly.
	if err := env.mgr.Delete(ctx, ch.ID, root.ID, root.Revision); err != nil {
		t.Fatalf("Delete root after child removed: %v", err)
	}
	requireBytesMissing(t, env, root.StoragePath)
	if len(env.rawImages(ch.ID)) != 0 {
		t.Fatalf("rows after root delete = %d, want 0", len(env.rawImages(ch.ID)))
	}
}

func TestDeleteImageGroup(t *testing.T) {
	env := newTestEnv(t)
	ctx := context.Background()
	ch := env.createChat("group")

	root := env.seedImage(ch.ID, Image{ID: "root", Position: 2000}, testPNG)
	variantB := env.seedImage(ch.ID, Image{ID: "v-b", Position: 1000, VariantOf: root.ID}, testPNG)
	variantA := env.seedImage(ch.ID, Image{ID: "v-a", Position: 1000, VariantOf: root.ID}, testPNG)
	deep := env.seedImage(ch.ID, Image{ID: "v-deep", Position: 3000, VariantOf: variantA.ID}, testPNG)
	other := env.seedImage(ch.ID, Image{ID: "other", Position: 5000}, testPNG)

	// Missing target.
	_, err := env.mgr.DeleteGroup(ctx, ch.ID, "missing", 1)
	requireNotFoundImage(t, err)
	_, err = env.mgr.DeleteGroup(ctx, "missing-chat", root.ID, root.Revision)
	requireNotFoundImage(t, err)

	// Stale target revision conflicts carrying the target row.
	_, err = env.mgr.DeleteGroup(ctx, ch.ID, variantA.ID, variantA.Revision+1)
	cur := requireImageConflict(t, err, variantA.ID, variantA.Revision)
	if cur.ID != variantA.ID {
		t.Fatalf("stale group delete current = %+v", cur)
	}
	if len(env.rawImages(ch.ID)) != 5 {
		t.Fatalf("stale group delete removed rows")
	}

	// Any active member conflicts with that member row; target any member.
	env.rawUpdateStatus(ch.ID, variantB.ID, StatusGenerating)
	_, err = env.mgr.DeleteGroup(ctx, ch.ID, root.ID, root.Revision)
	cur = requireImageConflict(t, err, variantB.ID, rawImageByID(t, env, ch.ID, variantB.ID).Revision)
	if cur.Status != StatusGenerating {
		t.Fatalf("active member conflict current = %+v", cur)
	}
	for _, img := range []Image{root, variantA, variantB, deep, other} {
		readSeededBytes(t, env, img)
	}
	env.rawUpdateStatus(ch.ID, variantB.ID, StatusReady)

	// Active target conflicts with the target row itself.
	env.rawUpdateStatus(ch.ID, variantA.ID, StatusQueued)
	targetRev := rawImageByID(t, env, ch.ID, variantA.ID).Revision
	_, err = env.mgr.DeleteGroup(ctx, ch.ID, variantA.ID, targetRev)
	cur = requireImageConflict(t, err, variantA.ID, targetRev)
	if cur.Status != StatusQueued {
		t.Fatalf("active target conflict current = %+v", cur)
	}
	env.rawUpdateStatus(ch.ID, variantA.ID, StatusReady)

	// Group delete targeted at a variant: removes root + direct variants of the
	// root (id=root OR variant_of=root), ordered by (position, id), leaves
	// unrelated rows/bytes untouched. v-deep (variant_of=v-a) stays outside the
	// root's direct group.
	target := rawImageByID(t, env, ch.ID, variantA.ID)
	deleted, err := env.mgr.DeleteGroup(ctx, ch.ID, target.ID, target.Revision)
	if err != nil {
		t.Fatalf("DeleteGroup: %v", err)
	}
	wantIDs := []string{variantA.ID, variantB.ID, root.ID}
	if len(deleted) != len(wantIDs) {
		t.Fatalf("deleted ids = %v, want %v", deleted, wantIDs)
	}
	for i := range wantIDs {
		if deleted[i] != wantIDs[i] {
			t.Fatalf("deleted ids = %v, want %v", deleted, wantIDs)
		}
	}
	for _, img := range []Image{root, variantA, variantB} {
		requireBytesMissing(t, env, img.StoragePath)
	}
	readSeededBytes(t, env, deep)
	readSeededBytes(t, env, other)
	remaining := env.rawImages(ch.ID)
	if len(remaining) != 2 {
		t.Fatalf("remaining images = %+v, want 2", remaining)
	}
	for _, img := range remaining {
		if img.ID != deep.ID && img.ID != other.ID {
			t.Fatalf("unexpected remaining image %+v", img)
		}
	}
}

func TestDeleteImageRollbackKeepsBytes(t *testing.T) {
	env := newTestEnv(t)
	ctx := context.Background()
	ch := env.createChat("rollback")

	root := env.seedImage(ch.ID, Image{ID: "root", Position: 1000}, testPNG)
	env.seedImage(ch.ID, Image{ID: "other", Position: 2000, VariantOf: root.ID}, nil)
	failed := errors.New("later step failed")
	err := env.chat.WriteTx(ctx, ch.ID, func(tx storage.Tx) error {
		if err := env.mgr.deleteImageRowTx(ctx, tx, root); err != nil {
			return err
		}
		return failed
	})
	if !errors.Is(err, failed) {
		t.Fatalf("delete err = %v", err)
	}
	remaining := env.rawImages(ch.ID)
	if len(remaining) != 2 {
		t.Fatalf("rollback rows = %+v, want both rows restored", remaining)
	}
	if got := readSeededBytes(t, env, root); !bytes.Equal(got, testPNG) {
		t.Fatalf("rollback did not restore bytes: len=%d, want %d", len(got), len(testPNG))
	}
	// The rollback-restored row still carries its original revision.
	rawRoot := rawImageByID(t, env, ch.ID, root.ID)
	if rawRoot.Revision != root.Revision || rawRoot.Position != root.Position {
		t.Fatalf("rollback root = %+v", rawRoot)
	}
}

// A row whose stored path is unusable can still be removed.
func TestDeleteImageRowWithBadPath(t *testing.T) {
	env := newTestEnv(t)
	ch := env.createChat("delete-bad-path")
	img := env.seedImage(ch.ID, Image{ID: "img", Position: 1000}, nil)
	setRawStoragePath(t, env, ch.ID, img.ID, "../escape")
	if err := env.mgr.Delete(context.Background(), ch.ID, img.ID, img.Revision); err != nil {
		t.Fatal(err)
	}
	if got := env.rawImages(ch.ID); len(got) != 0 {
		t.Fatalf("rows after delete = %+v", got)
	}
}

// Pictures leave the story with their turn and stay in the gallery, also one that
// is still being made. A group root stays for a variant that belongs to a turn
// that stays, and a picture that failed has nothing to keep.
func TestRemoveTurnsKeepsTheirPicturesInTheGallery(t *testing.T) {
	env := newTestEnv(t)
	ctx := context.Background()
	ch := env.createChat("turns")
	kept := env.appendRow(ch.ID, "user", "one", nil).ID
	gone := env.appendRow(ch.ID, "user", "two", nil).ID
	env.seedImage(ch.ID, Image{ID: "own", Position: 10000, AnchorTurnID: &gone, ReplyRowID: "r"}, testPNG)
	env.seedImage(ch.ID, Image{ID: "stays", Position: 10001, AnchorTurnID: &kept}, testPNG)
	env.seedImage(ch.ID, Image{ID: "root", Position: 10002, AnchorTurnID: &gone}, testPNG)
	env.seedImage(ch.ID, Image{ID: "moved", Position: 10003, AnchorTurnID: &kept, VariantOf: "root"}, testPNG)
	env.seedImage(ch.ID, Image{ID: "detached", Position: 10004}, testPNG)
	env.seedImage(ch.ID, Image{ID: "making", Position: 10005, AnchorTurnID: &gone}, nil)
	env.rawUpdateStatus(ch.ID, "making", StatusGenerating)
	env.seedImage(ch.ID, Image{ID: "failed", Position: 10006, AnchorTurnID: &gone}, nil)
	env.rawUpdateStatus(ch.ID, "failed", StatusError)
	if err := env.chat.WriteTx(ctx, ch.ID, func(tx storage.Tx) error {
		return env.mgr.RemoveTurnsTx(ctx, tx, []string{gone})
	}); err != nil {
		t.Fatal(err)
	}
	removed := map[string]bool{}
	for _, img := range env.rawImages(ch.ID) {
		removed[img.ID] = img.Removed
		if img.Removed && (img.AnchorTurnID != nil || img.ReplyRowID != "") {
			t.Errorf("removed picture still belongs to a turn: %+v", img)
		}
	}
	want := map[string]bool{"own": true, "stays": false, "root": false, "moved": false, "detached": false, "making": true}
	if !maps.Equal(removed, want) {
		t.Fatalf("pictures = %v, want %v", removed, want)
	}
	own, err := env.mgr.Get(ctx, ch.ID, "own")
	if err != nil {
		t.Fatal(err)
	}
	if f, _, err := env.mgr.OpenBytes(ctx, ch.ID, own.ID); err != nil {
		t.Fatalf("the file is gone: %v", err)
	} else {
		_ = f.Close()
	}
	// A turn brings it back, at the end.
	back, err := env.mgr.SetAnchor(ctx, ch.ID, own.ID, own.Revision, &kept)
	if err != nil || back.Removed || back.Position <= 10004 {
		t.Fatalf("picture given a turn = %+v, %v", back, err)
	}
}
