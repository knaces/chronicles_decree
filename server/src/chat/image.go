package chat

import (
	"context"
	"fmt"
	"math/rand/v2"
	"regexp"
	"strconv"
	"strings"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/image"
	"chronicles-decree/server/src/storage"
)

// ImageView is the JSON-facing image row.
type ImageView struct {
	ID         int64   `json:"id"`
	URL        string  `json:"url"`
	TS         int64   `json:"ts"`
	Position   float64 `json:"position"`
	AnchorTurn *int64  `json:"anchor_turn_id,omitempty"`
	Member     int64   `json:"member"`
	Status     string  `json:"status"`
	Origin     string  `json:"origin"`
	Prompt     string  `json:"prompt,omitempty"`
	Negative   string  `json:"negative,omitempty"`
	Focus      string  `json:"focus,omitempty"`
	FocusText  string  `json:"focus_text,omitempty"`
	Width      int     `json:"width,omitempty"`
	Height     int     `json:"height,omitempty"`
	Seed       int64   `json:"seed,omitempty"`
	Provider   string  `json:"provider,omitempty"`
	Model      string  `json:"model,omitempty"`
	Error      string  `json:"error,omitempty"`
	CreatedAt  int64   `json:"created_at"`
	UpdatedAt  int64   `json:"updated_at"`
}

func imageView(chatID int64, r storage.ImageRecord) ImageView {
	v := ImageView{
		ID: r.ID, TS: r.TS, Position: r.Position, AnchorTurn: r.AnchorTurnID,
		Member: r.Member, Status: r.Status, Origin: r.Origin,
		Prompt: r.Prompt, Negative: r.Negative, Focus: r.Focus, FocusText: r.FocusText,
		Width: r.Width, Height: r.Height, Seed: r.Seed,
		Provider: r.Provider, Model: r.Model, Error: r.Error,
		CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt,
	}
	if r.Path != "" {
		v.URL = fmt.Sprintf("/chats/%d/images/%d", chatID, r.ID)
	}
	return v
}

// ImagePromptRequest is a manual image request.
type ImagePromptRequest struct {
	Focus     string `json:"focus,omitempty"`
	FocusText string `json:"focus_text,omitempty"`
	Prompt    string `json:"prompt,omitempty"`
	TurnID    *int64 `json:"turn_id,omitempty"`
	RequestID string `json:"request_id,omitempty"`
}

// StartImage creates an image row and enqueues an image job.
func (m *Manager) StartImage(ctx context.Context, chatID int64, req ImagePromptRequest, origin string) (ImageView, *Job, error) {
	unlock := m.lockChat(chatID)
	defer unlock()
	settings, err := m.EffectiveImageSettings(ctx, chatID)
	if err != nil {
		return ImageView{}, nil, err
	}
	if settings.ImageConnectionID < 1 {
		return ImageView{}, nil, fmt.Errorf("%w: image_connection is not configured", apperr.ErrValidation)
	}
	if _, err := m.resolveImageGeneration(ctx, settings.ImageConnectionID); err != nil {
		return ImageView{}, nil, err
	}
	focus := strings.TrimSpace(req.Focus)
	if focus == "" {
		focus = settings.Focus
	}
	focusText := strings.TrimSpace(req.FocusText)
	if focusText == "" {
		focusText = settings.FocusText
	}
	var anchor *int64
	if req.TurnID != nil {
		anchor = req.TurnID
	} else if latest := m.latestAssistantTurn(ctx, chatID); latest != nil {
		anchor = &latest.ID
	}
	pos, err := m.store.NextImagePosition(ctx, chatID)
	if err != nil {
		return ImageView{}, nil, err
	}
	now := m.now().Unix()
	rec := storage.ImageRecord{
		TS: now, Position: pos, AnchorTurnID: anchor, Member: 0,
		Status: "queued", Origin: origin, Prompt: strings.TrimSpace(req.Prompt),
		Focus: focus, FocusText: focusText, CreatedAt: now, UpdatedAt: now,
	}
	id, err := m.store.CreateImage(ctx, chatID, rec)
	if err != nil {
		return ImageView{}, nil, err
	}
	rec.ID = id
	view := imageView(chatID, rec)
	job, err := m.jobs.submitImage(ctx, chatID, id, req.RequestID)
	if err != nil {
		_ = m.store.DeleteImage(ctx, chatID, id)
		return ImageView{}, nil, err
	}
	return view, job, nil
}

// ListImages returns images for display.
func (m *Manager) ListImages(ctx context.Context, chatID int64, turnID *int64) ([]ImageView, error) {
	recs, err := m.store.ListImages(ctx, chatID, turnID)
	if err != nil {
		return nil, err
	}
	return m.imageViews(chatID, recs), nil
}

// ListImagesWindow returns one image pull window for the media UI.
func (m *Manager) ListImagesWindow(ctx context.Context, chatID int64, q storage.ImageWindowQuery) (storage.ImageWindow, []ImageView, error) {
	win, err := m.store.ListImagesWindow(ctx, chatID, q)
	if err != nil {
		return storage.ImageWindow{}, nil, err
	}
	return win, m.imageViews(chatID, win.Images), nil
}

func (m *Manager) imageViews(chatID int64, recs []storage.ImageRecord) []ImageView {
	out := make([]ImageView, 0, len(recs))
	for _, r := range recs {
		out = append(out, imageView(chatID, r))
	}
	return out
}

// GetImageView returns one image.
func (m *Manager) GetImageView(ctx context.Context, chatID, imageID int64) (ImageView, error) {
	r, err := m.store.GetImage(ctx, chatID, imageID)
	if err != nil {
		return ImageView{}, err
	}
	return imageView(chatID, r), nil
}

// DeleteImage removes the row and asset.
func (m *Manager) DeleteImage(ctx context.Context, chatID, imageID int64) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.deleteImageLocked(ctx, chatID, imageID)
}

// deleteImageLocked removes the row and file; the caller holds the chat lock.
func (m *Manager) deleteImageLocked(ctx context.Context, chatID, imageID int64) error {
	r, err := m.store.GetImage(ctx, chatID, imageID)
	if err != nil {
		return err
	}
	if r.Path != "" {
		_ = m.media.Delete(r.Path)
	}
	return m.store.DeleteImage(ctx, chatID, imageID)
}

func (m *Manager) runImageJob(ctx context.Context, job *Job) error {
	settings, err := m.EffectiveImageSettings(ctx, job.ChatID)
	if err != nil {
		m.failImage(job, err)
		return err
	}
	target, err := m.resolveImageGeneration(ctx, settings.ImageConnectionID)
	if err != nil {
		m.failImage(job, err)
		return err
	}
	targetConn, err := m.apis.GetConnection(ctx, settings.ImageConnectionID)
	if err != nil {
		m.failImage(job, err)
		return err
	}
	m.setImageStatus(job, "generating", "")
	jm := m.jobs
	jm.publishImage(job, "image_start")

	var prompt string
	native := targetConn.Type == "multimodal" && targetConn.Config != nil && targetConn.Config.Multimodal.Image
	if native {
		msgs, err := m.imageTextMessages(ctx, job.ChatID, settings)
		if err != nil {
			m.failImage(job, err)
			return err
		}
		req := image.Request{
			Prompt: settings.Prompt, Negative: settings.Negative, Style: settings.Style,
			Width: settings.Width, Height: settings.Height, Steps: settings.Steps, CFG: settings.CFG,
			Focus: settings.Focus, FocusText: settings.FocusText,
		}
		res, err := (image.NativeStub{}).GenerateNative(ctx, target.rc, target.secret, req, imageOptionsFrom(target.rc.Params), msgs)
		m.reportImageProvider(target, err)
		if err != nil {
			m.failImage(job, err)
			return err
		}
		return m.finishImage(job, settings, target, req, res)
	}

	textGen, err := m.resolveImageTextGeneration(ctx, job.ChatID, settings)
	if err != nil {
		m.failImage(job, err)
		return err
	}
	if m.transport == nil {
		err := fmt.Errorf("chat: reply transport not configured")
		m.failImage(job, err)
		return err
	}
	msgs, err := m.imageTextMessages(ctx, job.ChatID, settings)
	if err != nil {
		m.failImage(job, err)
		return err
	}
	final, err := m.jobs.call(ctx, textGen, msgs, 0, nil, func(api.Delta) error { return nil })
	if err != nil {
		m.failImage(job, err)
		return err
	}
	prompt = strings.TrimSpace(final)
	if prompt == "" {
		err := fmt.Errorf("image: text generation returned an empty prompt")
		m.failImage(job, err)
		return err
	}
	// Persist the generated prompt before the provider call.
	_ = m.updateImagePrompt(job, prompt, "")
	req := image.Request{
		Prompt:   applyPromptTemplate(settings.Prompt, prompt),
		Negative: applyPromptTemplate(settings.Negative, prompt),
		Style:    settings.Style, Width: settings.Width, Height: settings.Height,
		Steps: settings.Steps, CFG: settings.CFG, Focus: settings.Focus, FocusText: settings.FocusText,
	}
	provider := &image.OpenAIImages{}
	res, err := provider.Generate(ctx, target.rc, target.secret, req, imageOptionsFrom(target.rc.Params))
	m.reportImageProvider(target, err)
	if err != nil {
		m.failImage(job, err)
		return err
	}
	return m.finishImage(job, settings, target, req, res)
}

// reportImageProvider feeds direct provider calls into the adaptive pool
// (native and two-step image requests do not go through jm.call).
func (m *Manager) reportImageProvider(gen *generation, err error) {
	jm := m.jobs
	pool := jm.jobAux(gen).pool
	if err == nil {
		jm.reportSuccess(pool)
		return
	}
	switch classifyFailure(err) {
	case failureConcurrency:
		jm.reportConcurrencyFailure(pool, err)
	case failureAuth, failureValidation:
		jm.reportTerminal(pool)
	default:
		jm.reportNetworkFailure(pool)
	}
}

func (m *Manager) finishImage(job *Job, settings ImageSettings, target *generation, req image.Request, res image.Result) error {
	ext := extensionForMIME(res.MIME)
	rel, err := m.media.Write("images", job.ChatID, strconv.FormatInt(job.ImageID, 10), ext, res.Bytes)
	if err != nil {
		m.failImage(job, err)
		return err
	}
	rec, err := m.store.GetImage(context.Background(), job.ChatID, job.ImageID)
	if err != nil {
		return err
	}
	rec.Status = "ready"
	rec.Path = rel
	rec.MIME = res.MIME
	rec.Width = res.Width
	rec.Height = res.Height
	rec.Seed = res.Seed
	rec.Provider = target.rc.Provider
	rec.Model = target.rc.Model
	rec.Prompt = req.Prompt
	rec.Negative = req.Negative
	rec.Error = ""
	rec.UpdatedAt = m.now().Unix()
	if err := m.store.UpdateImage(context.Background(), job.ChatID, rec); err != nil {
		return err
	}
	m.jobs.publishImage(job, "image_done")
	return nil
}

// --- image job helpers ---

func (jm *JobManager) submitImage(ctx context.Context, chatID, imageID int64, requestID string) (*Job, error) {
	settings, err := jm.m.EffectiveImageSettings(ctx, chatID)
	if err != nil {
		return nil, err
	}
	gen, err := jm.m.resolveImageGeneration(ctx, settings.ImageConnectionID)
	if err != nil {
		return nil, err
	}
	aux := jm.jobAux(gen)
	now := jm.now()
	jobCtx, cancel := context.WithCancel(context.Background())
	jobCtx = api.WithClientInfo(jobCtx, api.ClientInfoFrom(ctx))
	job := &Job{
		ID: newJobID(), RequestID: requestID, ChatID: chatID, Member: 0,
		Kind: JobKindImage, Operation: OpImage, Priority: PriorityImage,
		State: JobQueued, Phase: "queued", CreatedAt: now,
		ctx: jobCtx, cancel: cancel, done: make(chan struct{}),
		gen: gen, pool: aux.pool, apiID: aux.apiID, connID: aux.connID,
		apiCap: aux.apiCap, connCap: aux.connCap,
		target:  targetKey{ChatID: chatID, Member: 0, Type: OpImage},
		buffers: map[int64]string{}, ImageID: imageID,
	}
	jm.mu.Lock()
	cfg := jm.genCfgLocked()
	queuedGlobal, queuedChat := 0, 0
	for _, other := range jm.jobs {
		if other.State == JobQueued {
			queuedGlobal++
			if other.ChatID == chatID {
				queuedChat++
			}
		}
	}
	if queuedGlobal >= cfg.GlobalQueueMax {
		jm.mu.Unlock()
		return nil, &QueueFullError{Limit: "global_queue", RetryAfter: time.Second}
	}
	if queuedChat >= cfg.PerChatQueueMax {
		jm.mu.Unlock()
		return nil, &QueueFullError{Limit: "chat_queue", RetryAfter: time.Second}
	}
	jm.jobs[job.ID] = job
	jm.byChat[chatID] = append(jm.byChat[chatID], job)
	jm.pending = append(jm.pending, job)
	jm.poolLocked(job.pool)
	jm.mu.Unlock()
	jm.publish(job, "queued", func(ev *JobEvent) { view := jm.view(job); ev.Job = &view })
	jm.signal()
	return job, nil
}

func (m *Manager) setImageStatus(job *Job, status, msg string) {
	if job.ImageID == 0 {
		return
	}
	rec, err := m.store.GetImage(context.Background(), job.ChatID, job.ImageID)
	if err != nil {
		return
	}
	rec.Status = status
	rec.Error = msg
	rec.UpdatedAt = m.now().Unix()
	_ = m.store.UpdateImage(context.Background(), job.ChatID, rec)
}

func (m *Manager) updateImagePrompt(job *Job, prompt, negative string) error {
	if job.ImageID == 0 {
		return nil
	}
	rec, err := m.store.GetImage(context.Background(), job.ChatID, job.ImageID)
	if err != nil {
		return err
	}
	rec.Prompt = prompt
	rec.Negative = negative
	rec.UpdatedAt = m.now().Unix()
	return m.store.UpdateImage(context.Background(), job.ChatID, rec)
}

func (m *Manager) failImage(job *Job, err error) {
	m.setImageStatus(job, "error", err.Error())
	m.jobs.publishImage(job, "image_error")
}

func (jm *JobManager) publishImage(job *Job, name string) {
	view, err := jm.m.GetImageView(context.Background(), job.ChatID, job.ImageID)
	if err != nil {
		view = ImageView{ID: job.ImageID, Status: "error", Error: err.Error()}
	}
	jm.publish(job, name, func(ev *JobEvent) { ev.Image = &view })
}

// maybeAutoImage queues an auto image after a main reply.
func (m *Manager) maybeAutoImage(ctx context.Context, chatID, turnID int64, replyText string) {
	settings, err := m.EffectiveImageSettings(ctx, chatID)
	if err != nil || !settings.Auto.Enabled || settings.ImageConnectionID < 1 {
		return
	}
	if settings.Auto.Source != "" && settings.Auto.Source != "universe" {
		return // reserved for any-turn sources
	}
	counter := 0
	if st, err := m.store.GetUniverseSettings(ctx, chatID); err == nil {
		_, _ = fmt.Sscanf(st[SettingImageCounter], "%d", &counter)
	}
	counter++
	_ = m.store.SetUniverseSetting(ctx, chatID, SettingImageCounter, fmt.Sprintf("%d", counter))
	every := settings.Auto.EveryN
	if every < 1 {
		every = 1
	}
	if counter%every != 0 {
		return
	}
	prob := settings.Auto.Probability
	if prob <= 0 {
		return
	}
	if prob < 1 && rand.Float64() > prob {
		return
	}
	if strings.TrimSpace(settings.Auto.Regex) != "" {
		re, err := regexp.Compile(settings.Auto.Regex)
		if err != nil || !re.MatchString(replyText) {
			return
		}
	}
	_, _, _ = m.StartImage(ctx, chatID, ImagePromptRequest{TurnID: &turnID}, "auto")
}

func (m *Manager) latestAssistantTurn(ctx context.Context, chatID int64) *storage.ChatTurn {
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return nil
	}
	for i := len(turns) - 1; i >= 0; i-- {
		if turns[i].Role == "assistant" {
			t := turns[i]
			return &t
		}
	}
	return nil
}

// ImageAssetPath returns the absolute asset path for serving. The path
// must stay inside the data directory (defense-in-depth against a
// corrupted row).
func (m *Manager) ImageAssetPath(ctx context.Context, chatID, imageID int64) (string, string, error) {
	rec, err := m.store.GetImage(ctx, chatID, imageID)
	if err != nil {
		return "", "", err
	}
	if rec.Path == "" {
		return "", "", fmt.Errorf("chat: image %d has no asset: %w", imageID, storage.ErrNotFound)
	}
	abs, err := m.media.Abs(rec.Path)
	if err != nil {
		return "", "", fmt.Errorf("chat: image %d: %w", imageID, storage.ErrNotFound)
	}
	return abs, rec.MIME, nil
}

// RecoverInterruptedImages marks queued/generating rows as failed. Jobs
// are in-memory, so at startup every pending image is an orphan.
func (m *Manager) RecoverInterruptedImages(ctx context.Context) (int64, error) {
	ids, err := m.store.ChatIDs(ctx)
	if err != nil {
		return 0, err
	}
	var total int64
	for _, chatID := range ids {
		n, err := m.store.MarkInterruptedImages(ctx, chatID, "interrupted by restart")
		if err != nil {
			return total, err
		}
		total += n
	}
	return total, nil
}
