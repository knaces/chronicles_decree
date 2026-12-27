package extensions

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/pictures"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// StoreHooks provide the chat transaction access and active card definition
// resolution the /store command executor needs. Space wiring supplies these;
// nil hooks make /store return apperr.NotConfigured without mutating state.
type StoreHooks struct {
	ReadChat    func(ctx context.Context, chatID string, fn func(tx storage.Tx) error) error
	WriteChat   func(ctx context.Context, chatID string, fn func(tx storage.Tx) error) error
	Definitions func(ctx context.Context, tx storage.Tx) ([]Definition, error)
	// RowVersion names the text a row shows now, "" when the row is gone. Nil
	// keeps no history of the writes.
	RowVersion func(ctx context.Context, tx storage.Tx, rowID string) (string, error)
	// NewestRow names the message a write without a reply belongs to, "" when
	// the write is a starting value of the chat.
	NewestRow func(ctx context.Context, tx storage.Tx) (string, error)
	// Galleries are those the chat's pictures come from. Nil finds none.
	Galleries func(ctx context.Context, tx storage.Tx) ([]pictures.Gallery, error)
}

// writeTx runs one change on the values of the message it belongs to: the reply
// that made it or, when the user did, the message that is the newest now.
func (m *Manager) writeTx(ctx context.Context, tx storage.Tx, inv commands.Invocation,
	cmd commands.StoreCommand, defs []Definition) (rec Record, err error) {
	rowID, version := "", ""
	if inv.Meta.Context == commands.ContextGenerated {
		rowID = cmp.Or(inv.Meta.Reply.RowID, inv.Meta.Reply.AnchorRowID)
	}
	if hooks := m.storeHooks(); hooks.RowVersion != nil && hooks.NewestRow != nil {
		if rowID == "" {
			if rowID, err = hooks.NewestRow(ctx, tx); err != nil {
				return Record{}, err
			}
		}
		if rowID != "" {
			if version, err = hooks.RowVersion(ctx, tx, rowID); err != nil {
				return Record{}, err
			}
		}
	}
	err = m.changeTx(ctx, tx, rowID, version, func() error {
		if cmd.Action == commands.StoreActionDelete {
			rec, err = m.Delete(ctx, tx, cmd.ExtUID, cmd.Namespace, cmd.Entry, cmd.ExpectedRevision)
			return err
		}
		if cmd.Action != commands.StoreActionSet {
			current, exists, err := readStoredRecordTx(ctx, tx, cmd.ExtUID, cmd.Namespace, cmd.Entry)
			if err != nil {
				return err
			}
			var held *string
			if exists {
				held = &current.ValueJSON
			}
			def, _ := definitionByUID(defs, strings.TrimSpace(cmd.ExtUID))
			ns, ok := def.namespace(strings.TrimSpace(cmd.Namespace))
			if !ok {
				return apperr.NotFound("extension namespace not found")
			}
			if cmd.Value, err = amendValue(ns, cmd.Action, held, cmd.Value); err != nil {
				return err
			}
		}
		if err := validateDeclaredValue(defs, cmd); err != nil {
			return err
		}
		rec, err = m.Set(ctx, tx, defs, cmd.ExtUID, cmd.Namespace, cmd.Entry, cmd.Value, cmd.ExpectedRevision)
		return err
	})
	return rec, err
}

// SetStoreHooks wires chat access and active card definition resolution for
// the /store command executor.
func (m *Manager) SetStoreHooks(hooks StoreHooks) {
	m.mu.Lock()
	m.hooks = hooks
	m.mu.Unlock()
}

func (m *Manager) storeHooks() StoreHooks {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.hooks
}

// resolveStoreTarget checks the target of cmd and gives it the ext_uid that the
// chat uses for what character means.
func resolveStoreTarget(defs []Definition, character string, cmd *commands.StoreCommand) error {
	if strings.TrimSpace(cmd.ExtUID) == "" || strings.TrimSpace(cmd.Namespace) == "" || strings.TrimSpace(cmd.Entry) == "" {
		return apperr.Validation("invalid /store target", "ext_uid, namespace, and entry are required")
	}
	def, err := resolveUID(defs, character, cmd.ExtUID)
	if err != nil {
		return err
	}
	cmd.ExtUID = def.ExtUID
	if _, ok := def.namespace(strings.TrimSpace(cmd.Namespace)); !ok {
		return apperr.NotFound("extension namespace not found")
	}
	return nil
}

// ResolveDeclared implements commands.StoreExecutor: it looks name up among the
// commands the chat's cards declare.
func (m *Manager) ResolveDeclared(ctx context.Context, chatID, character, name string) (commands.StoreBinding, bool, error) {
	hooks := m.storeHooks()
	if hooks.ReadChat == nil || hooks.Definitions == nil {
		return commands.StoreBinding{}, false, nil
	}
	var (
		binding commands.StoreBinding
		ok      bool
	)
	err := hooks.ReadChat(ctx, chatID, func(tx storage.Tx) error {
		defs, err := hooks.Definitions(ctx, tx)
		if err != nil {
			return err
		}
		def, found, err := pick(defs, character, "/"+name, func(d Definition) bool {
			_, has := d.command(name)
			return has
		})
		if err != nil || !found {
			return err
		}
		cmd, _ := def.command(name)
		binding, ok = commands.StoreBinding{ExtUID: def.ExtUID, Namespace: cmd.Target}, true
		return nil
	})
	return binding, ok, err
}

// StoreValues implements commands.StoreExecutor.
func (m *Manager) StoreValues(ctx context.Context, chatID, character string) (map[string]any, error) {
	hooks := m.storeHooks()
	out := map[string]any{}
	if hooks.ReadChat == nil || hooks.Definitions == nil {
		return out, nil
	}
	err := hooks.ReadChat(ctx, chatID, func(tx storage.Tx) error {
		defs, err := hooks.Definitions(ctx, tx)
		if err != nil {
			return err
		}
		records, err := m.ListRecords(ctx, tx)
		if err != nil {
			return err
		}
		out, err = recordValues(defs, records, character)
		return err
	})
	return out, err
}

// Galleries lists the galleries a chat can use, for the text of a character its
// own first. It implements commands.StoreExecutor.
func (m *Manager) Galleries(ctx context.Context, chatID, character string) ([]pictures.Gallery, error) {
	hooks := m.storeHooks()
	if hooks.ReadChat == nil || hooks.Galleries == nil {
		return nil, nil
	}
	var out []pictures.Gallery
	err := hooks.ReadChat(ctx, chatID, func(tx storage.Tx) error {
		galleries, err := hooks.Galleries(ctx, tx)
		out = ownGalleryFirst(galleries, character)
		return err
	})
	return out, err
}

// recordValues arranges records under the names expressions use:
// namespace.entry and store[ext_uid].namespace.entry, where the ext_uid of a
// character may be written with its name, as "stats@Mira Vale". When two
// definitions share a short name, it means character's own, then the universe's,
// then the first in party order.
func recordValues(defs []Definition, records []Record, character string) (map[string]any, error) {
	child := func(parent map[string]any, name string) map[string]any {
		next, ok := parent[name].(map[string]any)
		if !ok {
			next = map[string]any{}
			parent[name] = next
		}
		return next
	}
	out, all := map[string]any{}, map[string]any{}
	for _, rec := range records {
		var value any
		if err := json.Unmarshal([]byte(rec.ValueJSON), &value); err != nil {
			return nil, err
		}
		child(child(all, rec.ExtUID), rec.Namespace)[rec.Entry] = value
	}
	names := map[string]any{}
	for _, def := range ownFirst(defs, character) {
		own := child(all, def.ExtUID)
		if def.owned() {
			names[def.named()] = own
		}
		if _, taken := names[def.CardUID]; !taken {
			names[def.CardUID] = own
		}
		for _, ns := range def.Namespaces {
			if _, taken := out[ns.Name]; !taken {
				out[ns.Name] = child(own, ns.Name)
			}
		}
	}
	maps.Copy(all, names) // only now: a short name may be the ext_uid of another card
	out["store"] = all
	return out, nil
}

// validateDeclaredValue applies the declared command's args_schema.
func validateDeclaredValue(defs []Definition, cmd commands.StoreCommand) error {
	if cmd.Declared == "" {
		return nil
	}
	var declared Command
	def, ok := definitionByUID(defs, cmd.ExtUID)
	if ok {
		declared, ok = def.command(cmd.Declared)
	}
	if !ok || declared.Target != cmd.Namespace {
		return apperr.NotFound("extension command not found")
	}
	value, err := library.DecodeStrictJSONValue(cmd.Value)
	if err != nil {
		return apperr.Validation("invalid extension value", library.ErrorText(err))
	}
	return validateValue(declared.args, value, "invalid extension value", "value")
}

func storeResult(verb string, rec Record) commands.Result {
	data := map[string]any{
		"ext_uid":    rec.ExtUID,
		"namespace":  rec.Namespace,
		"entry":      rec.Entry,
		"value":      json.RawMessage(rec.ValueJSON),
		"revision":   rec.Revision,
		"created_at": rec.CreatedAt,
		"updated_at": rec.UpdatedAt,
	}
	return commands.Result{
		Kind:    commands.ResultToast,
		Message: fmt.Sprintf("%s %s/%s/%s revision %d", verb, rec.ExtUID, rec.Namespace, rec.Entry, rec.Revision),
		Data:    data,
	}
}

// ExecuteStore implements commands.StoreExecutor over the chat transaction
// supplied by StoreHooks, consuming the command parsed once by the command
// registry: get reads in a chat read transaction, the others mutate in one
// write transaction after resolving active card definitions. Committed
// mutations notify the optional ChangeNotifier after WriteChat
// returns nil; get and failed operations never notify. Direct Set/Delete
// callers own their own post-commit notification, and init/clone for a new
// chat id publish nothing.
func (m *Manager) ExecuteStore(ctx context.Context, cmd commands.StoreCommand, inv commands.Invocation) (commands.Result, error) {
	chatID := strings.TrimSpace(inv.Meta.ChatID)
	if chatID == "" {
		return commands.Result{}, apperr.Validation("invalid /store command", "chat_id is required")
	}
	hooks := m.storeHooks()
	switch cmd.Action {
	case commands.StoreActionGet:
		if hooks.ReadChat == nil || hooks.Definitions == nil {
			return commands.Result{}, apperr.NotConfigured("/store requires chat read access")
		}
		var rec Record
		err := hooks.ReadChat(ctx, chatID, func(tx storage.Tx) error {
			defs, err := hooks.Definitions(ctx, tx)
			if err != nil {
				return err
			}
			if err := resolveStoreTarget(defs, inv.Meta.Character, &cmd); err != nil {
				return err
			}
			rec, err = m.Get(ctx, tx, cmd.ExtUID, cmd.Namespace, cmd.Entry)
			return err
		})
		if err != nil {
			return commands.Result{}, err
		}
		return storeResult("retrieved", rec), nil
	case commands.StoreActionSet, commands.StoreActionUpdate, commands.StoreActionAdd, commands.StoreActionDelete:
		if hooks.WriteChat == nil || hooks.Definitions == nil {
			return commands.Result{}, apperr.NotConfigured("/store requires chat write access")
		}
		var rec Record
		err := hooks.WriteChat(ctx, chatID, func(tx storage.Tx) error {
			defs, err := hooks.Definitions(ctx, tx)
			if err != nil {
				return err
			}
			if err := resolveStoreTarget(defs, inv.Meta.Character, &cmd); err != nil {
				return err
			}
			rec, err = m.writeTx(ctx, tx, inv, cmd, defs)
			return err
		})
		if err != nil {
			return commands.Result{}, err
		}
		m.notifyChange(chatID, scroll.Change{
			ChatID: chatID, Kind: scroll.ChangeExtension,
			RefID: cmd.ExtUID + "/" + cmd.Namespace + "/" + cmd.Entry,
		})
		verb := "stored"
		if cmd.Action == commands.StoreActionDelete {
			verb = "deleted"
		}
		return storeResult(verb, rec), nil
	default:
		return commands.Result{}, apperr.Validation("invalid /store command", "unknown store action")
	}
}
