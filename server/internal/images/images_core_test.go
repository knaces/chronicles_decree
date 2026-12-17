package images

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/storage"
)

func TestPositionSourceRegistrationAndAllocator(t *testing.T) {
	env := newTestEnv(t)
	ctx := context.Background()
	ch := env.createChat("positions")
	src := PositionSource{}
	if src.SourceName() != "chat_image" {
		t.Fatalf("SourceName = %q", src.SourceName())
	}
	env.seedImage(ch.ID, Image{ID: "imgpos", Position: 2500}, nil)
	if err := env.chat.ReadTx(ctx, ch.ID, func(tx storage.Tx) error {
		max, exists, err := src.Max(ctx, tx)
		if err != nil || !exists || max != 2500 {
			t.Fatalf("Max = %d, %v, %v; want 2500, true, nil", max, exists, err)
		}
		hit, err := src.Occupied(ctx, tx, 2500)
		if err != nil || !hit {
			t.Fatalf("Occupied(2500) = %v, %v; want true", hit, err)
		}
		hit, err = src.Occupied(ctx, tx, 2501)
		if err != nil || hit {
			t.Fatalf("Occupied(2501) = %v, %v; want false", hit, err)
		}
		return nil
	}); err != nil {
		t.Fatalf("ReadTx: %v", err)
	}
	env.chat.RegisterPositionSource(PositionSource{})

	// Automatic allocation uses max across chat_row and chat_image sources.
	r1 := env.appendRow(ch.ID, "user", "u1", nil)
	if r1.Position != 3500 {
		t.Fatalf("first row position = %d, want 3500", r1.Position)
	}
	r2 := env.appendRow(ch.ID, "assistant", "a1", nil)
	if r2.Position != 4500 {
		t.Fatalf("second row position = %d, want 4500", r2.Position)
	}
	// Explicit chat row position collides with the image source and carries
	// the typed allocator conflict details.
	if _, err := env.chat.AppendRow(ctx, ch.ID, chat.RowInput{Role: "user", Text: "bad", Position: posPtr(2500)}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("explicit collision err = %v, want conflict", err)
	} else {
		ae, _ := apperr.From(err)
		if ae.Details["position"] != int64(2500) || ae.Details[chat.PositionConflictDetailSource] != "chat_image" {
			t.Fatalf("explicit collision details = %#v", ae.Details)
		}
	}
	// Moving a row onto the image position is rejected with the same conflict shape.
	if _, err := env.chat.MoveRow(ctx, ch.ID, r2.ID, "", r1.ID); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("move collision err = %v, want conflict", err)
	} else {
		ae, _ := apperr.From(err)
		if ae.Details["position"] != int64(2500) || ae.Details[chat.PositionConflictDetailSource] != "chat_image" {
			t.Fatalf("move collision details = %#v", ae.Details)
		}
	}
	// Stage reservations participate in the shared allocator maximum.
	if _, err := env.chat.ReserveStage(ctx, ch.ID, "main", 7000); err != nil {
		t.Fatalf("ReserveStage: %v", err)
	}
	r3 := env.appendRow(ch.ID, "user", "u3", nil)
	if r3.Position != 8000 {
		t.Fatalf("row after stage reservation = %d, want 8000", r3.Position)
	}
	// PositionOccupiedTx reports the image position.
	if err := env.chat.ReadTx(ctx, ch.ID, func(tx storage.Tx) error {
		hit, err := env.chat.PositionOccupiedTx(ctx, ch.ID, tx, 2500)
		if err != nil || !hit {
			t.Fatalf("PositionOccupiedTx(2500) = %v, %v; want true", hit, err)
		}
		hit, err = env.chat.PositionOccupiedTx(ctx, ch.ID, tx, 1500)
		if err != nil || hit {
			t.Fatalf("PositionOccupiedTx(1500) = %v, %v; want false", hit, err)
		}
		return nil
	}); err != nil {
		t.Fatalf("ReadTx occupied: %v", err)
	}
}

func TestReadsPagingAndOpenBytes(t *testing.T) {
	env := newTestEnv(t)
	ctx := context.Background()
	ch := env.createChat("reads")
	dataA := append([]byte(nil), testPNG...)
	env.seedImage(ch.ID, Image{ID: "a", Position: 1000, Prompt: "pa"}, dataA)
	env.seedImage(ch.ID, Image{ID: "b", Position: 2000, Prompt: "pb"}, nil)
	env.seedImage(ch.ID, Image{ID: "c", Position: 3000, Prompt: "pc"}, nil)
	env.seedImage(ch.ID, Image{ID: "d", Position: 4000, Prompt: "pd"}, nil)

	newest, err := env.mgr.Newest(ctx, ch.ID, 2)
	if err != nil {
		t.Fatalf("Newest: %v", err)
	}
	if len(newest) != 2 || newest[0].ID != "c" || newest[1].ID != "d" {
		t.Fatalf("Newest(2) = %+v", newest)
	}
	all, err := env.mgr.Newest(ctx, ch.ID, 0)
	if err != nil {
		t.Fatalf("Newest(0): %v", err)
	}
	if len(all) != 4 || all[0].ID != "a" || all[3].ID != "d" {
		t.Fatalf("Newest(0) = %+v", all)
	}
	page, err := env.mgr.ListPage(ctx, ch.ID, 2, nil)
	if err != nil {
		t.Fatalf("ListPage newest: %v", err)
	}
	if len(page.Images) != 2 || page.Images[0].ID != "c" || page.Images[1].ID != "d" ||
		!page.HasMore || page.NextBeforePosition != 3000 {
		t.Fatalf("ListPage newest = %+v", page)
	}
	cursor := int64(3000)
	older, err := env.mgr.ListPage(ctx, ch.ID, 2, &cursor)
	if err != nil {
		t.Fatalf("ListPage older: %v", err)
	}
	if len(older.Images) != 2 || older.Images[0].ID != "a" || older.Images[1].ID != "b" ||
		older.HasMore || older.NextBeforePosition != 1000 {
		t.Fatalf("ListPage older = %+v", older)
	}
	neg := int64(-5)
	if _, err := env.mgr.ListPage(ctx, ch.ID, 2, &neg); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("negative cursor err = %v", err)
	}

	got, err := env.mgr.Get(ctx, ch.ID, "d")
	if err != nil || got.ID != "d" || got.Prompt != "pd" {
		t.Fatalf("Get(d) = %+v, %v", got, err)
	}
	if _, err := env.mgr.Get(ctx, ch.ID, "missing"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Get missing err = %v", err)
	}

	f, img, err := env.mgr.OpenBytes(ctx, ch.ID, "a")
	if err != nil {
		t.Fatalf("OpenBytes(a): %v", err)
	}
	raw, _ := io.ReadAll(f)
	_ = f.Close()
	if !bytes.Equal(raw, dataA) || img.ID != "a" || img.MIME != media.MIMEPNG {
		t.Fatalf("OpenBytes(a) = %q, %+v", raw, img)
	}

	// queued row without bytes -> conflict.
	env.seedImage(ch.ID, Image{ID: "q", Position: 5000, Status: StatusQueued}, nil)
	if _, _, err := env.mgr.OpenBytes(ctx, ch.ID, "q"); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("OpenBytes queued err = %v, want conflict", err)
	}
	// row with missing file -> NotFound.
	env.seedImage(ch.ID, Image{ID: "miss", Position: 6000, StoragePath: "images/" + ch.ID + "/gone.png", MIME: "image/png"}, nil)
	if _, _, err := env.mgr.OpenBytes(ctx, ch.ID, "miss"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("OpenBytes missing file err = %v, want not_found", err)
	}
}

func TestBranchHookCopiesMediaRollsBackAndDeleteChat(t *testing.T) {
	env := newTestEnv(t)
	ctx := context.Background()
	src := env.createChat("branch-src")
	r1 := env.appendRow(src.ID, "user", "u1", posPtr(1000))
	r2 := env.appendRow(src.ID, "assistant", "a1", posPtr(2000))
	r3 := env.appendRow(src.ID, "user", "u2", posPtr(3000))

	img1 := env.seedImage(src.ID, Image{
		ID: "img1", Position: 2500, AnchorTurnID: &r1.ID, VariantOf: "root1",
		Status: StatusReady, Prompt: "p1", Width: 512, Height: 512, Seed: 9, Steps: 20, Cfg: 7,
		Provider: "openai", Model: "m1",
	}, []byte("PNGDATA1"))
	img2 := env.seedImage(src.ID, Image{ID: "img2", Position: 1500, Status: StatusReady}, nil)
	env.seedImage(src.ID, Image{ID: "img3", Position: 2501, Status: StatusReady}, []byte("EXCLUDED"))
	excludedAnchor := env.seedImage(src.ID, Image{ID: "img4", Position: 4000, AnchorTurnID: &r3.ID, Status: StatusReady}, []byte("EXCLUDED2"))
	// Anchored to copied row but positioned after through: included by anchor.
	afterAnchor := env.seedImage(src.ID, Image{ID: "img5", Position: 5000, AnchorTurnID: &r2.ID, Status: StatusReady}, []byte("INCLUDED"))
	_ = img2
	_ = excludedAnchor
	_ = afterAnchor

	destID := "destbranch"
	srcSess, err := env.store.Acquire(ctx, src.ID)
	if err != nil {
		t.Fatalf("acquire src: %v", err)
	}
	destSess, err := env.store.Acquire(ctx, destID)
	if err != nil {
		srcSess.Release()
		t.Fatalf("acquire dest: %v", err)
	}
	hookIn := chat.BranchHookTx{
		SourceChatID: src.ID, DestChatID: destID,
		ThroughRowID: r2.ID, ThroughPosition: r2.Position,
		CopiedRowIDs: []string{r1.ID, r2.ID},
	}
	hookErr := srcSess.DB.Read(ctx, func(srcTx storage.Tx) error {
		return destSess.DB.Write(ctx, func(dstTx storage.Tx) error {
			hookIn.SourceTx = srcTx
			hookIn.DestTx = dstTx
			return env.mgr.BranchHookTx(ctx, hookIn)
		})
	})
	destSess.Release()
	srcSess.Release()
	if hookErr != nil {
		t.Fatalf("BranchHookTx: %v", hookErr)
	}

	destImages := env.rawImages(destID)
	if len(destImages) != 3 {
		t.Fatalf("dest images = %d, want 3: %+v", len(destImages), destImages)
	}
	byID := map[string]Image{}
	for _, img := range destImages {
		byID[img.ID] = img
	}
	copied1, ok := byID["img1"]
	if !ok {
		t.Fatalf("img1 not copied: %+v", destImages)
	}
	if copied1.Position != 2500 || copied1.AnchorTurnID == nil || *copied1.AnchorTurnID != r1.ID ||
		copied1.VariantOf != "root1" || copied1.Prompt != "p1" || copied1.Width != 512 ||
		copied1.Seed != 9 || copied1.Steps != 20 || copied1.Cfg != 7 ||
		copied1.Provider != "openai" || copied1.Model != "m1" ||
		copied1.CreatedAt != img1.CreatedAt || copied1.UpdatedAt != img1.UpdatedAt ||
		copied1.Revision != img1.Revision {
		t.Fatalf("copied img1 = %+v, source = %+v", copied1, img1)
	}
	wantRel, _ := media.ChatImageRelPath(destID, "img1", "png")
	if copied1.StoragePath != wantRel {
		t.Fatalf("copied storage path = %q, want %q", copied1.StoragePath, wantRel)
	}
	f, _, err := env.mediaStore.Open(ctx, copied1.StoragePath)
	if err != nil {
		t.Fatalf("open copied file: %v", err)
	}
	raw, _ := io.ReadAll(f)
	_ = f.Close()
	if string(raw) != "PNGDATA1" {
		t.Fatalf("copied bytes = %q", raw)
	}
	// Source bytes remain.
	if _, err := os.Stat(filepath.Join(env.mediaStore.Root(), filepath.FromSlash(img1.StoragePath))); err != nil {
		t.Fatalf("source bytes removed: %v", err)
	}
	if _, ok := byID["img2"]; !ok {
		t.Fatalf("img2 (position <= through) not copied")
	}
	if _, ok := byID["img5"]; !ok {
		t.Fatalf("img5 (anchored to copied row) not copied")
	}
	if _, ok := byID["img3"]; ok {
		t.Fatalf("img3 (after through) copied")
	}
	if _, ok := byID["img4"]; ok {
		t.Fatalf("img4 (anchor row not copied, after through) copied")
	}

	// Rollback removes the destination owner dir (idempotent).
	env.mgr.RollbackBranch(ctx, chat.BranchHookInfo{DestChatID: destID})
	env.mgr.RollbackBranch(ctx, chat.BranchHookInfo{DestChatID: destID})
	if _, err := os.Stat(filepath.Join(env.mediaStore.Root(), "images", destID)); !os.IsNotExist(err) {
		t.Fatalf("dest owner dir still exists after rollback: %v", err)
	}
	if f, _, err := env.mediaStore.Open(ctx, img1.StoragePath); err != nil {
		t.Fatalf("rollback touched source bytes: %v", err)
	} else {
		_ = f.Close()
	}

	// DeleteChat removes owner bytes and is idempotent.
	if err := env.mgr.DeleteChat(ctx, src.ID); err != nil {
		t.Fatalf("DeleteChat: %v", err)
	}
	if err := env.mgr.DeleteChat(ctx, src.ID); err != nil {
		t.Fatalf("DeleteChat second: %v", err)
	}
	if _, err := os.Stat(filepath.Join(env.mediaStore.Root(), "images", src.ID)); !os.IsNotExist(err) {
		t.Fatalf("source owner dir still exists after delete")
	}
}

func TestBranchHookErrorCompensatesDestinationDir(t *testing.T) {
	env := newTestEnv(t)
	ctx := context.Background()
	src := env.createChat("branch-fail")
	r1 := env.appendRow(src.ID, "user", "u1", posPtr(1000))
	// Storage path points at a missing file so Copy fails after partial work.
	env.seedImage(src.ID, Image{
		ID: "broken", Position: 500, AnchorTurnID: &r1.ID, Status: StatusReady,
		StoragePath: "images/" + src.ID + "/broken.png", MIME: "image/png",
	}, nil)
	destID := "destfail"
	// Pre-create a destination file to prove compensating cleanup removes the dir.
	if err := env.mediaStore.Write(ctx, "images/"+destID+"/stale.png", testPNG); err != nil {
		t.Fatalf("seed stale dest: %v", err)
	}
	srcSess, err := env.store.Acquire(ctx, src.ID)
	if err != nil {
		t.Fatal(err)
	}
	destSess, err := env.store.Acquire(ctx, destID)
	if err != nil {
		srcSess.Release()
		t.Fatal(err)
	}
	hookErr := srcSess.DB.Read(ctx, func(srcTx storage.Tx) error {
		return destSess.DB.Write(ctx, func(dstTx storage.Tx) error {
			return env.mgr.BranchHookTx(ctx, chat.BranchHookTx{
				SourceChatID: src.ID, DestChatID: destID,
				ThroughRowID: r1.ID, ThroughPosition: r1.Position,
				CopiedRowIDs: []string{r1.ID}, SourceTx: srcTx, DestTx: dstTx,
			})
		})
	})
	destSess.Release()
	srcSess.Release()
	if hookErr == nil {
		t.Fatalf("BranchHookTx succeeded with missing source file")
	}
	if !apperr.Is(hookErr, apperr.CodeNotFound) && !errors.Is(hookErr, os.ErrNotExist) {
		t.Fatalf("BranchHookTx err = %v", hookErr)
	}
	if _, err := os.Stat(filepath.Join(env.mediaStore.Root(), "images", destID)); !os.IsNotExist(err) {
		t.Fatalf("dest dir not cleaned after copy error")
	}
	// Transaction rollback happened via dest write callback error.
	if imgs := env.rawImages(destID); len(imgs) != 0 {
		t.Fatalf("dest rows = %+v, want none", imgs)
	}
}

func TestRecoverMarksInterruptedImagesJobLost(t *testing.T) {
	env := newTestEnv(t)
	ctx := context.Background()
	c1 := env.createChat("recover1")
	c2 := env.createChat("recover2")
	cMissing := env.createChat("recover-missing")
	if err := env.store.Delete(ctx, cMissing.ID); err != nil {
		t.Fatalf("delete chat data: %v", err)
	}
	env.seedImage(c1.ID, Image{ID: "queued1", Position: 1000, Status: StatusQueued}, nil)
	env.seedImage(c1.ID, Image{ID: "gen1", Position: 2000, Status: StatusGenerating}, nil)
	ready := env.seedImage(c1.ID, Image{ID: "ready1", Position: 3000, Status: StatusReady}, nil)
	env.seedImage(c2.ID, Image{ID: "gen2", Position: 1000, Status: StatusGenerating}, nil)

	env.clock.Advance(5000)
	if err := env.mgr.Recover(ctx); err != nil {
		t.Fatalf("Recover: %v", err)
	}
	imgs1 := env.rawImages(c1.ID)
	byID := map[string]Image{}
	for _, img := range imgs1 {
		byID[img.ID] = img
	}
	for _, id := range []string{"queued1", "gen1"} {
		img := byID[id]
		if img.Status != StatusError || img.Error != "job_lost" || img.Revision != 2 {
			t.Fatalf("recovered %s = %+v", id, img)
		}
	}
	// ready untouched.
	if byID["ready1"].Status != StatusReady || byID["ready1"].Revision != ready.Revision {
		t.Fatalf("ready row changed: %+v", byID["ready1"])
	}
	imgs2 := env.rawImages(c2.ID)
	if len(imgs2) != 1 || imgs2[0].Status != StatusError || imgs2[0].Error != "job_lost" {
		t.Fatalf("chat2 recovered = %+v", imgs2)
	}
	// Idempotent second pass.
	revAfter := byID["queued1"].Revision
	if err := env.mgr.Recover(ctx); err != nil {
		t.Fatalf("Recover second: %v", err)
	}
	for _, img := range env.rawImages(c1.ID) {
		if img.ID == "queued1" && img.Revision != revAfter {
			t.Fatalf("second Recover bumped revision %d -> %d", revAfter, img.Revision)
		}
	}
}
