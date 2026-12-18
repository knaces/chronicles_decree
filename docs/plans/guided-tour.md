# First-launch guided tour (low priority)

**Status:** deferred (low priority). **Scope:** optional, skippable onboarding for the default UI; no server routes or schema changes expected.

**Intent:** orient a new user to the RP-chat flow in a few short steps: Landing (pick/create universe, scenario, connection, chat) -> chat workspace (bottom-anchored stream, jump-to-latest, composer Send/Stop/Stop & Send, slash commands/quick replies) -> rails (Party/Lore/Queue, Notifications/Media) -> settings overlay/close -> connections quick-switch. Progressive disclosure; never blocks sending or setup.

**Rules:** preference `ui.prefs.tourSeen` owned by the UI-state store; replayable from Shortcuts/Help/Settings; pointers to real controls with reduced-motion and Esc/Skip support; no fake screenshots, no new dependency; tests for seen/skip/replay helpers; mock parity unchanged.

**Phases:** (1) design spec + preference/helper/tests; (2) minimal vendor-component tour steps (Dialog/Popover) for landing/chat/composer/rails/settings; (3) replay entry + docs update. Low priority after remaining remediation polish.
