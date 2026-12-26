package extensions

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/library"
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
	// keeps no history of a reply's writes.
	RowVersion func(ctx context.Context, tx storage.Tx, rowID string) (string, error)
}

// replyWrite runs one write and, when a reply made it, records what it replaced.
func (m *Manager) replyWrite(ctx context.Context, tx storage.Tx, inv commands.Invocation,
	cmd commands.StoreCommand, write func() (Record, error)) (Record, error) {
	rowID, version := inv.Meta.Reply.RowID, ""
	if rowID == "" {
		rowID = inv.Meta.Reply.AnchorRowID
	}
	if versionOf := m.storeHooks().RowVersion; versionOf != nil && rowID != "" &&
		inv.Meta.Context == commands.ContextGenerated {
		var err error
		if version, err = versionOf(ctx, tx, rowID); err != nil {
			return Record{}, err
		}
	}
	extUID, namespace, entry := strings.TrimSpace(cmd.ExtUID), strings.TrimSpace(cmd.Namespace), strings.TrimSpace(cmd.Entry)
	before, err := valueTx(ctx, tx, extUID, namespace, entry)
	if err != nil {
		return Record{}, err
	}
	rec, err := write()
	if err != nil || version == "" {
		return rec, err
	}
	// A write that repeats the value counts too: the reply still says it when an
	// older reply that said it is deleted.
	after, err := valueTx(ctx, tx, extUID, namespace, entry)
	if err != nil {
		return rec, err
	}
	return rec, recordChangeTx(ctx, tx, rowID, version, extUID, namespace, entry, before, after)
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

func validateStoreTarget(defs []Definition, extUID, namespace, entry string) error {
	extUID = strings.TrimSpace(extUID)
	namespace = strings.TrimSpace(namespace)
	entry = strings.TrimSpace(entry)
	if extUID == "" || namespace == "" || entry == "" {
		return apperr.Validation("invalid /store target", "ext_uid, namespace, and entry are required")
	}
	def, ok := definitionByUID(defs, extUID)
	if !ok {
		return apperr.NotFound("extension definition not found")
	}
	if _, ok := def.namespace(namespace); !ok {
		return apperr.NotFound("extension namespace not found")
	}
	return nil
}

// ResolveDeclared implements commands.StoreExecutor: it looks name up among the
// commands the chat's active card declares.
func (m *Manager) ResolveDeclared(ctx context.Context, chatID, name string) (commands.StoreBinding, bool, error) {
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
		extUID, cmd, found := declaredCommand(defs, name)
		binding, ok = commands.StoreBinding{ExtUID: extUID, Namespace: cmd.Target}, found
		return nil
	})
	return binding, ok, err
}

// StoreValues implements commands.StoreExecutor.
func (m *Manager) StoreValues(ctx context.Context, chatID string) (map[string]any, error) {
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
		out, err = recordValues(defs, records)
		return err
	})
	return out, err
}

// recordValues arranges records under the names expressions use:
// namespace.entry for the card's own and store[ext_uid].namespace.entry for
// all. When two extensions of the card share a namespace name, the first one
// owns the short form.
func recordValues(defs []Definition, records []Record) (map[string]any, error) {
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
	for _, def := range defs {
		for _, ns := range def.Namespaces {
			if _, taken := out[ns.Name]; !taken {
				out[ns.Name] = child(child(all, def.ExtUID), ns.Name)
			}
		}
	}
	out["store"] = all
	return out, nil
}

// validateDeclaredValue applies the declared command's args_schema.
func validateDeclaredValue(defs []Definition, cmd commands.StoreCommand) error {
	if cmd.Declared == "" {
		return nil
	}
	extUID, declared, ok := declaredCommand(defs, cmd.Declared)
	if !ok || extUID != cmd.ExtUID || declared.Target != cmd.Namespace {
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
// registry: get reads in a chat read transaction, set/delete mutate in one
// write transaction after resolving active card definitions. Committed
// set/delete mutations notify the optional ChangeNotifier after WriteChat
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
			if err := validateStoreTarget(defs, cmd.ExtUID, cmd.Namespace, cmd.Entry); err != nil {
				return err
			}
			rec, err = m.Get(ctx, tx, cmd.ExtUID, cmd.Namespace, cmd.Entry)
			return err
		})
		if err != nil {
			return commands.Result{}, err
		}
		return storeResult("retrieved", rec), nil
	case commands.StoreActionSet:
		if hooks.WriteChat == nil || hooks.Definitions == nil {
			return commands.Result{}, apperr.NotConfigured("/store requires chat write access")
		}
		var rec Record
		err := hooks.WriteChat(ctx, chatID, func(tx storage.Tx) error {
			defs, err := hooks.Definitions(ctx, tx)
			if err != nil {
				return err
			}
			if err := validateDeclaredValue(defs, cmd); err != nil {
				return err
			}
			rec, err = m.replyWrite(ctx, tx, inv, cmd, func() (Record, error) {
				return m.Set(ctx, tx, defs, cmd.ExtUID, cmd.Namespace, cmd.Entry, cmd.Value, cmd.ExpectedRevision)
			})
			return err
		})
		if err != nil {
			return commands.Result{}, err
		}
		m.notifyChange(chatID, scroll.Change{
			ChatID: chatID, Kind: scroll.ChangeExtension,
			RefID: cmd.ExtUID + "/" + cmd.Namespace + "/" + cmd.Entry,
		})
		return storeResult("stored", rec), nil
	case commands.StoreActionDelete:
		if hooks.WriteChat == nil || hooks.Definitions == nil {
			return commands.Result{}, apperr.NotConfigured("/store requires chat write access")
		}
		var rec Record
		err := hooks.WriteChat(ctx, chatID, func(tx storage.Tx) error {
			defs, err := hooks.Definitions(ctx, tx)
			if err != nil {
				return err
			}
			if err := validateStoreTarget(defs, cmd.ExtUID, cmd.Namespace, cmd.Entry); err != nil {
				return err
			}
			rec, err = m.replyWrite(ctx, tx, inv, cmd, func() (Record, error) {
				return m.Delete(ctx, tx, cmd.ExtUID, cmd.Namespace, cmd.Entry, cmd.ExpectedRevision)
			})
			return err
		})
		if err != nil {
			return commands.Result{}, err
		}
		m.notifyChange(chatID, scroll.Change{
			ChatID: chatID, Kind: scroll.ChangeExtension,
			RefID: cmd.ExtUID + "/" + cmd.Namespace + "/" + cmd.Entry,
		})
		return storeResult("deleted", rec), nil
	default:
		return commands.Result{}, apperr.Validation("invalid /store command", "unknown store action")
	}
}
