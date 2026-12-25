package space

import (
	"context"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/extensions"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

// ActiveExtensionDefinitionsTx resolves the chat's active universe card inside
// the chat transaction's settings snapshot and returns its valid extension
// definitions in card order. A missing card or universe id yields no
// definitions; malformed stored definitions are skipped. It is the single
// shared active-definition resolver for store hooks, chat hooks, PromptSource,
// and the GET extensions route. An optional extension manager makes validation
// use its caps; without one, package DefaultCaps apply.
func ActiveExtensionDefinitionsTx(ctx context.Context, tx storage.Tx, universes *universe.Manager, extMgrs ...*extensions.Manager) ([]extensions.Definition, error) {
	var extMgr *extensions.Manager
	if len(extMgrs) > 0 {
		extMgr = extMgrs[0]
	}
	values, err := chat.SettingsValuesTx(ctx, tx)
	if err != nil {
		return nil, err
	}
	universeID, _ := values[chat.SettingUniverseID].(string)
	universeID = strings.TrimSpace(universeID)
	if universeID == "" {
		return []extensions.Definition{}, nil
	}
	card, err := universes.Get(ctx, universeID)
	if err != nil {
		if apperr.Is(err, apperr.CodeNotFound) {
			return []extensions.Definition{}, nil
		}
		return nil, err
	}
	raws := card.Data.ExtensionRaws()
	if extMgr != nil {
		return extMgr.ValidDefinitions(raws), nil
	}
	return extensions.ValidDefinitions(raws), nil
}

// extensionChatHooks returns the chat creation init hook (seed extension init
// records) and branch clone hook (copy extension records) wired into
// chat.Hooks for this space.
func extensionChatHooks(extMgr *extensions.Manager, universes *universe.Manager) (
	func(context.Context, storage.Tx) error,
	func(context.Context, storage.Tx, storage.Tx) error,
) {
	initHook := func(ctx context.Context, tx storage.Tx) error {
		defs, err := ActiveExtensionDefinitionsTx(ctx, tx, universes, extMgr)
		if err != nil {
			return err
		}
		if len(defs) == 0 {
			return nil
		}
		return extMgr.InitTx(ctx, tx, defs)
	}
	cloneHook := func(ctx context.Context, srcTx, dstTx storage.Tx) error {
		return extMgr.Clone(ctx, srcTx, dstTx)
	}
	return initHook, cloneHook
}

// extensionStoreHooks wires the /store executor's chat transaction access and
// active definition resolution. When an extension manager is supplied its caps
// govern active-definition validation; otherwise package DefaultCaps apply.
func extensionStoreHooks(universes *universe.Manager, chatMgr *chat.Manager, extMgrs ...*extensions.Manager) extensions.StoreHooks {
	var extMgr *extensions.Manager
	if len(extMgrs) > 0 {
		extMgr = extMgrs[0]
	}
	return extensions.StoreHooks{
		ReadChat:   chatMgr.ReadTx,
		RowVersion: chatMgr.RowVersionTx,
		WriteChat:  chatMgr.WriteTx,
		Definitions: func(ctx context.Context, tx storage.Tx) ([]extensions.Definition, error) {
			return ActiveExtensionDefinitionsTx(ctx, tx, universes, extMgr)
		},
	}
}
