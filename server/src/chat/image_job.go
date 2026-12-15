package chat

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/image"
	"chronicles-decree/server/src/media"
	"chronicles-decree/server/src/storage"
)

// imageSettingsWithOverrides applies a row's per-image generator overrides.
// Zero values keep the resolved chat/connection defaults.
func imageSettingsWithOverrides(settings ImageSettings, rec storage.ImageRecord) ImageSettings {
	if rec.Focus != "" {
		settings.Focus = rec.Focus
	}
	if rec.FocusText != "" {
		settings.FocusText = rec.FocusText
	}
	if rec.Width > 0 {
		settings.Width = rec.Width
	}
	if rec.Height > 0 {
		settings.Height = rec.Height
	}
	if rec.Steps > 0 {
		settings.Steps = rec.Steps
	}
	if rec.CFG > 0 {
		settings.CFG = rec.CFG
	}
	return settings
}

func (m *Manager) runImageJob(ctx context.Context, job *Job) error {
	settings := ImageSettings{}
	if job.imageSettings != nil {
		settings = *job.imageSettings
	} else {
		effective, err := m.EffectiveImageSettings(ctx, job.ChatID)
		if err != nil {
			m.failImage(job, err)
			return err
		}
		settings = effective
	}
	backend, err := m.resolveImageBackendFrom(ctx, settings.ImageConnectionID, job.gen)
	if err != nil {
		m.failImage(job, err)
		return err
	}
	rec, err := m.store.GetImage(ctx, job.ChatID, job.ImageID)
	if err != nil {
		m.failImage(job, err)
		return err
	}
	// A regenerated variant carries its own generator overrides.
	settings = imageSettingsWithOverrides(settings, rec)
	raw := rec.Origin == "manual-raw"
	// An explicit prompt (inspector edit) is a direct prompt: no textgen and
	// no overwrite. Raw rows were already direct.
	direct := raw || (rec.PromptOverride && strings.TrimSpace(rec.Prompt) != "")
	m.setImageStatus(job, "generating", "")
	jm := m.jobs
	jm.publishImage(job, "image_start")
	imageModel := strings.TrimSpace(backend.target.rc.Model)

	if backend.native {
		var msgs []api.Message
		var req image.Request
		prompt := ""
		if direct {
			prompt = expandImageModel(strings.TrimSpace(rec.Prompt), imageModel)
			if prompt == "" {
				err := fmt.Errorf("image: image prompt is empty")
				m.failImage(job, err)
				return err
			}
		} else {
			built, err := m.imageTextMessages(ctx, job.ChatID, settings, true, imageModel, backend.target.rc.ID)
			if err != nil {
				m.failImage(job, err)
				return err
			}
			msgs = built.messages
			prompt = expandImageModel(focusDirective(settings.Focus, settings.FocusText, settings.FocusInstructions), imageModel)
		}
		req = image.Request{
			Prompt: prompt,
			// Native has no separate textgen prompt, so the negative template is
			// rendered against the direct prompt it is paired with.
			Negative: expandImageModel(renderNegativePrompt(settings.Negative, prompt), imageModel),
			Style:    expandImageModel(settings.Style, imageModel),
			Width:    settings.Width, Height: settings.Height, Steps: settings.Steps, CFG: settings.CFG,
			Seed:  rec.Seed,
			Focus: settings.Focus, FocusText: expandImageModel(settings.FocusText, imageModel),
			TrustProxy: settings.TrustProxy,
		}
		res, err := backend.driver.Native.GenerateNative(ctx, backend.target.rc, backend.target.secret, req, backend.opts, msgs)
		m.reportImageProvider(backend.target, err)
		if err != nil {
			err = imageProviderError(err)
			m.failImage(job, err)
			return err
		}
		return m.finishImage(job, settings, backend.target, req, res)
	}

	var prompt string
	if direct {
		prompt = strings.TrimSpace(rec.Prompt)
		if prompt == "" {
			err := fmt.Errorf("image: %s prompt is empty", rec.Origin)
			m.failImage(job, err)
			return err
		}
		prompt = expandImageModel(prompt, imageModel)
	} else {
		textGen, err := m.resolveImageTextGeneration(ctx, job.ChatID, settings)
		if err != nil {
			m.failImage(job, err)
			return err
		}
		built, err := m.imageTextMessages(ctx, job.ChatID, settings, false, imageModel, textGen.rc.ID)
		if err != nil {
			m.failImage(job, err)
			return err
		}
		applyProfileHints(textGen, built.payload)
		prompt, err = m.imageTextgen(ctx, textGen, built.messages)
		if err != nil {
			m.failImage(job, err)
			return err
		}
		m.rememberResponseID(ctx, job.ChatID, textGen, built.window)
		if prompt == "" {
			err := fmt.Errorf("image: text generation returned an empty prompt")
			m.failImage(job, err)
			return err
		}
		// Persist the generated prompt before the provider call.
		_ = m.updateImagePrompt(job, prompt, "")
	}
	req := image.Request{
		Prompt:   prompt,
		Negative: expandImageModel(settings.Negative, imageModel),
		Style:    expandImageModel(settings.Style, imageModel),
		Width:    settings.Width, Height: settings.Height,
		Steps: settings.Steps, CFG: settings.CFG, Seed: rec.Seed, Focus: settings.Focus,
		FocusText:  expandImageModel(settings.FocusText, imageModel),
		TrustProxy: settings.TrustProxy,
	}
	if !raw {
		req.Prompt = expandImageModel(applyPromptTemplate(settings.Prompt, prompt), imageModel)
		req.Negative = expandImageModel(renderNegativePrompt(settings.Negative, prompt), imageModel)
	}
	res, err := backend.driver.TwoStep.Generate(ctx, backend.target.rc, backend.target.secret, req, backend.opts)
	m.reportImageProvider(backend.target, err)
	if err != nil {
		err = imageProviderError(err)
		m.failImage(job, err)
		return err
	}
	return m.finishImage(job, settings, backend.target, req, res)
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
	// A user cancellation aborts the provider call but is not a provider
	// health signal.
	if errors.Is(err, context.Canceled) {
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
	if imageJobCanceled(job, nil) {
		return context.Canceled
	}
	ext := media.ExtensionForMIMEOr(res.MIME, ".png")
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
	if imageJobCanceled(job, nil) {
		return context.Canceled
	}
	m.jobs.publishImage(job, "image_done")
	return nil
}

// --- image job helpers ---

func (jm *JobManager) submitImage(ctx context.Context, chatID, imageID int64, requestID string) (*Job, error) {
	// Snapshot the effective image settings before admission; execution uses
	// this copy so a settings edit while the job is queued cannot switch the
	// connection/pool behind the job's back.
	settings, err := jm.m.EffectiveImageSettings(ctx, chatID)
	if err != nil {
		return nil, err
	}
	job, err := jm.enqueue(ctx, jobSpec{
		chatID: chatID, kind: JobKindImage, op: OpImage, priority: PriorityImage,
		requestID: requestID, imageID: imageID,
	}, func() (*generation, error) {
		return jm.m.resolveImageGeneration(ctx, settings.ImageConnectionID)
	})
	if err != nil {
		return nil, err
	}
	job.imageSettings = &settings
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

// imageJobCanceled reports whether a job was cancelled, either through the
// error being classified or the job context the runner received.
func imageJobCanceled(job *Job, err error) bool {
	if errors.Is(err, context.Canceled) {
		return true
	}
	return job != nil && job.ctx != nil && errors.Is(job.ctx.Err(), context.Canceled)
}

func (m *Manager) failImage(job *Job, err error) {
	// Cancellation is not a failure: finish emits cancelled then job_done and
	// the runner's cancelled hook records the cancelled row with an empty
	// error, so suppress the error row and the image_error event here.
	if imageJobCanceled(job, err) {
		return
	}
	m.setImageStatus(job, "error", err.Error())
	m.jobs.publishImage(job, "image_error")
}

// imageProviderError maps an auth rejection to a configuration message. A
// 401 on image generation almost always means the provider endpoint has no
// secret (or the wrong one), not that the prompt was bad.
func imageProviderError(err error) error {
	var status *api.HTTPError
	if errors.As(err, &status) && (status.StatusCode == 401 || status.StatusCode == 403) {
		return fmt.Errorf(
			"%w: image provider rejected the API key (%d). Check the provider endpoint's secret and auth scheme",
			apperr.ErrNotConfigured, status.StatusCode)
	}
	return err
}

func (jm *JobManager) publishImage(job *Job, name string) {
	view, err := jm.m.GetImageView(context.Background(), job.ChatID, job.ImageID)
	if err != nil {
		view = ImageView{ID: job.ImageID, Status: "error", Error: err.Error()}
	}
	jm.publish(job, name, func(ev *JobEvent) { ev.Image = &view })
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
