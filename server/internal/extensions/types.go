// Package extensions owns card extension definitions validation, the
// chat-scoped extension_store writer (schema validation, revision CAS, caps,
// init/clone), the extension reader for scroll, and the /store command
// executor.
package extensions

import (
	"cmp"
	"encoding/json"
	"maps"
	"slices"
	"strings"
	"time"

	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/scroll"
)

// Caps are the frozen extension store limits per row, per extension, and per
// chat. All are checked inside the write transaction before SQL mutations.
type Caps struct {
	RowBytes  int // 65536
	ExtRows   int // 512
	ExtBytes  int // 1048576
	ChatRows  int // 4096
	ChatBytes int // 4194304
}

// DefaultCaps returns the extension store caps.
func DefaultCaps() Caps {
	return Caps{
		RowBytes:  65536,
		ExtRows:   512,
		ExtBytes:  1048576,
		ChatRows:  4096,
		ChatBytes: 4194304,
	}
}

// Record is one stored extension record keyed (ext_uid, namespace, entry).
type Record struct {
	ExtUID    string `json:"ext_uid"`
	Namespace string `json:"namespace"`
	Entry     string `json:"entry"`
	ValueJSON string `json:"value_json"`
	Revision  int64  `json:"revision"`
	CreatedAt int64  `json:"created_at"`
	UpdatedAt int64  `json:"updated_at"`
}

// Field is one declarative namespace field hint.
type Field struct {
	Name        string `json:"name"`
	Type        string `json:"type,omitempty"`
	Label       string `json:"label,omitempty"`
	Description string `json:"description,omitempty"`
	// Default is what "add" and "update" start from while an entry has no value.
	Default json.RawMessage `json:"default,omitempty"`
	// Min and Max keep a number within bounds: a number, or the name of the
	// field of the same entry that holds the bound.
	Min json.RawMessage `json:"min,omitempty"`
	Max json.RawMessage `json:"max,omitempty"`
}

// Namespace is one record namespace declared by a card extension definition.
type Namespace struct {
	Name        string          `json:"name"`
	Label       string          `json:"label,omitempty"`
	Description string          `json:"description,omitempty"`
	Section     string          `json:"section,omitempty"`
	Fields      []Field         `json:"fields,omitempty"`
	Schema      json.RawMessage `json:"schema,omitempty"`

	schema *schemaNode
}

// Command is one command declared by an extension definition. A command with a
// Target runs "/<name> <entry> get|set|update|add|delete ..." against that namespace, and
// ArgsSchema checks its set values on top of the namespace schema. Without a
// Target it only documents the extension.
type Command struct {
	Name        string          `json:"name"`
	Target      string          `json:"target,omitempty"`
	Description string          `json:"description,omitempty"`
	ArgsSchema  json.RawMessage `json:"args_schema,omitempty"`

	args *schemaNode
}

// PromptConfig is the extension prompt contributor configuration.
type PromptConfig struct {
	Enabled *bool `json:"enabled,omitempty"`
	Order   int   `json:"order,omitempty"`
}

// Definition is one validated card extension definition envelope.
type Definition struct {
	// ExtUID names the definition and its records in the chat; CardUID is the
	// ext_uid on the card. They differ for a character (OwnedBy).
	ExtUID      string                                `json:"ext_uid"`
	CardUID     string                                `json:"-"`
	Owner       Owner                                 `json:"-"`
	Name        string                                `json:"name,omitempty"`
	Title       string                                `json:"title,omitempty"`
	Description string                                `json:"description,omitempty"`
	Namespaces  []Namespace                           `json:"namespaces,omitempty"`
	Displays    json.RawMessage                       `json:"displays,omitempty"`
	Commands    []Command                             `json:"commands,omitempty"`
	Init        map[string]map[string]json.RawMessage `json:"init,omitempty"`
	Surfaces    promptscope.Set                       `json:"surfaces,omitempty"`
	Prompt      PromptConfig                          `json:"prompt,omitempty"`
	Enabled     bool                                  `json:"enabled"`
	Raw         json.RawMessage                       `json:"raw,omitempty"`
}

func (d Definition) namespace(name string) (*Namespace, bool) {
	for i := range d.Namespaces {
		if d.Namespaces[i].Name == name {
			return &d.Namespaces[i], true
		}
	}
	return nil, false
}

// command finds a runnable command by name.
func (d Definition) command(name string) (Command, bool) {
	for _, cmd := range d.Commands {
		if cmd.Target != "" && strings.EqualFold(cmd.Name, name) {
			return cmd, true
		}
	}
	return Command{}, false
}

func (d Definition) displayName() string {
	name := cmp.Or(d.Name, d.Title, d.CardUID, d.ExtUID)
	if d.owned() {
		return d.Owner.Name + ": " + name
	}
	return name
}

// toScrollDefinition maps one validated definition to the scroll contributor
// input: ordered namespaces, non-empty section labels, normalized surfaces,
// empty scope, prompt order priority, and resolved enabled state.
func (d Definition) toScrollDefinition() scroll.ExtensionDefinition {
	out := scroll.ExtensionDefinition{
		ExtUID:         d.ExtUID,
		Name:           d.displayName(),
		Surfaces:       append(promptscope.Set(nil), d.Surfaces...),
		Scope:          "",
		BudgetPriority: d.Prompt.Order,
		Enabled:        d.Enabled,
	}
	if len(out.Surfaces) == 0 {
		out.Surfaces = promptscope.All()
	}
	if len(d.Namespaces) > 0 {
		out.Namespaces = make([]scroll.ExtensionNamespace, 0, len(d.Namespaces))
		labels := make(map[string]string)
		for _, ns := range d.Namespaces {
			fields := make([]string, 0, len(ns.Fields))
			for _, field := range ns.Fields {
				fields = append(fields, field.Name)
			}
			out.Namespaces = append(out.Namespaces, scroll.ExtensionNamespace{
				Namespace: ns.Name,
				Label:     ns.Label,
				Fields:    fields,
			})
			if ns.Label != "" {
				labels[ns.Name] = ns.Label
			} else {
				labels[ns.Name] = ns.Name
			}
		}
		if len(labels) > 0 {
			out.SectionLabels = labels
		}
	}
	return out
}

func definitionByUID(defs []Definition, extUID string) (*Definition, bool) {
	for i := range defs {
		if defs[i].ExtUID == extUID {
			return &defs[i], true
		}
	}
	return nil, false
}

// NewManager builds an extension manager with the frozen default caps.
func NewManager(clock func() time.Time) *Manager {
	if clock == nil {
		clock = time.Now
	}
	return &Manager{clock: clock, caps: DefaultCaps(), hooks: StoreHooks{}}
}

// InitRecords is what a new chat with the definition starts with, by namespace
// and entry.
func (d Definition) InitRecords() []Record {
	out := []Record{}
	for _, namespace := range slices.Sorted(maps.Keys(d.Init)) {
		for _, entry := range slices.Sorted(maps.Keys(d.Init[namespace])) {
			out = append(out, Record{ExtUID: d.ExtUID, Namespace: namespace, Entry: entry,
				ValueJSON: string(d.Init[namespace][entry]), Revision: 1})
		}
	}
	return out
}
