package space

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/cachekeep"
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/compressor"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/expression"
	"chronicles-decree/server/internal/extensions"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/guided"
	"chronicles-decree/server/internal/images"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/modelinfo"
	"chronicles-decree/server/internal/music"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/pictures"
	"chronicles-decree/server/internal/profilefile"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/quickreply"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/secrets"
	"chronicles-decree/server/internal/seed"
	"chronicles-decree/server/internal/sharing"
	"chronicles-decree/server/internal/speech"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/tokenizer"
	"chronicles-decree/server/internal/uistate"
	"chronicles-decree/server/internal/universe"
	"chronicles-decree/server/internal/usage"
	"chronicles-decree/server/internal/vectors"
)

// Options configures the space manager. IdleTTL <= 0 disables idle sweeping.
// ModelInfo and Tokenizer are shared app-wide services; nil creates defaults,
// a ModelInfo without downloads.
// AppValues resolves effective application config values for the per-space
// compression worker (nil disables it). SidecarAvailable reports whether the
// compression sidecar at an endpoint is ready, else why (nil = never ready).
type Options struct {
	IdleTTL          time.Duration
	ModelInfo        *modelinfo.Service
	Tokenizer        *tokenizer.Factory
	AppValues        func(ctx context.Context) (map[string]any, error)
	SidecarAvailable compressor.AvailableFunc
	// ShowProviderText reports whether an account may read the provider's own
	// (redacted) error text; nil means nobody.
	ShowProviderText func(ctx context.Context, accountID string) bool
	// Vectors keeps the embedding vectors of all accounts; nil leaves lore
	// matching by words alone. Companion is the sidecar's model of a name.
	Vectors   *vectors.Service
	Companion func(model string) vectors.Embedder
	// MediaLimit is the most bytes an account's media may take, 0 for no limit;
	// nil limits nobody.
	MediaLimit func(ctx context.Context, accountID string) (int64, error)
}

// ErrOpenFailed wraps every failure to open a profile space (unreadable or
// corrupt database, newer schema, bad secret key, bootstrap failure). The HTTP
// edge maps it to 503 so a broken profile space never looks like a server bug.
var ErrOpenFailed = errors.New("space: open failed")

type spaceEntry struct {
	space    *Space
	busy     int
	lastUsed time.Time
}

// Manager owns the open profile spaces of all accounts. State transitions
// (lazy open, sweep/close, delete) are serialized under one mutex, so a space
// is never observably in a half-closed state: BeginUse either reuses an open
// space or opens a fresh one after a close completes. Delete refuses pinned
// spaces with apperr.Busy; an absent space deletes idempotently.
type Manager struct {
	dataDir    string
	defs       *defaults.Manager
	clock      func() time.Time
	opts       Options
	modelInfo  *modelinfo.Service
	tokenizers *tokenizer.Factory
	loreSizes  *lore.Sizer

	mu     sync.Mutex
	spaces map[string]*spaceEntry
	// deleting reserves an account while its auth row is being deleted and
	// its space directory cleanup is running; BeginUse/Delete report Busy.
	deleting map[string]bool
	// checking counts running database checks per account; Delete reports Busy.
	checking map[string]int
}

// newLoreSizer counts lorebook sizes with the default tokenizer: a book belongs
// to no connection, and its size is shown as an estimate.
func newLoreSizer(tokenizers *tokenizer.Factory) *lore.Sizer {
	return lore.NewSizer(func() lore.CountFunc {
		if counter := tokenizers.ReadyDefault(); counter != nil {
			return counter.Count
		}
		return nil
	})
}

// NewManager builds a space manager rooted at dataDir. The clock is used for
// idle TTL accounting and is passed to the per-space profile config and seed
// managers.
func NewManager(dataDir string, defs *defaults.Manager, clock func() time.Time, opts Options) *Manager {
	if clock == nil {
		clock = time.Now
	}
	modelInfo := opts.ModelInfo
	if modelInfo == nil {
		// Not started: only the caller's own service downloads catalogs.
		modelInfo = modelinfo.New(dataDir, nil, clock)
	}
	opts.ModelInfo = modelInfo
	tokenizers := opts.Tokenizer
	if tokenizers == nil {
		tokenizers = tokenizer.NewFactory()
	}
	opts.Tokenizer = tokenizers
	return &Manager{
		dataDir:    dataDir,
		defs:       defs,
		clock:      clock,
		opts:       opts,
		modelInfo:  modelInfo,
		tokenizers: tokenizers,
		loreSizes:  newLoreSizer(tokenizers),
		spaces:     make(map[string]*spaceEntry),
		deleting:   make(map[string]bool),
		checking:   make(map[string]int),
	}
}

// BeginUse pins the account's space for the duration of a request or job and
// returns the pinned space plus an idempotent release function. The space is
// opened lazily on first use: <dataDir>/users/<id>/profile.db is opened and
// migrated, the manager stack is built, and ApplyMissing seeds the profile
// before the space is returned. Each call sweeps idle unpinned spaces.
func (m *Manager) BeginUse(ctx context.Context, accountID string) (*Space, func(), error) {
	if err := validateAccountID(accountID); err != nil {
		return nil, nil, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.deleting[accountID] {
		return nil, nil, apperr.Busy("space is being deleted")
	}
	now := m.clock()
	if err := m.sweepLocked(now); err != nil {
		return nil, nil, err
	}

	if entry, ok := m.spaces[accountID]; ok {
		entry.busy++
		entry.lastUsed = now
		return entry.space, m.releaseFunc(entry), nil
	}

	sp, err := m.openLocked(ctx, accountID)
	if err != nil {
		return nil, nil, fmt.Errorf("%w: %w", ErrOpenFailed, err)
	}
	entry := &spaceEntry{space: sp, busy: 1, lastUsed: now}
	m.spaces[accountID] = entry
	return sp, m.releaseFunc(entry), nil
}

// releaseFunc returns an idempotent release closure bound to one entry. The
// entry cannot be closed while busy > 0, so a release normally touches the
// live entry; after Manager.Close it only updates the detached entry.
func (m *Manager) releaseFunc(entry *spaceEntry) func() {
	var once sync.Once
	return func() {
		once.Do(func() {
			m.mu.Lock()
			defer m.mu.Unlock()
			if entry.busy > 0 {
				entry.busy--
			}
			entry.lastUsed = m.clock()
		})
	}
}

func (m *Manager) openLocked(ctx context.Context, accountID string) (*Space, error) {
	db, err := storage.Open(ctx, ProfileDBPath(m.dataDir, accountID), storage.Profile)
	if err != nil {
		return nil, fmt.Errorf("space: open profile db for %q: %w", accountID, err)
	}
	profile := config.NewProfileConfig(db, m.clock, m.defs.ProfileSchema())
	seeds := seed.New(db, profile, m.defs, m.clock)
	promptbookMgr := promptbook.New(db, m.clock, promptbookHooks())
	seeds.SetPromptbook(promptbookMgr)
	commandRegistry := commands.NewRegistry()
	quickReplies := quickreply.New(db, m.clock, quickreplyHooks(commandRegistry))
	seeds.SetQuickReplies(quickReplies)
	if _, err := seeds.ApplyMissing(ctx); err != nil {
		if cerr := db.Close(); cerr != nil {
			err = errors.Join(err, cerr)
		}
		return nil, fmt.Errorf("space: bootstrap profile for %q: %w", accountID, err)
	}
	bus := NewNotifyBus()
	var (
		chats       *chat.Store
		chatManager *chat.Manager
		genManager  *generation.Manager
		guidedMgr   *guided.Manager
		imagesMgr   *images.Manager
	)
	fail := func(err error) (*Space, error) {
		if genManager != nil {
			if cerr := genManager.Close(); cerr != nil {
				err = errors.Join(err, fmt.Errorf("space: close generation manager for %q: %w", accountID, cerr))
			}
		}
		if chatManager != nil {
			if cerr := chatManager.Close(); cerr != nil {
				err = errors.Join(err, fmt.Errorf("space: close chat manager for %q: %w", accountID, cerr))
			}
		}
		bus.Close()
		if chats != nil {
			if cerr := chats.Close(); cerr != nil {
				err = errors.Join(err, fmt.Errorf("space: close chat store for %q: %w", accountID, cerr))
			}
		}
		if cerr := db.Close(); cerr != nil {
			err = errors.Join(err, fmt.Errorf("space: close profile db for %q: %w", accountID, cerr))
		}
		return nil, err
	}
	profile.SetNotifier(func() {
		chat.PublishChange(bus, scroll.Change{ChatID: "", Kind: scroll.ChangeProfile})
	})

	sec, err := secrets.New(db, SecretKeyPath(m.dataDir, accountID), m.clock)
	if err != nil {
		return fail(fmt.Errorf("space: open secret manager for %q: %w", accountID, err))
	}
	prov := provider.New(db, sec, api.DefaultRegistry(), m.modelInfo, m.tokenizers, m.clock)
	if show := m.opts.ShowProviderText; show != nil {
		prov.SetProviderTextPolicy(func(ctx context.Context) bool { return show(ctx, accountID) })
	}
	sec.References = prov
	sec.SetNotifier(func(secretName string) {
		// Secret account changes alter provider identity for every connection
		// using the account; publish a profile-wide connection change.
		chat.PublishChange(bus, scroll.Change{ChatID: "", Kind: scroll.ChangeConnection, RefID: ""})
	})
	prov.SetNotifier(func(connectionID string) {
		chat.PublishChange(bus, scroll.Change{ChatID: "", Kind: scroll.ChangeConnection, RefID: connectionID})
	})
	profile.AddValidator(profileConnectionRefValidator(prov))
	profile.AddValidator(profileWorldTriggersValidator)

	extMgr := extensions.NewManager(m.clock)
	universes := universe.New(db, m.clock, universeHooks(extMgr))
	characters := character.New(db, m.clock, characterHooks(extMgr))
	lorebooks := lorebook.New(db, m.clock, lorebookHooks())
	actionTags := commands.NewActionRegistry()
	if err := actionTags.Register(commands.ActionTag{Tag: "db", Commands: true}); err != nil {
		return fail(fmt.Errorf("space: register action tags for %q: %w", accountID, err))
	}
	if err := actionTags.Register(commands.ActionTag{Tag: "expression", Commands: true, Command: "expression", Inline: true}); err != nil {
		return fail(fmt.Errorf("space: register action tags for %q: %w", accountID, err))
	}
	// Last: left open it takes the rest of the reply, but not the tags in it.
	if err := actionTags.Register(commands.ActionTag{Tag: "choices", Commands: true, Command: "choices", Tail: true}); err != nil {
		return fail(fmt.Errorf("space: register action tags for %q: %w", accountID, err))
	}
	mediaStore := media.NewStore(MediaDir(m.dataDir, accountID))
	if limit := m.opts.MediaLimit; limit != nil {
		mediaStore.SetLimit(func(ctx context.Context) (int64, error) { return limit(ctx, accountID) })
	}
	mediaMgr := media.NewManager(db, mediaStore, m.clock, mediaHooks(characters, universes, func() *chat.Manager { return chatManager }))
	wireMediaHooks(seeds, characters, universes, mediaMgr)

	notifyChange := func(kind, id string) {
		bus.Publish(topicLibraryChanged, map[string]string{"kind": kind, "id": id})
	}
	universes.SetNotifier(notifyChange)
	characters.SetNotifier(notifyChange)
	lorebooks.SetNotifier(notifyChange)
	promptbookMgr.SetNotifier(notifyChange)
	quickReplies.SetNotifier(notifyChange)

	catalogSvc, err := catalog.New(catalog.Deps{
		DB:           db,
		Universes:    universes,
		Characters:   characters,
		Lorebooks:    lorebooks,
		Promptbook:   promptbookMgr,
		QuickReplies: quickReplies,
		Providers:    prov,
		Assets:       mediaAssetPort(mediaMgr),
		Clock:        m.clock,
		DefaultsRoot: m.defs.Dirs(),
		Starter:      seeds,
	})
	if err != nil {
		return fail(fmt.Errorf("space: build catalog service for %q: %w", accountID, err))
	}

	sharingMgr := sharing.New(m.dataDir, accountID)
	uiState := uistate.New(db, bus, m.clock, uistate.Options{})

	seeds.RegisterResetHook("providers", func(ctx context.Context, tx storage.Tx, opts seed.ResetOptions) error {
		if opts.DropConnections {
			if err := prov.ResetTx(ctx, tx); err != nil {
				return err
			}
		}
		if opts.DropSecrets {
			if err := sec.ResetTx(ctx, tx); err != nil {
				return err
			}
		}
		return nil
	})
	seeds.RegisterResetHook("lorebooks", func(ctx context.Context, tx storage.Tx, _ seed.ResetOptions) error {
		return lorebooks.ResetTx(ctx, tx)
	})
	seeds.RegisterResetHook("universes", func(ctx context.Context, tx storage.Tx, _ seed.ResetOptions) error {
		return universes.ResetTx(ctx, tx)
	})
	seeds.RegisterResetHook("characters", func(ctx context.Context, tx storage.Tx, _ seed.ResetOptions) error {
		return characters.ResetTx(ctx, tx)
	})
	seeds.RegisterResetHook("promptbook", func(ctx context.Context, tx storage.Tx, _ seed.ResetOptions) error {
		return promptbookMgr.ResetTx(ctx, tx)
	})
	seeds.RegisterResetHook("quickreplies", func(ctx context.Context, tx storage.Tx, _ seed.ResetOptions) error {
		return quickReplies.ResetTx(ctx, tx)
	})
	seeds.RegisterResetHook("uistate", func(ctx context.Context, tx storage.Tx, _ seed.ResetOptions) error {
		return uiState.ResetTx(ctx, tx)
	})

	chats = chat.NewStore(ChatDir(m.dataDir, accountID), chat.StoreOptions{
		IdleTTL: m.opts.IdleTTL,
		Clock:   m.clock,
	})
	ledger := usage.New(db, chats, m.clock)
	ledger.KeepDays = func(ctx context.Context) (int, error) { return detailsDays(ctx, profile, m.defs) }
	prov.SetCallRecorder(ledger.Record)
	chatOpts := chatHooks(universes, prov, promptbookMgr, lorebooks, profile, m.defs)
	var partyMgr *party.Manager
	chatOpts.GreetingRoster = func(ctx context.Context, tx storage.Tx) (scroll.PartyRoster, error) {
		return partyMgr.PromptRoster(ctx, tx)
	}
	chatOpts.InitParty = func(ctx context.Context, tx storage.Tx, personaID *string, characterIDs []string) error {
		var err error
		if personaID == nil {
			err = partyMgr.InitTx(ctx, tx)
		} else {
			err = partyMgr.InitPersonaTx(ctx, tx, *personaID)
		}
		if err != nil {
			return err
		}
		if err := partyMgr.SeedMembersTx(ctx, tx, characterIDs); err != nil {
			return err
		}
		return chatCards{universes, characters, partyMgr, extMgr}.initTx(ctx, tx)
	}
	chatOpts.CloneChat = append(chatOpts.CloneChat, func(ctx context.Context, srcTx, dstTx storage.Tx) error {
		return partyMgr.Clone(ctx, srcTx, dstTx)
	})
	cards := func() chatCards { return chatCards{universes, characters, partyMgr, extMgr} }
	chatOpts.ReplyValues = extMgr
	chatOpts.UniverseChanged = func(ctx context.Context, tx storage.Tx) error { return cards().initTx(ctx, tx) }
	chatOpts.CloneChat = append(chatOpts.CloneChat, extMgr.Clone)
	imgBranchHook, imgRollbackHook, imgDeleteHook := imageChatHooks(func() *images.Manager { return imagesMgr })
	chatOpts.BranchChat = append(chatOpts.BranchChat, imgBranchHook)
	chatOpts.NamesBack = func(ctx context.Context, tx storage.Tx, names map[string]string) error {
		return partyMgr.NamesBackTx(ctx, tx, names)
	}
	chatOpts.NamesCameBack = func(chatID string) { partyMgr.NamesCameBack(chatID) }
	chatOpts.TurnsDeleted = func(ctx context.Context, tx storage.Tx, boundaryIDs []string) error {
		if imagesMgr == nil {
			return nil
		}
		return imagesMgr.RemoveTurnsTx(ctx, tx, boundaryIDs)
	}
	chatOpts.RollbackBranch = append(chatOpts.RollbackBranch, imgRollbackHook)
	// The tracks made in a chat are its own, as its pictures are.
	chatOpts.AfterBranch = append(chatOpts.AfterBranch, func(ctx context.Context, info chat.BranchHookInfo) error {
		return mediaMgr.CopyChatTracks(ctx, info.SourceChatID, info.DestChatID)
	})
	chatOpts.RollbackBranch = append(chatOpts.RollbackBranch, func(ctx context.Context, info chat.BranchHookInfo) {
		_ = db.Write(ctx, func(tx storage.Tx) error {
			return mediaMgr.AssetCleanerTx(ctx, tx, media.KindChat, info.DestChatID)
		})
	})
	chatOpts.DeleteChatTx = append(chatOpts.DeleteChatTx, func(ctx context.Context, tx storage.Tx, chatID string) error {
		return mediaMgr.AssetCleanerTx(ctx, tx, media.KindChat, chatID)
	})
	chatOpts.DeleteChat = append(chatOpts.DeleteChat, imgDeleteHook)
	// Chat-scoped UI-state rows use scope "chat:<chatID>". DeleteChatTx runs
	// inside the profile registry delete transaction after the CAS DELETE
	// succeeds, so the scope rows and scope_removed event commit atomically
	// with the chat removal (a hook error rolls back the registry delete and
	// stays retryable). AfterDeleteChat publishes the ui-state change
	// notification after the registry commit and ChangeDeleted publish; it is
	// notification-only.
	chatOpts.DeleteChatTx = append(chatOpts.DeleteChatTx, func(ctx context.Context, tx storage.Tx, chatID string) error {
		_, err := uiState.DeleteScopeTx(ctx, tx, "chat:"+chatID)
		return err
	})
	chatOpts.AfterDeleteChat = append(chatOpts.AfterDeleteChat, func(ctx context.Context, chatID string) {
		if genManager != nil {
			genManager.CancelJobsForOwner(generation.Owner{Kind: generation.OwnerChat, ID: chatID})
		}
		uiState.PublishChanged()
	})
	chatManager = chat.NewManager(db, chats, bus, m.clock, chat.Options{
		Hooks: chatOpts,
	})
	// Before any chat opens: opening one may put rows back beside its images.
	chatManager.RegisterPositionSource(images.PositionSource{})
	if err := chatManager.RegisterSettingKeys(party.SettingKeys()...); err != nil {
		return fail(fmt.Errorf("space: register party chat settings for %q: %w", accountID, err))
	}
	if err := chatManager.RegisterSettingKeys(historySettingKeys()...); err != nil {
		return fail(fmt.Errorf("space: register history chat settings for %q: %w", accountID, err))
	}
	if err := chatManager.RegisterSettingKeys(imageSettingKeys()...); err != nil {
		return fail(fmt.Errorf("space: register image chat settings for %q: %w", accountID, err))
	}
	if err := chatManager.RegisterSettingKeys(scrollSettingKeys()...); err != nil {
		return fail(fmt.Errorf("space: register lore and recall chat settings for %q: %w", accountID, err))
	}
	if err := chatManager.RegisterSettingKeys(advanceSettingKeys()...); err != nil {
		return fail(fmt.Errorf("space: register scene limit chat settings for %q: %w", accountID, err))
	}
	if err := chatManager.RegisterSettingKeys(expressionSettingKeys()...); err != nil {
		return fail(fmt.Errorf("space: register expression settings for %q: %w", accountID, err))
	}
	if err := chatManager.RegisterSettingKeys(musicSettingKeys()...); err != nil {
		return fail(fmt.Errorf("space: register music chat settings for %q: %w", accountID, err))
	}
	if err := chatManager.RegisterSettingKeys(speechSettingKeys()...); err != nil {
		return fail(fmt.Errorf("space: register speech chat settings for %q: %w", accountID, err))
	}
	partyMgr = party.NewManager(chats, bus, m.clock, partyHooks(chatManager, prov, characters, profile, m.defs,
		func(ctx context.Context, tx storage.Tx, ids []string) error { return cards().joinedTx(ctx, tx, ids) }))
	refScanner := newEntityReferenceScanner(chatManager, partyMgr, profile)
	universes.SetDeleteReferencePreparer(refScanner.deletePreparer(refKindUniverse))
	characters.SetDeleteReferencePreparer(refScanner.deletePreparer(refKindCharacter))
	lorebooks.SetDeleteReferencePreparer(refScanner.deletePreparer(refKindLorebook))
	promptbookMgr.SetDeleteReferencePreparer(refScanner.deletePreparer(refKindPromptbook))
	extMgr.SetStoreHooks(extensionStoreHooks(cards(), chatManager, mediaMgr))

	scrollEngine := scroll.NewEngine(scroll.EngineOptions{Clock: m.clock, Meaning: m.meaningFunc(profile, prov)})
	resolver := newPromptProfileResolver(profile, m.defs, universes, characters, lorebooks, promptbookMgr, mediaMgr)
	musicMgr := music.NewManager(music.Deps{
		Chat: chatManager, Media: mediaMgr, Settings: musicSettingsFunc(profile, m.defs, chatManager), Clock: m.clock,
		Making:            musicMakingFunc(profile, m.defs, chatManager, universes),
		ResolveConnection: imageResolveConnectionFunc(prov),
		Generate:          prov.GenerateMusic,
		MadeToday:         prov.MadeToday,
		DuringChat:        musicDuringChatFunc(prov, chatManager),
	})
	promptSource := chat.NewPromptSource(chatManager, promptSourceDeps(resolver, partyMgr, extMgr, cards(), musicMgr))
	connResolver := newConnectionResolver(prov, chatManager, partyMgr, profile, m.defs)
	imageSettings := imageSettingsProvider{profile: profile, defs: m.defs, chat: chatManager, universes: universes}
	imagesMgr, err = images.NewManager(images.Deps{
		DB:                db,
		Chat:              chatManager,
		Chats:             chats,
		Store:             mediaStore,
		Media:             mediaMgr,
		GenerateImage:     imageGenerateFunc(prov),
		MadeToday:         prov.MadeToday,
		ReferenceLimit:    prov.ReferenceLimit,
		GenerateText:      imageGenerateTextFunc(prov),
		ShareReplyPrompt:  imageShareReplyFunc(m.defs, m.modelInfo, m.clock),
		ResolveConnection: imageResolveConnectionFunc(prov),
		ScrollConnection:  imageScrollConnectionFunc(prov, profile, m.defs),
		Scroll:            scrollEngine,
		PromptSource:      promptSource,
		Settings:          imageSettings,
		EntityInfo:        imageEntityInfo(characters, universes),
		PendingImages: func(ctx context.Context, chatID string) ([]generation.ImagePayload, error) {
			return genManager.PendingImages(ctx, chatID)
		},
		Clock: m.clock,
	})
	if err != nil {
		return fail(fmt.Errorf("space: build images manager for %q: %w", accountID, err))
	}
	catalogSvc.SetChatPort(chatExportPort{chat: chatManager, party: partyMgr, extensions: extMgr, images: imagesMgr, media: mediaMgr, providers: prov})
	speechMgr := speech.NewManager(speech.Deps{
		Chat:              chatManager,
		Store:             mediaStore,
		Settings:          speechSettingsFunc(profile, m.defs, chatManager),
		Voice:             speechVoiceFunc(chatManager, partyMgr, characters, universes),
		ResolveConnection: imageResolveConnectionFunc(prov),
		Generate:          prov.GenerateSpeech,
		Clock:             m.clock,
	})
	commandRegistry.SetDataExecutor(chatManager)
	commandRegistry.SetStoreExecutor(extMgr)
	expressionMgr := expression.NewManager(expression.Deps{
		Chat: chatManager, Party: partyMgr, Media: mediaMgr,
		Settings: expressionSettingsFunc(profile, m.defs, chatManager),
		Galleries: func(ctx context.Context, chatID string) (out []pictures.Gallery, err error) {
			err = chatManager.ReadTx(ctx, chatID, func(tx storage.Tx) error {
				out, err = PictureGalleriesTx(ctx, tx, universes, partyMgr, mediaMgr)
				return err
			})
			return out, err
		},
		ViewsPerPlace: func(ctx context.Context, chatID string) (int, error) {
			settings, err := imageSettings.EffectiveImageSettings(ctx, chatID)
			return settings.AutoLimit.PerName, err
		},
		SceneInTheMaking: imagesMgr.SceneInTheMaking,
		MakeScene: func(ctx context.Context, req images.SceneRequest) (commands.Result, error) {
			payload, outcome, err := imagesMgr.AskScene(ctx, req)
			if err != nil {
				return commands.Result{}, err
			}
			switch outcome {
			case images.SceneOff:
				return commands.Result{Kind: commands.ResultToast, Message: "No picture of this place, and making backgrounds is off"}, nil
			case images.SceneWaits:
				return commands.Result{Kind: commands.ResultToast, Message: "The background waits until the limit has room"}, nil
			case images.SceneMaking:
				return commands.Result{Kind: commands.ResultToast, Message: "A picture of this place is being made"}, nil
			}
			res, err := genManager.SubmitImage(ctx, req.ChatID, payload, images.AutoKey(payload))
			if err == nil {
				res.Message = "The background is being made"
			}
			return res, err
		},
	})
	commandRegistry.SetExpressionExecutor(expressionMgr)
	commandRegistry.SetMusicExecutor(musicMgr)
	commandRegistry.SetChoicesExecutor(chatManager.SetReplyChoices)
	var sp *Space
	genManager, err = generation.New(generation.Options{
		Clock:              m.clock,
		DB:                 db,
		Chats:              chats,
		Chat:               chatManager,
		Party:              partyMgr,
		Scroll:             scrollEngine,
		PromptSource:       promptSource,
		Commands:           commandRegistry,
		ActionTags:         actionTags,
		Providers:          prov,
		ProfileSettings:    generationProfileSettings(profile, m.defs),
		ConnectionResolver: connResolver.resolve,
		AdmissionHint:      composeAdmissionHint(prov, imageSettings, speechMgr, musicMgr, func() *guided.Manager { return guidedMgr }),
		OwnerExists:        generationOwnerExists(chatManager, characters, universes),
		ValidateAction:     composeValidateAction(imagesMgr, speechMgr, musicMgr, func() *guided.Manager { return guidedMgr }),
		PrepareAction:      imagesMgr.PrepareAction,
		TargetLockResolver: imagesMgr.ResolveTargetLock,
		FollowExpression:   expressionMgr.Follow,
		AutoPicture:        imagesMgr.AskPicture,
		AfterReply: func(ctx context.Context, job *generation.JobHandle, replyRowID string) error {
			payloads, err := imagesMgr.AutoImage(ctx, job, replyRowID)
			for _, payload := range payloads {
				_, serr := genManager.SubmitFollowUp(ctx, generation.SubmitRequest{
					Owner: generation.Owner{Kind: generation.OwnerChat, ID: job.ChatID()}, Type: "image",
					Payload: payload, IdempotencyKey: images.AutoKey(payload),
				})
				err = errors.Join(err, serr)
			}
			return errors.Join(err, musicMgr.MakeWanted(ctx, job.ChatID(), replyRowID))
		},
		JobHold: func() (func(), bool) {
			return sp.holdJob()
		},
	})
	if err != nil {
		return fail(fmt.Errorf("space: build generation manager for %q: %w", accountID, err))
	}
	chatManager.SetStageRunner(genManager)
	commandRegistry.SetActionQueue(genManager)
	musicMgr.SetQueue(genManager)
	guidedMgr, err = newGuidedManager(profile, m.defs, prov, genManager)
	if err != nil {
		return fail(fmt.Errorf("space: build guided manager for %q: %w", accountID, err))
	}
	profile.AddValidator(guidedProfileValidator(func() *guided.Manager { return guidedMgr }))
	wireOwnerActionHooks(seeds, characters, universes, mediaMgr, genManager)
	if err := genManager.RegisterExecutor(generation.KindGuided, guidedMgr.Executor()); err != nil {
		return fail(fmt.Errorf("space: register guided executor for %q: %w", accountID, err))
	}
	if err := genManager.RegisterExecutor(generation.KindImage, imagesMgr); err != nil {
		return fail(fmt.Errorf("space: register image executor for %q: %w", accountID, err))
	}
	if err := genManager.RegisterExecutor(generation.KindEntityImage, imagesMgr); err != nil {
		return fail(fmt.Errorf("space: register entity image executor for %q: %w", accountID, err))
	}
	if err := genManager.RegisterExecutor(generation.KindMusic, musicMgr); err != nil {
		return fail(fmt.Errorf("space: register music executor for %q: %w", accountID, err))
	}
	if err := genManager.RegisterExecutor(generation.KindTTS, speechMgr); err != nil {
		return fail(fmt.Errorf("space: register speech executor for %q: %w", accountID, err))
	}
	if err := imagesMgr.Recover(ctx); err != nil {
		return fail(fmt.Errorf("space: recover images for %q: %w", accountID, err))
	}
	prov.ScrollDefaults = func(ctx context.Context) (*scroll.ConnectionScroll, error) {
		return effectiveScrollFallback(ctx, profile, m.defs)
	}
	prov.ConnectionReferences = newConnectionReferenceChecker(chatManager, partyMgr, profile)
	extMgr.SetNotifier(func(chatID string, change scroll.Change) {
		if change.ChatID == "" {
			change.ChatID = chatID
		}
		chat.PublishChange(bus, change)
	})
	notifyStop, notifyDone := startChangeSubscriber(bus, scrollEngine)

	sp = &Space{
		AccountID: accountID,
		DB:        db,
		Profile:   profile,
		Seeds:     seeds,
		Notify:    bus,
		Secrets:   sec,
		Providers: prov,
		vectorModel: func(ctx context.Context) (vectors.Embedder, VectorStatus) {
			return m.embedder(ctx, profile, prov)
		},
		Universes:    universes,
		Characters:   characters,
		Lorebooks:    lorebooks,
		LoreSizes:    m.loreSizes,
		Promptbook:   promptbookMgr,
		QuickReplies: quickReplies,
		Media:        mediaMgr,
		Images:       imagesMgr,
		Speech:       speechMgr,
		Expressions:  expressionMgr,
		Music:        musicMgr,
		Catalog:      catalogSvc,
		Sharing:      sharingMgr,
		UIState:      uiState,
		Chat:         chatManager,
		Chats:        chats,
		Usage:        ledger,
		Extensions:   extMgr,
		Party:        partyMgr,
		ProfileFile: profilefile.New(profilefile.Deps{
			Dir: ProfileDir(m.dataDir, accountID), Clock: m.clock, Catalog: catalogSvc,
			Universes: universes, Characters: characters, Lorebooks: lorebooks, Promptbook: promptbookMgr,
			QuickReplies: quickReplies, Providers: prov, Secrets: sec, Profile: profile, UIState: uiState, Chat: chatManager, Media: mediaMgr,
		}),
		Scroll:       scrollEngine,
		Commands:     commandRegistry,
		Generation:   genManager,
		Guided:       guidedMgr,
		ActionTags:   actionTags,
		promptSource: promptSource, defs: m.defs,
		connectionResolver: connResolver, clock: m.clock,
		notifyStop: notifyStop, notifyDone: notifyDone,
		presence: cachekeep.NewPresenceCoordinator(cachekeep.DefaultActivityWindowSecs, m.clock),
	}
	sp.compression = startCompressionWorker(sp, m.opts)
	sp.expiry = startDetailExpiry(sp)
	if catalog, ok := m.defs.CacheCatalog(); ok {
		sp.keeper = startCacheKeeper(sp, catalog, m.modelInfo)
	}
	return sp, nil
}

// sweepLocked closes every unpinned space idle for at least IdleTTL. Closing
// happens under the manager lock so no concurrent BeginUse can observe a
// closing handle.
func (m *Manager) sweepLocked(now time.Time) error {
	if m.opts.IdleTTL <= 0 {
		return nil
	}
	var errs []error
	for id, entry := range m.spaces {
		if entry.busy > 0 {
			continue
		}
		if now.Sub(entry.lastUsed) < m.opts.IdleTTL {
			continue
		}
		if !entry.space.tryBeginClosing() {
			continue
		}
		delete(m.spaces, id)
		if err := entry.space.Close(); err != nil {
			errs = append(errs, fmt.Errorf("space: close idle space %q: %w", id, err))
		}
	}
	return errors.Join(errs...)
}

// Delete removes an account's profile space without any external commit step.
// It refuses pinned spaces with apperr.Busy, closes the DB handle before
// removing <dataDir>/users/<id>, and is idempotent when the space does not
// exist.
func (m *Manager) Delete(ctx context.Context, accountID string) error {
	return m.DeleteWithCommit(ctx, accountID, nil)
}

// DeleteWithCommit removes an account's profile space in an ordered,
// serialized sequence:
//  1. validate and reserve the account (refusing busy spaces with apperr.Busy);
//  2. close the open space handle; a close failure leaves files untouched;
//  3. run commit (for example the auth account delete transaction); a commit
//     failure releases the reservation and keeps all space files intact;
//  4. remove the space directory only after commit succeeds, reporting a
//     cleanup failure as an error (the account row is already gone).
//
// While reserved, BeginUse and concurrent Delete for the account report Busy.
func (m *Manager) DeleteWithCommit(ctx context.Context, accountID string, commit func() error) error {
	if err := validateAccountID(accountID); err != nil {
		return err
	}
	m.mu.Lock()
	if m.deleting[accountID] {
		m.mu.Unlock()
		return apperr.Busy("space is being deleted")
	}
	if m.checking[accountID] > 0 {
		m.mu.Unlock()
		return apperr.Busy("space databases are being checked")
	}
	var entry *spaceEntry
	if existing, ok := m.spaces[accountID]; ok {
		if existing.busy > 0 || !existing.space.tryBeginClosing() {
			m.mu.Unlock()
			return apperr.Busy("space is in use")
		}
		entry = existing
		delete(m.spaces, accountID)
	}
	m.deleting[accountID] = true
	m.mu.Unlock()

	releaseReservation := func() {
		m.mu.Lock()
		delete(m.deleting, accountID)
		m.mu.Unlock()
	}
	if entry != nil {
		if err := entry.space.Close(); err != nil {
			releaseReservation()
			return fmt.Errorf("space: close %q: %w", accountID, err)
		}
	}
	if commit != nil {
		if err := commit(); err != nil {
			releaseReservation()
			return err
		}
	}
	if err := os.RemoveAll(ProfileDir(m.dataDir, accountID)); err != nil {
		releaseReservation()
		return fmt.Errorf("space: remove space directory for %q: %w", accountID, err)
	}
	releaseReservation()
	return nil
}

// Close closes and forgets every open space (including pinned ones) and joins
// any close errors. It is intended for shutdown.
func (m *Manager) Close(ctx context.Context) error {
	m.mu.Lock()

	var errs []error
	for id, entry := range m.spaces {
		delete(m.spaces, id)
		if err := entry.space.Close(); err != nil {
			errs = append(errs, fmt.Errorf("space: close %q: %w", id, err))
		}
	}
	m.mu.Unlock()
	return errors.Join(errs...)
}

// validateAccountID accepts only a single safe path segment. Account ids come
// from auth and are opaque; empty ids, path separators, and traversal forms
// are rejected with apperr.Validation.
func validateAccountID(id string) error {
	if id == "" || id == "." || id == ".." {
		return apperr.Validation("invalid account id", "account id must be a safe path segment")
	}
	if strings.HasPrefix(id, ".") || strings.HasSuffix(id, ".") {
		return apperr.Validation("invalid account id", "account id must be a safe path segment")
	}
	for _, r := range id {
		switch {
		case r >= 'a' && r <= 'z':
		case r >= 'A' && r <= 'Z':
		case r >= '0' && r <= '9':
		case r == '-' || r == '_' || r == '.':
		default:
			return apperr.Validation("invalid account id", "account id must be a safe path segment")
		}
	}
	return nil
}
