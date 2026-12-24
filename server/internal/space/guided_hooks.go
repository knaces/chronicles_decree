package space

import (
	"context"
	"errors"

	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/guided"
	"chronicles-decree/server/internal/provider"
)

// newGuidedManager builds the per-space guided manager bound to the shipped
// defines, profile config, provider manager, and the shared generation
// scheduler seams (adaptive retry settings and pool throttling hooks).
func newGuidedManager(
	profile *config.ProfileConfig,
	defs *defaults.Manager,
	providers *provider.Manager,
	gen *generation.Manager,
) (*guided.Manager, error) {
	if defs == nil {
		return nil, errors.New("guided: defaults manager is required")
	}
	opts := guided.Options{
		Defines:         defs,
		Profile:         profile,
		Providers:       providers,
		ProfileSettings: generationProfileSettings(profile, defs),
	}
	if gen != nil {
		opts.EnterPool = gen.EnterPool
		opts.NoteThrottle = gen.NoteThrottle
		opts.NoteSuccess = gen.NoteSuccess
	}
	return guided.New(opts)
}

// guidedProfileValidator delegates profile guided.<kind>.template/.schema
// override validation to the guided manager's registry-backed validator so
// every registered kind (including future kinds with AllowedInputs) uses the
// same template grammar and strict schema rules.
func guidedProfileValidator(getMgr func() *guided.Manager) config.Validator {
	return func(ctx context.Context, values map[string]any) error {
		if getMgr == nil {
			return nil
		}
		mgr := getMgr()
		if mgr == nil {
			return nil
		}
		return mgr.ValidateProfileOverrides(ctx, values)
	}
}
