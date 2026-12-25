package httpapi

// DefaultRouteModules returns the domain route modules registered when Deps
// leaves Modules nil. Each track appends its module function here; base W1
// route functions stay untouched.
func DefaultRouteModules() []RouteModule {
	return []RouteModule{
		RegisterProviderRoutes,
		RegisterLibraryRoutes,
		RegisterSillyTavernRoutes,
		RegisterPromptRoutes,
		RegisterUsageRoutes,
		RegisterChatRoutes,
		RegisterPartyRoutes,
		RegisterActionRoutes,
		RegisterGuidedRoutes,
		RegisterExtensionRoutes,
		RegisterUIStateRoutes,
		RegisterBackupRoutes,
		RegisterAdminOpsRoutes,
		RegisterAccountSessionRoutes,
		RegisterEntityMediaRoutes,
		RegisterImageRoutes,
		RegisterSpeechRoutes,
		RegisterPublicLinkRoutes,
		RegisterCachekeepRoutes,
		RegisterCompressionRoutes,
	}
}
