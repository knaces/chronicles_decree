// Shared image stages: one backend resolution and one text-generation call
// for both chat scene images and entity "Imagine" requests. The two entry
// points keep their own prompt builders because their message order differs.
package chat

import (
	"context"
	"fmt"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/image"
)

// imageBackend is the resolved target/driver state shared by both image
// paths. It never selects a fallback driver: a capability mismatch is an
// error so a misconfigured connection is visible.
type imageBackend struct {
	target *generation
	native bool
	driver image.Driver
	opts   api.ImageOptions
}

// resolveImageBackend resolves the image connection, its endpoint/model, the
// native-vs-two-step mode, and the registered driver.
func (m *Manager) resolveImageBackend(ctx context.Context, connID int64) (*imageBackend, error) {
	return m.resolveImageBackendFrom(ctx, connID, nil)
}

// resolveImageBackendFrom uses an already-resolved generation (the job's
// admission snapshot) when present, so execution cannot drift from the pool
// and caps chosen at submit time.
func (m *Manager) resolveImageBackendFrom(ctx context.Context, connID int64, target *generation) (*imageBackend, error) {
	if m.apis == nil {
		return nil, fmt.Errorf("image: connection manager is not configured")
	}
	var err error
	if target == nil {
		target, err = m.resolveImageGeneration(ctx, connID)
		if err != nil {
			return nil, err
		}
	}
	conn, err := m.apis.GetConnection(ctx, connID)
	if err != nil {
		return nil, err
	}
	native := conn.Type == "multimodal" && conn.Config != nil && conn.Config.Multimodal.Image
	opts := imageOptionsFrom(target.rc.Params)
	driver, err := image.Select(opts.Provider, native)
	if err != nil {
		return nil, err
	}
	return &imageBackend{
		target: target,
		native: native,
		driver: driver,
		opts:   opts,
	}, nil
}

// imageTextgen asks the configured text model for an image prompt. The
// caller decides whether an empty result is an error (scene) or a fallback
// (entity). It uses the job manager when a job context is present and the
// plain transport otherwise.
func (m *Manager) imageTextgen(ctx context.Context, gen *generation, msgs []api.Message) (string, error) {
	if m.transport == nil {
		return "", fmt.Errorf("image: text generation transport is not configured")
	}
	final, err := m.jobs.call(ctx, gen, msgs, 0, nil, func(api.Delta) error { return nil })
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(final), nil
}
