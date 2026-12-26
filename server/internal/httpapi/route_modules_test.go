package httpapi_test

import (
	"testing"

	"chronicles-decree/server/internal/httpapi"
)

func TestDefaultRouteModulesRegisterWithoutDuplicates(t *testing.T) {
	mods := httpapi.DefaultRouteModules()
	if len(mods) < 8 {
		t.Fatalf("DefaultRouteModules count = %d, want >= 8", len(mods))
	}
	// Chat, party and extension modules register after RegisterPromptRoutes;
	// no route may be registered twice.
	full := httpapi.NewRegistry()
	httpapi.RegisterRoutes(full, httpapi.Deps{})
	seen := map[string]bool{}
	for _, rt := range full.Routes() {
		key := rt.Method + " " + rt.Path
		if seen[key] {
			t.Fatalf("duplicate route %s", key)
		}
		seen[key] = true
	}
}
