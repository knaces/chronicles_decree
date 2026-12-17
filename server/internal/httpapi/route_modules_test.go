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
	// W4 S adds chat/party/extension module seams after RegisterPromptRoutes;
	// registration stays duplicate-free even while they are empty.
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
