package httpapi

// DefaultRouteModules returns the domain route modules registered when Deps
// leaves Modules nil. Each domain appends its module function here; base
// route functions stay untouched.
func DefaultRouteModules() []RouteModule {
	return []RouteModule{
		RegisterProviderRoutes,
		RegisterLibraryRoutes,
		RegisterSillyTavernRoutes,
		RegisterPromptRoutes,
		RegisterUsageRoutes,
		RegisterReportRoutes,
		RegisterChatRoutes,
		RegisterPartyRoutes,
		RegisterActionRoutes,
		RegisterGuidedRoutes,
		RegisterExtensionRoutes,
		RegisterUIStateRoutes,
		RegisterBackupRoutes,
		RegisterProfileFileRoutes,
		RegisterAdminOpsRoutes,
		RegisterAdminUsersRoutes,
		RegisterHomeAccessRoutes,
		RegisterAccountSessionRoutes,
		RegisterUIRoutes,
		RegisterEntityMediaRoutes,
		RegisterMusicRoutes,
		RegisterImageRoutes,
		RegisterSpeechRoutes,
		RegisterPublicLinkRoutes,
		RegisterCachekeepRoutes,
		RegisterCompressionRoutes,
	}
}
