package images

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"strings"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/macros"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// Run implements generation.Executor for chat image/regenerate jobs
// (KindImage) and entity image jobs (KindEntityImage). The core emits start;
// Run emits artifact events for every committed row transition.
func (m *Manager) Run(ctx context.Context, job *generation.JobHandle) (map[string]any, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if job == nil {
		return nil, apperr.Internal(errors.New("images: job handle is nil"))
	}
	switch job.Kind() {
	case generation.KindImage:
		return m.runChatImage(ctx, job)
	case generation.KindEntityImage:
		return m.runEntityImage(ctx, job)
	default:
		return nil, apperr.NotConfigured("images: unsupported job kind " + string(job.Kind()))
	}
}

// --- chat image pipeline ---

func (m *Manager) runChatImage(ctx context.Context, job *generation.JobHandle) (map[string]any, error) {
	owner := job.Owner()
	if owner.Kind != generation.OwnerChat {
		return nil, apperr.Validation("invalid owner", "chat image job requires a chat owner")
	}
	chatID := strings.TrimSpace(job.ChatID())
	if chatID == "" {
		chatID = strings.TrimSpace(owner.ID)
	}
	if chatID == "" {
		return nil, apperr.Validation("invalid owner", "chat id is required")
	}
	if err := requireChat(m); err != nil {
		return nil, err
	}
	if err := requireStore(m); err != nil {
		return nil, err
	}

	var (
		payload      generation.ImagePayload
		regen        generation.ImageRegeneratePayload
		overrides    generation.ImageOverrides
		isRegenerate bool
	)
	switch job.ActionType() {
	case "image":
		p, err := generation.DecodeImagePayload(job.Payload())
		if err != nil {
			return nil, err
		}
		payload = p
	case "image.regenerate":
		rp, ov, err := generation.DecodeImageRegeneratePayload(job.Payload())
		if err != nil {
			return nil, err
		}
		regen = rp
		overrides = ov
		isRegenerate = true
	default:
		return nil, apperr.Validation("invalid action type", "unsupported chat image action type "+job.ActionType())
	}

	var admission *generation.ImageAdmissionSnapshot
	if isRegenerate {
		admission = regen.Snapshot
	} else {
		admission = payload.Snapshot
	}
	admit, err := admissionSnapshot(admission, nil)
	if err != nil {
		return nil, err
	}
	connID := admit.ConnectionID
	snap, err := m.resolveImageConnection(ctx, connID)
	if err != nil {
		return nil, err
	}
	if payload.ReplyRowID != "" && m.deps.ImagesToday != nil {
		// Nobody asked for it by hand: the chat goes on without it.
		made, limit, err := m.deps.ImagesToday(ctx, connID)
		if err != nil {
			return nil, err
		}
		if limit > 0 && made >= limit {
			job.AddAttemptError("", "daily_maximum", fmt.Sprintf("No picture: the connection's maximum of %d a day is reached", limit))
			return nil, nil
		}
	}

	// Create the queued row in one chat write transaction. An in-place
	// regenerate creates none and works on a copy of its source row.
	inPlace := isRegenerate && regen.InPlace
	now := m.nowMs()
	var created Image
	writeErr := m.deps.Chat.WriteTx(ctx, chatID, func(tx storage.Tx) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		pos, err := m.deps.Chat.NextHistoryPositionTx(ctx, chatID, tx)
		if err != nil {
			return err
		}
		if !isRegenerate {
			mode, err := generation.NormalizeImageMode(payload.Mode)
			if err != nil {
				return err
			}
			if mode == "raw" && strings.TrimSpace(payload.Prompt) == "" {
				return apperr.Validation("invalid action payload", "raw mode requires a prompt")
			}
			anchor, err := m.resolveAnchorTx(ctx, tx, payload.AnchorTurnID, nil, false)
			if err != nil {
				return err
			}
			variantOf := strings.TrimSpace(payload.VariantOf)
			if variantOf != "" {
				root, err := variantRootTx(ctx, tx, variantOf)
				if err != nil {
					return err
				}
				variantOf = root
			}
			replyRow := strings.TrimSpace(payload.ReplyRowID)
			if replyRow != "" {
				if shown, err := m.deps.Chat.ShowsPictureTx(ctx, tx, replyRow, payload.ID); err != nil {
					return err
				} else if !shown {
					return context.Canceled // the reply shows another version meanwhile
				}
			}
			row := newImageRow(now)
			row.ID = cmp.Or(payload.ID, row.ID)
			row.ReplyRowID = replyRow
			row.Tags = payload.Tags
			row.Position = pos
			row.AnchorTurnID = anchor
			row.VariantOf = variantOf
			row.Origin = originForMode(mode)
			row.WithoutAvatars = payload.WithoutAvatars
			row.Background = payload.Background
			row.Prompt = strings.TrimSpace(payload.Prompt)
			row.Negative = strings.TrimSpace(payload.Negative)
			row.Focus = strings.TrimSpace(payload.Focus)
			row.Width = firstPositive(payload.Width, admit.Width)
			row.Height = firstPositive(payload.Height, admit.Height)
			row.Seed = payload.Seed
			row.Steps = firstPositive(payload.Steps, admit.Steps)
			row.Cfg = firstPositiveFloat(payload.Cfg, admit.Cfg)
			if err := insertImageTx(ctx, tx, &row); err != nil {
				return err
			}
			created = row
			return nil
		}

		source, err := getImageTx(ctx, tx, regen.ImageID)
		if apperr.Is(err, apperr.CodeNotFound) {
			// Deleted while the action waited in the queue.
			return apperr.NotFound("the image to regenerate was deleted")
		}
		if err != nil {
			return err
		}
		if inPlace && isActiveImageStatus(source.Status) {
			return imageActiveConflict(source)
		}
		anchor, err := m.resolveRegenerateAnchorTx(ctx, tx, source, overrides)
		if err != nil {
			return err
		}
		mode, err := effectiveModeForRegenerate(source, overrides)
		if err != nil {
			return err
		}
		row := source
		row.ReplyRowID = "" // made by the user now
		applyOverridesToRow(&row, overrides)
		prompt := row.Prompt
		if overrides.Prompt == nil {
			prompt = source.Prompt
		} else {
			prompt = *overrides.Prompt
		}
		if mode == "raw" && strings.TrimSpace(prompt) == "" {
			return apperr.Validation("invalid action payload", "raw mode requires a prompt")
		}
		if inPlace {
			// The stored row keeps its picture until the new one is ready.
			row.Origin = originForMode(mode)
			row.Prompt = strings.TrimSpace(prompt)
			created = row
			return nil
		}
		root := imageGroupRoot(source)
		row.ID = newImageRow(now).ID
		row.ShortID = ""
		row.Position = pos
		row.AnchorTurnID = anchor
		row.VariantOf = root
		row.Origin = originForMode(mode)
		row.Prompt = strings.TrimSpace(prompt)
		row.Status = StatusQueued
		row.StoragePath = ""
		row.MIME = ""
		row.Error = ""
		row.CreatedAt = now
		row.UpdatedAt = now
		row.Revision = 1
		if err := insertImageTx(ctx, tx, &row); err != nil {
			return err
		}
		created = row
		return nil
	})
	if writeErr != nil {
		return nil, writeErr
	}
	job.SetImageID(created.ID)
	row := created
	fail := func(cause error) (map[string]any, error) {
		if inPlace {
			code, msg := errorCodeMessage(cause)
			job.AddAttemptError("image", code, msg)
			return nil, cause
		}
		return m.failImage(ctx, chatID, created.ID, cause, job)
	}
	cancel := func() error {
		if inPlace {
			return cancelErr(ctx)
		}
		return m.cancelImage(ctx, chatID, created.ID, job)
	}
	if !inPlace {
		job.EmitArtifact("image", created)
	}

	if ctx.Err() != nil {
		return nil, cancel()
	}

	// queued -> generating
	if !inPlace {
		generatingRow, matched, err := m.transitionStatus(ctx, chatID, created.ID, StatusQueued, StatusGenerating)
		if err != nil {
			return nil, err
		}
		if !matched {
			return nil, m.transitionMiss(ctx, chatID, created.ID)
		}
		row = generatingRow
	}
	job.SetPhase("generating")
	if !inPlace {
		job.EmitArtifact("image", row)
	}

	// Prompt resolution: explicit/raw skips textgen; empty triggers chat textgen.
	prompt := strings.TrimSpace(row.Prompt)
	if prompt == "" {
		if row.Origin == OriginRaw {
			return fail(apperr.Validation("invalid action payload", "raw mode requires a prompt"))
		}
		if ctx.Err() != nil {
			return nil, cancel()
		}
		resolved, terr := m.resolveChatPrompt(ctx, job, chatID, row, admit)
		if terr != nil {
			if ctx.Err() != nil || errors.Is(terr, context.Canceled) {
				return nil, cancel()
			}
			return fail(terr)
		}
		prompt = resolved
		if row.ReplyRowID != "" {
			// Do not pay for a picture of a version that is no longer shown.
			if hidden, err := m.pictureHidden(ctx, chatID, row.ReplyRowID, row.ID); err == nil && hidden {
				cancelled := cancel()
				ctx := context.WithoutCancel(ctx)
				if now, err := m.Get(ctx, chatID, row.ID); err == nil {
					err = m.dropImage(ctx, job, now)
					return nil, errors.Join(cancelled, err)
				}
				return nil, cancelled
			}
		}
	} else if !isRegenerate && row.Origin != OriginRaw {
		// A regenerated picture sends the prompt exactly as the user saw it.
		if prompt, err = m.addChatLooks(ctx, chatID, prompt); err != nil {
			return fail(err)
		}
	}
	if ctx.Err() != nil {
		return nil, cancel()
	}

	// Persist resolved prompt and fields before the provider call.
	row.Prompt = prompt
	row.Provider = strings.TrimSpace(snap.Protocol)
	row.Model = strings.TrimSpace(snap.Model)
	if !inPlace {
		resolved, matched, err := m.persistResolved(ctx, chatID, row)
		if err != nil {
			return nil, err
		}
		if !matched {
			return nil, m.transitionMiss(ctx, chatID, row.ID)
		}
		row = resolved
		job.EmitArtifact("image", row)
	}
	if ctx.Err() != nil {
		return nil, cancel()
	}

	if m.deps.GenerateImage == nil {
		return fail(apperr.NotConfigured("image generation provider is not configured"))
	}
	cfg := row.Cfg
	var seed *int64
	if isRegenerate && overrides.Seed != nil {
		v := row.Seed
		seed = &v
	} else if row.Seed != 0 {
		v := row.Seed
		seed = &v
	}
	req := provider.GenerateImageRequest{
		ConnectionID: connID,
		Prompt:       row.Prompt,
		Negative:     row.Negative,
		Width:        row.Width,
		Height:       row.Height,
		Steps:        row.Steps,
		CFG:          &cfg,
		Seed:         seed,
		Style:        admit.Style,
	}
	var refs []AvatarReference
	if !row.Background { // it shows nobody
		refs, err = m.chatReferences(ctx, chatID, connID, row.Origin, row.Prompt, row.WithoutAvatars)
	}
	if err == nil {
		err = m.attach(ctx, &req, refs)
	}
	if err != nil {
		if ctx.Err() != nil {
			return nil, cancel()
		}
		return fail(err)
	}
	result, genErr := m.generateImage(ctx, job, snap, req)
	if genErr != nil {
		if ctx.Err() != nil || errors.Is(genErr, context.Canceled) {
			return nil, cancel()
		}
		return fail(genErr)
	}
	if ctx.Err() != nil {
		return nil, cancel()
	}
	if len(result.Images) == 0 {
		return fail(apperr.New(apperr.CodeUpstream, "image provider returned no images", nil))
	}
	generated := result.Images[0]
	if len(generated.Data) == 0 {
		return fail(apperr.New(apperr.CodeUpstream, "image provider returned empty image data", nil))
	}
	mime, ext, mimeErr := validateGeneratedImageData(generated.Data)
	if mimeErr != nil {
		return fail(mimeErr)
	}
	fileName := row.ID
	if inPlace {
		// A new name keeps the old picture intact until the row points here.
		fileName += "-" + library.NewID()
	}
	rel, err := media.ChatImageRelPath(chatID, fileName, ext)
	if err != nil {
		return fail(err)
	}
	if err := m.deps.Store.Write(ctx, rel, generated.Data); err != nil {
		settleCtx := context.WithoutCancel(ctx)
		_ = m.deps.Store.Delete(settleCtx, rel)
		if ctx.Err() != nil || errors.Is(err, context.Canceled) {
			return nil, cancel()
		}
		return fail(err)
	}
	settleCtx := context.WithoutCancel(ctx)
	if ctx.Err() != nil {
		_ = m.deps.Store.Delete(settleCtx, rel)
		return nil, cancel()
	}

	finalProvider := strings.TrimSpace(result.Provider)
	if finalProvider == "" {
		finalProvider = row.Provider
	}
	finalModel := strings.TrimSpace(result.Model)
	if finalModel == "" {
		finalModel = row.Model
	}
	row.Provider = finalProvider
	row.Model = finalModel
	replacedPath := row.StoragePath
	row.StoragePath = rel
	row.MIME = mime
	if inPlace {
		return m.commitInPlace(settleCtx, job, chatID, row, replacedPath)
	}

	var ready Image
	readyMatched := false
	readyErr := m.deps.Chat.WriteTx(settleCtx, chatID, func(tx storage.Tx) error {
		now := m.nowMs()
		ok, uerr := storage.ExecCAS(settleCtx, tx,
			`UPDATE chat_image SET status = 'ready', prompt = ?, negative = ?, focus = ?, width = ?,
			 height = ?, seed = ?, steps = ?, cfg = ?, provider = ?, model = ?,
			 storage_path = ?, mime = ?, error = '', updated_at = ?, revision = revision + 1
			 WHERE id = ? AND status = 'generating'`,
			row.Prompt, row.Negative, row.Focus, row.Width, row.Height, row.Seed, row.Steps, row.Cfg,
			row.Provider, row.Model, row.StoragePath, row.MIME, now, row.ID)
		if uerr != nil {
			return uerr
		}
		if !ok {
			return nil
		}
		readyMatched = true
		img, gerr := getImageTx(settleCtx, tx, row.ID)
		if gerr != nil {
			return gerr
		}
		ready = img
		return nil
	})
	if readyErr != nil {
		_ = m.deps.Store.Delete(settleCtx, rel)
		return nil, readyErr
	}
	if !readyMatched {
		// Late finish after cancel/delete: never overwrite; remove orphan bytes.
		_ = m.deps.Store.Delete(settleCtx, rel)
		cur, gerr := m.Get(settleCtx, chatID, row.ID)
		if gerr == nil && cur.Status == StatusCancelled {
			return nil, cancelErr(ctx)
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, context.Canceled
	}
	job.EmitArtifact("image", ready)
	return map[string]any{"image_id": ready.ID, "status": StatusReady}, nil
}

// commitInPlace points an existing row at its new picture and removes the old
// file. The id, position, anchor, and variant group stay as they are. A row that
// was deleted, or whose picture was replaced meanwhile, is left alone and the
// new bytes are dropped.
func (m *Manager) commitInPlace(ctx context.Context, job *generation.JobHandle, chatID string, row Image, replacedPath string) (map[string]any, error) {
	var ready Image
	err := m.deps.Chat.WriteTx(ctx, chatID, func(tx storage.Tx) error {
		ok, err := storage.ExecCAS(ctx, tx,
			`UPDATE chat_image SET status = 'ready', origin = ?, reply_row_id = '', prompt = ?, negative = ?, focus = ?, width = ?,
			 height = ?, seed = ?, steps = ?, cfg = ?, provider = ?, model = ?,
			 storage_path = ?, mime = ?, error = '', updated_at = ?, revision = revision + 1
			 WHERE id = ? AND storage_path = ? AND status NOT IN ('queued', 'generating')`,
			row.Origin, row.Prompt, row.Negative, row.Focus, row.Width, row.Height, row.Seed, row.Steps, row.Cfg,
			row.Provider, row.Model, row.StoragePath, row.MIME, m.nowMs(), row.ID, replacedPath)
		if err != nil {
			return err
		}
		current, err := getImageTx(ctx, tx, row.ID)
		if apperr.Is(err, apperr.CodeNotFound) {
			return apperr.NotFound("the image to regenerate was deleted")
		}
		if err != nil {
			return err
		}
		if !ok {
			return apperr.Conflict("image state changed", current)
		}
		ready = current
		return nil
	})
	if err != nil {
		_ = m.deps.Store.Delete(ctx, row.StoragePath)
		return nil, err
	}
	if replacedPath != "" {
		if derr := m.deps.Store.Delete(ctx, replacedPath); derr != nil {
			m.logger.Error("images: delete replaced image bytes failed", "path", replacedPath, "error", derr)
		}
	}
	job.EmitArtifact("image", ready)
	return map[string]any{"image_id": ready.ID, "status": StatusReady}, nil
}

// generateImage makes the image call under the job's shared provider limits.
func (m *Manager) generateImage(ctx context.Context, job *generation.JobHandle, conn provider.ConnectionSnapshot, req provider.GenerateImageRequest) (provider.GenerateImageResult, error) {
	req.OnProgress = func(p api.ImageProgress) { job.SetImageProgress(p.Done, p.Ahead) }
	req.Tag = provider.CallTag{ChatID: job.ChatID(), JobID: job.ID(), Purpose: "image"}
	var result provider.GenerateImageResult
	err := job.ProviderCall(ctx, conn.ProviderIdentityKey, func(ctx context.Context) error {
		var err error
		result, err = m.deps.GenerateImage(ctx, req)
		return err
	})
	return result, err
}

// validateGeneratedImageData enforces the media store's closed image MIME set
// (media owns the allowlist) and maps unsupported provider bytes to a stable
// typed upstream error.
func validateGeneratedImageData(data []byte) (mime, ext string, err error) {
	mime, ok := media.DetectImageMIME(data)
	if !ok {
		return "", "", apperr.New(apperr.CodeUpstream, "image provider returned an unsupported image type", nil)
	}
	ext, ok = media.MIMEExt(mime)
	if !ok {
		return "", "", apperr.New(apperr.CodeUpstream, "image provider returned an unsupported image type", nil)
	}
	return mime, ext, nil
}

func firstPositive(v, fallback int) int {
	if v > 0 {
		return v
	}
	return fallback
}

func firstPositiveFloat(v, fallback float64) float64 {
	if v > 0 {
		return v
	}
	return fallback
}

func (m *Manager) transitionStatus(ctx context.Context, chatID, id, from, to string) (Image, bool, error) {
	settleCtx := context.WithoutCancel(ctx)
	var updated Image
	matched := false
	err := m.deps.Chat.WriteTx(settleCtx, chatID, func(tx storage.Tx) error {
		now := m.nowMs()
		ok, uerr := storage.ExecCAS(settleCtx, tx,
			`UPDATE chat_image SET status = ?, updated_at = ?, revision = revision + 1
			 WHERE id = ? AND status = ?`, to, now, id, from)
		if uerr != nil {
			return uerr
		}
		if !ok {
			return nil
		}
		matched = true
		img, gerr := getImageTx(settleCtx, tx, id)
		if gerr != nil {
			return gerr
		}
		updated = img
		return nil
	})
	return updated, matched, err
}

func (m *Manager) transitionMiss(ctx context.Context, chatID, id string) error {
	settleCtx := context.WithoutCancel(ctx)
	cur, err := m.Get(settleCtx, chatID, id)
	if err == nil && cur.Status == StatusCancelled {
		return cancelErr(ctx)
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		if apperr.Is(err, apperr.CodeNotFound) {
			return context.Canceled
		}
		return err
	}
	return apperr.Conflict("image state changed", cur)
}

func (m *Manager) persistResolved(ctx context.Context, chatID string, row Image) (Image, bool, error) {
	settleCtx := context.WithoutCancel(ctx)
	var updated Image
	matched := false
	err := m.deps.Chat.WriteTx(settleCtx, chatID, func(tx storage.Tx) error {
		now := m.nowMs()
		ok, uerr := storage.ExecCAS(settleCtx, tx,
			`UPDATE chat_image SET prompt = ?, negative = ?, focus = ?, width = ?, height = ?, seed = ?,
			 steps = ?, cfg = ?, provider = ?, model = ?, updated_at = ?, revision = revision + 1
			 WHERE id = ? AND status = 'generating'`,
			row.Prompt, row.Negative, row.Focus, row.Width, row.Height, row.Seed,
			row.Steps, row.Cfg, row.Provider, row.Model, now, row.ID)
		if uerr != nil {
			return uerr
		}
		if !ok {
			return nil
		}
		matched = true
		img, gerr := getImageTx(settleCtx, tx, row.ID)
		if gerr != nil {
			return gerr
		}
		updated = img
		return nil
	})
	return updated, matched, err
}

func (m *Manager) failImage(ctx context.Context, chatID, id string, cause error, job *generation.JobHandle) (map[string]any, error) {
	code, msg := errorCodeMessage(cause)
	settleCtx := context.WithoutCancel(ctx)
	var updated Image
	matched := false
	err := m.deps.Chat.WriteTx(settleCtx, chatID, func(tx storage.Tx) error {
		now := m.nowMs()
		ok, uerr := storage.ExecCAS(settleCtx, tx,
			`UPDATE chat_image SET status = 'error', error = ?, updated_at = ?, revision = revision + 1
			 WHERE id = ? AND status IN ('queued', 'generating')`, msg, now, id)
		if uerr != nil {
			return uerr
		}
		if !ok {
			return nil
		}
		matched = true
		img, gerr := getImageTx(settleCtx, tx, id)
		if gerr != nil {
			return gerr
		}
		updated = img
		return nil
	})
	if err != nil {
		return nil, err
	}
	if matched {
		job.EmitArtifact("image", updated)
		job.AddAttemptError("image", code, msg)
		return nil, cause
	}
	cur, gerr := m.Get(settleCtx, chatID, id)
	if gerr == nil && cur.Status == StatusCancelled {
		return nil, cancelErr(ctx)
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if gerr != nil && apperr.Is(gerr, apperr.CodeNotFound) {
		return nil, context.Canceled
	}
	return nil, cause
}

func (m *Manager) cancelImage(ctx context.Context, chatID, id string, job *generation.JobHandle) error {
	settleCtx := context.WithoutCancel(ctx)
	var updated Image
	matched := false
	err := m.deps.Chat.WriteTx(settleCtx, chatID, func(tx storage.Tx) error {
		now := m.nowMs()
		ok, uerr := storage.ExecCAS(settleCtx, tx,
			`UPDATE chat_image SET status = 'cancelled', error = '', updated_at = ?, revision = revision + 1
			 WHERE id = ? AND status IN ('queued', 'generating')`, now, id)
		if uerr != nil {
			return uerr
		}
		if !ok {
			return nil
		}
		matched = true
		img, gerr := getImageTx(settleCtx, tx, id)
		if gerr != nil {
			return gerr
		}
		updated = img
		return nil
	})
	if err != nil {
		if ctx != nil && ctx.Err() != nil {
			return ctx.Err()
		}
		return err
	}
	if matched {
		job.EmitArtifact("image", updated)
	}
	return cancelErr(ctx)
}

// --- chat two-step textgen ---

type snapshotSource struct {
	snap scroll.Snapshot
}

func (s snapshotSource) Snapshot(_ context.Context, _ string) (scroll.Snapshot, error) {
	return s.snap, nil
}

func capTextgenSnapshot(snap scroll.Snapshot, settings ImageSettings) (scroll.Snapshot, error) {
	// The prompt is built for the writer's own context size; the chat's
	// override belongs to the chat's prompt.
	snap.Settings.MaxTokens = nil
	if settings.MaxTurns > 0 && len(snap.Rows) > 0 {
		grouping, err := scroll.ResolveGrouping(
			scroll.Window{Profile: scroll.ProfileImageTextgen},
			snap.Settings, snap.Scroll, scroll.ProfileImageTextgen)
		if err != nil {
			return snap, err
		}
		groups := scroll.GroupRows(snap.Rows, grouping)
		if len(groups) > settings.MaxTurns {
			kept := groups[len(groups)-settings.MaxTurns:]
			rows := make([]scroll.Row, 0)
			for _, group := range kept {
				rows = append(rows, group...)
			}
			snap.Rows = rows
		}
	}
	return snap, nil
}

func (m *Manager) resolveChatPrompt(ctx context.Context, job *generation.JobHandle, chatID string, row Image, admit generation.ImageAdmissionSnapshot) (string, error) {
	chatConnID := strings.TrimSpace(admit.TextgenConnectionID)
	if chatConnID == "" {
		return "", apperr.NotConfigured("image textgen connection is not configured")
	}
	if m.deps.ScrollConnection == nil || m.deps.Scroll == nil ||
		m.deps.PromptSource == nil || m.deps.GenerateText == nil || m.deps.ResolveConnection == nil {
		return "", apperr.NotConfigured("image textgen pipeline is not configured")
	}
	scrollConn, err := m.deps.ScrollConnection(ctx, chatConnID)
	if err != nil {
		return "", err
	}
	snap, err := m.deps.PromptSource.Snapshot(ctx, chatID)
	if err != nil {
		return "", err
	}
	snap.Rows = rowsThroughReply(snap.Rows, row.ReplyRowID)
	// Use the admission snapshot for the image prompt pieces and effective
	// style so later profile/chat edits never alter an admitted job.
	snap.ImagePrompts.Style = admit.Style
	snap.ImagePrompts.Pre = admit.PromptPre
	snap.ImagePrompts.Post = admit.PromptPost
	full := snap
	snap, err = capTextgenSnapshot(snap, ImageSettings{MaxTokens: admit.MaxTokens, MaxTurns: admit.MaxTurns})
	if err != nil {
		return "", err
	}
	if row.Background {
		snap.ImagePrompts.Focus, full.ImagePrompts.Focus = admit.Focus, admit.Focus
	} else {
		snap.ImagePrompts.Characters = writerLooks(snap)
		full.ImagePrompts.Characters = snap.ImagePrompts.Characters
	}
	win := scroll.Window{
		ChatID:  chatID,
		ConnID:  chatConnID,
		Profile: scroll.ProfileImageTextgen,
		Surface: promptscope.User,
		ScopeID: promptscope.ScopeImage,
		Main:    scroll.Main{},
	}
	payload, err := m.deps.Scroll.Pull(ctx, snapshotSource{snap: snap}, scroll.PullRequest{
		Window:     win,
		Connection: scrollConn,
	})
	if err != nil {
		return "", err
	}
	blocks := append(append([]scroll.Block(nil), payload.Blocks...), payload.Main...)
	rules := imageRenderRules(snap)
	req := provider.OpenChatRequest{
		ConnectionID: chatConnID, Tag: provider.CallTag{ChatID: chatID, Purpose: "image_prompt"},
	}
	// The prompt writer runs on a text connection, so it takes its turn in the
	// queue there and hands the job back to the image connection afterwards.
	textConn, err := m.deps.ResolveConnection(ctx, chatConnID)
	if err != nil {
		return "", err
	}
	onReply := false
	if m.deps.ShareReplyPrompt != nil {
		shared, ok, err := m.deps.Scroll.ImagePromptOnReply(ctx, snapshotSource{snap: full}, chatID, chatConnID, scrollConn)
		if err != nil {
			return "", err
		}
		if onReply = ok && m.deps.ShareReplyPrompt(textConn, scrollConn, shared, payload.TotalTokens); onReply {
			blocks, rules = shared.Blocks, shared.Rules
			req.PromptCacheKey, req.Breakpoints = shared.PromptCacheKey, shared.Breakpoints
		}
	}
	req.ContextSize = payload.MaxWindow
	if admit.MaxTokens > 0 {
		limit := admit.MaxTokens
		req.Overrides = &provider.ChatOptionOverrides{MaxTokens: &limit}
	}
	for _, msg := range scroll.RenderMessages(blocks, rules) {
		req.Messages = append(req.Messages, api.Message{Role: msg.Role, Content: msg.Content, CacheBreaks: msg.CacheBreaks})
	}
	done, err := job.CallOn(ctx, generation.SnapshotHint(textConn))
	if err != nil {
		return "", err
	}
	var written provider.ChatResult
	err = job.ProviderCall(ctx, textConn.ProviderIdentityKey, func(ctx context.Context) error {
		var err error
		written, err = m.deps.GenerateText(ctx, req)
		return err
	})
	if derr := done(); err == nil {
		err = derr
	}
	if err != nil {
		return "", err
	}
	if responseID := strings.TrimSpace(written.ResponseID); responseID != "" && !onReply {
		if key, kerr := scroll.ResolveEntryKey(win, snap, scrollConn); kerr == nil {
			m.deps.Scroll.RecordResponse(key, responseID)
		}
	}
	trimmed := strings.TrimSpace(written.Text)
	if trimmed == "" {
		return "", apperr.New(apperr.CodeUpstream, "image prompt generation returned empty text", nil)
	}
	return trimmed, nil
}

func imageRosterNames(roster scroll.PartyRoster) ([]string, bool) {
	names := make([]string, 0, len(roster.Members))
	hasUser := false
	for i, member := range roster.Members {
		name := strings.TrimSpace(roster.Names[member.ID])
		if name == "" {
			name = strings.TrimSpace(member.Name)
		}
		names = append(names, name)
		if i == 0 && member.IsUser {
			hasUser = true
		}
	}
	return names, hasUser
}

func cloneStringMap(in map[string]string) map[string]string {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string]string, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

func imageRenderRules(snap scroll.Snapshot) scroll.RenderRules {
	user := strings.TrimSpace(snap.Settings.UserDisplayName)
	universe := strings.TrimSpace(snap.Settings.UniverseDisplayName)
	if universe == "" && snap.Card != nil {
		universe = strings.TrimSpace(snap.Card.Name)
	}
	roster, hasUser := imageRosterNames(snap.Party)
	engine := scroll.CompileRules(snap, user, universe)
	return scroll.RenderRules{
		User:       user,
		Universe:   universe,
		Self:       "",
		ImageModel: snap.ImageModel,
		Roster:     roster,
		HasUser:    hasUser,
		FinalRole:  snap.FinalRole,
		Regex:      engine,
		Names:      cloneStringMap(snap.Party.Names),
	}
}

// --- entity image flow ---

// buildEntityPrompt describes one card for a picture. The user can read and
// change it before it is sent, so it only has to be a good start. The profile's
// image prompt texts are for the model that writes prompts and stay out.
func buildEntityPrompt(info EntityDetails, style string) string {
	first := "Portrait of"
	if info.World {
		first = "Illustration of"
	}
	name := strings.TrimSpace(info.Name)
	if name == "" {
		name = "a character"
		if info.World {
			name = "a story world"
		}
	}
	about := []string{info.Description, info.Note, info.Setting}
	if look := info.look(); look.Text != "" {
		about = []string{look.Text}
	}
	parts := []string{first + " " + name}
	for _, part := range append(about, style) {
		if part = strings.TrimSpace(part); part != "" {
			parts = append(parts, part)
		}
	}
	prompt := macros.ExpandSelf(strings.Join(parts, "\n"), name)
	return withLooks(prompt, looksFor(info.Cast, prompt, false))
}

// CardPrompt is what the picture dialog of a card starts with.
type CardPrompt struct {
	Prompt string `json:"prompt"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

// CardPrompt builds the picture prompt of a card as it stands, saved or not.
func (m *Manager) CardPrompt(ctx context.Context, info EntityDetails) (CardPrompt, error) {
	admit, err := m.entityAdmissionSnapshot(ctx, info, "")
	if err != nil {
		return CardPrompt{}, err
	}
	return CardPrompt{Prompt: buildEntityPrompt(info, admit.Style), Width: admit.Width, Height: admit.Height}, nil
}

// cleanupCanceledEntityAsset removes a just-added entity gallery asset after a
// mid-flight cancel. Cleanup failures are logged and joined onto the cancel
// error (which still matches context.Canceled) instead of being dropped.
func (m *Manager) cleanupCanceledEntityAsset(ctx context.Context, kind, entityID string, asset media.Asset) error {
	cause := cancelErr(ctx)
	cleanupErr := m.deps.Media.Delete(context.WithoutCancel(ctx), kind, entityID, asset.ID, asset.Revision)
	if cleanupErr == nil {
		return cause
	}
	m.logger.Error("images: entity asset cleanup after cancel failed",
		"kind", kind, "entity_id", entityID, "asset_id", asset.ID, "error", cleanupErr)
	return errors.Join(cause, fmt.Errorf("images: cleanup canceled entity asset %s: %w", asset.ID, cleanupErr))
}

func (m *Manager) runEntityImage(ctx context.Context, job *generation.JobHandle) (map[string]any, error) {
	owner := job.Owner()
	entityID := strings.TrimSpace(owner.ID)
	if (owner.Kind != generation.OwnerCharacter && owner.Kind != generation.OwnerUniverse) || entityID == "" {
		return nil, apperr.Validation("invalid owner", "entity image job requires a character or universe owner")
	}
	entityKind := string(owner.Kind)
	if job.ActionType() != "image.generate" {
		return nil, apperr.Validation("invalid action type", "unsupported entity image action type "+job.ActionType())
	}
	payload, err := generation.DecodeImagePayload(job.Payload())
	if err != nil {
		return nil, err
	}
	admit, err := admissionSnapshot(payload.Snapshot, nil)
	if err != nil {
		return nil, err
	}
	connID := admit.ConnectionID
	snap, err := m.resolveImageConnection(ctx, connID)
	if err != nil {
		return nil, err
	}
	if m.deps.Media == nil {
		return nil, apperr.NotConfigured("media manager is not configured")
	}
	if m.deps.GenerateImage == nil {
		return nil, apperr.NotConfigured("image generation provider is not configured")
	}
	mode, err := generation.NormalizeImageMode(payload.Mode)
	if err != nil {
		return nil, err
	}
	prompt := strings.TrimSpace(payload.Prompt)
	if mode == "raw" && prompt == "" {
		return nil, apperr.Validation("invalid action payload", "raw mode requires a prompt")
	}
	if prompt == "" {
		if m.deps.EntityInfo == nil {
			return nil, apperr.NotConfigured("entity info provider is not configured")
		}
		if m.deps.Settings == nil {
			return nil, apperr.NotConfigured("image settings provider is not configured")
		}
		info, ierr := m.deps.EntityInfo(ctx, entityKind, entityID)
		if ierr != nil {
			return nil, ierr
		}
		prompt = buildEntityPrompt(info, admit.Style)
	} else if mode != "raw" && m.deps.EntityInfo != nil {
		info, ierr := m.deps.EntityInfo(ctx, entityKind, entityID)
		if ierr != nil {
			return nil, ierr
		}
		prompt = withLooks(prompt, append([]CharacterLook{info.look()}, looksFor(info.Cast, prompt, false)...))
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	job.SetPhase("generating")
	negative := strings.TrimSpace(payload.Negative)
	width := firstPositive(payload.Width, admit.Width)
	height := firstPositive(payload.Height, admit.Height)
	steps := firstPositive(payload.Steps, admit.Steps)
	cfg := firstPositiveFloat(payload.Cfg, admit.Cfg)
	var seed *int64
	if payload.Seed != 0 {
		v := payload.Seed
		seed = &v
	}
	req := provider.GenerateImageRequest{
		ConnectionID: connID,
		Prompt:       prompt,
		Negative:     negative,
		Width:        width,
		Height:       height,
		Steps:        steps,
		CFG:          &cfg,
		Seed:         seed,
		Style:        admit.Style,
	}
	refs, err := m.entityReferences(ctx, entityKind, entityID, connID, prompt, payload.WithoutAvatars)
	if err == nil {
		err = m.attach(ctx, &req, refs)
	}
	if err != nil {
		return nil, err
	}
	result, genErr := m.generateImage(ctx, job, snap, req)
	if genErr != nil {
		if ctx.Err() != nil || errors.Is(genErr, context.Canceled) {
			return nil, cancelErr(ctx)
		}
		code, msg := errorCodeMessage(genErr)
		job.AddAttemptError("image", code, msg)
		return nil, genErr
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if len(result.Images) == 0 {
		err := apperr.New(apperr.CodeUpstream, "image provider returned no images", nil)
		code, msg := errorCodeMessage(err)
		job.AddAttemptError("image", code, msg)
		return nil, err
	}
	generated := result.Images[0]
	if len(generated.Data) == 0 {
		err := apperr.New(apperr.CodeUpstream, "image provider returned empty image data", nil)
		code, msg := errorCodeMessage(err)
		job.AddAttemptError("image", code, msg)
		return nil, err
	}
	if _, _, mimeErr := validateGeneratedImageData(generated.Data); mimeErr != nil {
		code, msg := errorCodeMessage(mimeErr)
		job.AddAttemptError("image", code, msg)
		return nil, mimeErr
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	asset, addErr := m.deps.Media.AddGenerated(ctx, entityKind, entityID, generated.Data, append([]string{"generated"}, payload.Tags...), prompt, media.Made{
		Prompt: prompt, Negative: negative, Width: width, Height: height, Seed: payload.Seed, Steps: steps, Cfg: cfg,
		Provider: strings.TrimSpace(snap.Protocol), Model: strings.TrimSpace(snap.Model),
	}, false)
	if addErr != nil {
		if ctx.Err() != nil || errors.Is(addErr, context.Canceled) {
			return nil, cancelErr(ctx)
		}
		code, msg := errorCodeMessage(addErr)
		job.AddAttemptError("image", code, msg)
		return nil, addErr
	}
	if ctx.Err() != nil {
		return nil, m.cleanupCanceledEntityAsset(ctx, entityKind, entityID, asset)
	}
	job.SetImageID(asset.ID)
	job.EmitArtifact("entity_image", asset)
	return map[string]any{
		"asset_id":    asset.ID,
		"entity_kind": entityKind,
		"entity_id":   entityID,
		"prompt":      prompt,
		"status":      StatusReady,
		"provider":    strings.TrimSpace(snap.Protocol),
		"model":       strings.TrimSpace(snap.Model),
	}, nil
}
