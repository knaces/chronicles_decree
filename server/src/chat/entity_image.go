package chat

import (
	"context"
	"fmt"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/image"
	"chronicles-decree/server/src/macros"
)

// EntityImageRequest carries the subject metadata used to build an image
// prompt for a character sheet or universe card.
type EntityImageRequest struct {
	Kind        string   `json:"kind,omitempty"` // character | universe (prompt wording)
	Name        string   `json:"name"`
	Universe    string   `json:"universe,omitempty"`
	Note        string   `json:"note,omitempty"`
	Description string   `json:"description,omitempty"`
	Tags        []string `json:"tags,omitempty"`
	// Prompt is extra direction appended to the metadata prompt.
	Prompt   string  `json:"prompt,omitempty"`
	Negative string  `json:"negative,omitempty"`
	Style    string  `json:"style,omitempty"`
	Width    int     `json:"width,omitempty"`
	Height   int     `json:"height,omitempty"`
	Steps    int     `json:"steps,omitempty"`
	CFG      float64 `json:"cfg,omitempty"`
	Seed     int64   `json:"seed,omitempty"`
}

// EntityImageResult is one generated image plus the final prompt text.
type EntityImageResult struct {
	Bytes    []byte
	MIME     string
	Prompt   string
	Negative string
}

// ProfileImageSettings resolves defaults <- user.config.image <- image target
// connection defaults. There is no chat/scenario layer for entity images.
func (m *Manager) ProfileImageSettings(ctx context.Context) ImageSettings {
	_, effective := imageSettingsLayer.layers(ctx, m, nil)
	return effective
}

// GenerateEntityImage runs the configured image pipeline for one entity:
// textgen (when an image_textgen connection is configured) then the image
// driver. Without a textgen connection it falls back to a deterministic
// metadata prompt so "Imagine" still works with an image-only connection.
// Nothing is written to disk here; the caller stores the result in the
// entity gallery.
func (m *Manager) GenerateEntityImage(ctx context.Context, req EntityImageRequest) (EntityImageResult, error) {
	settings := m.ProfileImageSettings(ctx)
	if settings.ImageConnectionID < 1 {
		return EntityImageResult{}, fmt.Errorf("%w: image_connection is not configured", apperr.ErrNotConfigured)
	}
	if m.apis == nil {
		return EntityImageResult{}, fmt.Errorf("image: connection manager is not configured")
	}
	if style := strings.TrimSpace(req.Style); style != "" {
		settings.Style = style
	}
	if req.Width > 0 {
		settings.Width = req.Width
	}
	if req.Height > 0 {
		settings.Height = req.Height
	}
	if req.Steps > 0 {
		settings.Steps = req.Steps
	}
	if req.CFG > 0 {
		settings.CFG = req.CFG
	}

	target, err := m.resolveImageGeneration(ctx, settings.ImageConnectionID)
	if err != nil {
		return EntityImageResult{}, err
	}
	targetConn, err := m.apis.GetConnection(ctx, settings.ImageConnectionID)
	if err != nil {
		return EntityImageResult{}, err
	}
	native := targetConn.Type == "multimodal" && targetConn.Config != nil && targetConn.Config.Multimodal.Image
	imageOpts := imageOptionsFrom(target.rc.Params)
	driver, err := image.Select(imageOpts.Provider, native)
	if err != nil {
		return EntityImageResult{}, err
	}
	messages := entityImageMessages(req, settings, native)
	messages = m.expandEntityMessages(ctx, messages, req.Universe, req.Name)
	userName := m.profileName(ctx)
	expand := func(text string) string {
		return expandEntityText(text, userName, req.Universe, req.Name)
	}

	if native {
		ireq := image.Request{
			Prompt: expand(entityFallbackPrompt(req, settings)), Negative: expand(entityNegative(req, settings)),
			Style: expand(settings.Style), Width: settings.Width, Height: settings.Height,
			Steps: settings.Steps, CFG: settings.CFG, Seed: req.Seed,
		}
		res, err := driver.Native.GenerateNative(ctx, target.rc, target.secret, ireq, imageOpts, messages)
		m.reportImageProvider(target, err)
		if err != nil {
			return EntityImageResult{}, err
		}
		return EntityImageResult{Bytes: res.Bytes, MIME: res.MIME, Prompt: ireq.Prompt, Negative: ireq.Negative}, nil
	}

	prompt := ""
	if settings.ImageTextConnection > 0 {
		textGen, err := m.resolveConnection(ctx, settings.ImageTextConnection, useImageText)
		if err != nil {
			return EntityImageResult{}, err
		}
		if m.transport == nil {
			return EntityImageResult{}, fmt.Errorf("image: text generation transport is not configured")
		}
		final, err := m.jobs.call(ctx, textGen, messages, 0, nil, func(api.Delta) error { return nil })
		if err != nil {
			return EntityImageResult{}, err
		}
		prompt = strings.TrimSpace(final)
	}
	if prompt == "" {
		prompt = entityFallbackPrompt(req, settings)
	}
	prompt = expand(prompt)
	ireq := image.Request{
		Prompt:   expand(applyPromptTemplate(settings.Prompt, prompt)),
		Negative: expand(applyNegativeTemplate(settings.Negative, req.Negative, prompt)),
		Style:    expand(settings.Style), Width: settings.Width, Height: settings.Height,
		Steps: settings.Steps, CFG: settings.CFG, Seed: req.Seed,
	}
	res, err := driver.TwoStep.Generate(ctx, target.rc, target.secret, ireq, imageOpts)
	m.reportImageProvider(target, err)
	if err != nil {
		return EntityImageResult{}, err
	}
	return EntityImageResult{Bytes: res.Bytes, MIME: res.MIME, Prompt: ireq.Prompt, Negative: ireq.Negative}, nil
}

// entityImageMessages builds the prompt context. Two-step generation asks a
// text model for an image prompt; native generation asks the multimodal
// provider for the image itself.
func entityImageMessages(req EntityImageRequest, settings ImageSettings, native bool) []api.Message {
	var msgs []api.Message
	pre := strings.TrimSpace(settings.TextgenPre)
	post := strings.TrimSpace(settings.TextgenPost)
	if native {
		pre = nativeImagePre
		post = nativeImageDirective
	}
	if pre != "" {
		msgs = append(msgs, api.Message{Role: "system", Content: pre})
	}
	if style := strings.TrimSpace(settings.Style); style != "" {
		msgs = append(msgs, api.Message{Role: "system", Content: style})
	}
	kind := "character portrait"
	if strings.EqualFold(req.Kind, "universe") {
		kind = "universe scene cover"
	}
	var b strings.Builder
	if native {
		fmt.Fprintf(&b, "Create an image of this %s.\n", kind)
	} else {
		fmt.Fprintf(&b, "Create an image prompt for this %s.\n", kind)
	}
	fmt.Fprintf(&b, "Name: %s\n", strings.TrimSpace(req.Name))
	if note := strings.TrimSpace(req.Note); note != "" {
		fmt.Fprintf(&b, "Note: %s\n", note)
	}
	if desc := strings.TrimSpace(req.Description); desc != "" {
		fmt.Fprintf(&b, "Description: %s\n", desc)
	}
	if tags := trimmedTags(req.Tags); len(tags) > 0 {
		fmt.Fprintf(&b, "Tags: %s\n", strings.Join(tags, ", "))
	}
	if extra := strings.TrimSpace(req.Prompt); extra != "" {
		fmt.Fprintf(&b, "Direction: %s\n", extra)
	}
	content := strings.TrimSpace(b.String())
	if post != "" {
		content += "\n\n" + post
	}
	msgs = append(msgs, api.Message{Role: "user", Content: content})
	return msgs
}

// entityFallbackPrompt builds a deterministic prompt when no textgen
// connection is configured.
func entityFallbackPrompt(req EntityImageRequest, settings ImageSettings) string {
	subject := strings.TrimSpace(req.Name)
	if subject == "" {
		subject = "the subject"
	}
	var b strings.Builder
	if strings.EqualFold(req.Kind, "universe") {
		fmt.Fprintf(&b, "Cover art for the universe %s", subject)
	} else {
		fmt.Fprintf(&b, "Portrait of %s", subject)
	}
	if desc := strings.TrimSpace(req.Description); desc != "" {
		b.WriteString(". " + desc)
	} else if note := strings.TrimSpace(req.Note); note != "" {
		b.WriteString(". " + note)
	}
	if tags := trimmedTags(req.Tags); len(tags) > 0 {
		b.WriteString(". Tags: " + strings.Join(tags, ", "))
	}
	if style := strings.TrimSpace(settings.Style); style != "" {
		b.WriteString(". Style: " + style)
	}
	if extra := strings.TrimSpace(req.Prompt); extra != "" {
		b.WriteString(". " + extra)
	}
	return strings.TrimSpace(b.String())
}

func entityNegative(req EntityImageRequest, settings ImageSettings) string {
	if neg := strings.TrimSpace(req.Negative); neg != "" {
		return neg
	}
	return strings.TrimSpace(settings.Negative)
}

// applyNegativeTemplate prefers an explicit entity negative; otherwise the
// configured negative prompt template is expanded with the final prompt.
func applyNegativeTemplate(template, explicit, prompt string) string {
	if explicit = strings.TrimSpace(explicit); explicit != "" {
		if strings.Contains(explicit, "{{prompt}}") {
			return strings.ReplaceAll(explicit, "{{prompt}}", prompt)
		}
		return explicit
	}
	return applyPromptTemplate(template, prompt)
}

func trimmedTags(tags []string) []string {
	out := make([]string, 0, len(tags))
	for _, tag := range tags {
		if tag = strings.TrimSpace(tag); tag != "" {
			out = append(out, tag)
		}
	}
	return out
}

// expandEntityMessages applies {{user}} / {{universe}} to every message,
// including the configured textgen pre/post and entity metadata.
func (m *Manager) expandEntityMessages(ctx context.Context, messages []api.Message, universe, self string) []api.Message {
	user := m.profileName(ctx)
	for i := range messages {
		messages[i].Content = expandEntityText(messages[i].Content, user, universe, self)
	}
	return messages
}

func expandEntityText(text, user, universe, self string) string {
	text = macros.ExpandUniverse(macros.ExpandUser(text, user), universe)
	return macros.ExpandSelf(text, self)
}
