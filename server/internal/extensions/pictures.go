package extensions

import (
	"encoding/json"
	"slices"
	"strings"

	"chronicles-decree/server/internal/pictures"
)

// A field of type "image" holds the tag or id of a gallery picture, and one of
// type "images" a list of them. The name is what is stored; the picture is
// looked up when it is shown.
const (
	fieldImage  = "image"
	fieldImages = "images"
)

// RecordPicture is the picture that one name in an image field stands for.
type RecordPicture struct {
	ExtUID    string `json:"ext_uid"`
	Namespace string `json:"namespace"`
	Entry     string `json:"entry"`
	Name      string `json:"name"`
	pictures.Picture
}

// imageFields names the image fields of a namespace.
func (ns *Namespace) imageFields() []string {
	var out []string
	for _, field := range ns.Fields {
		if field.Type == fieldImage || field.Type == fieldImages {
			out = append(out, field.Name)
		}
	}
	return out
}

// UsesPictures reports whether a definition needs the galleries at all.
func UsesPictures(defs []Definition) bool {
	return slices.ContainsFunc(defs, func(def Definition) bool {
		return def.usesImageFields() || strings.Contains(string(def.Displays), "img")
	})
}

func (d Definition) usesImageFields() bool {
	return slices.ContainsFunc(d.Namespaces, func(ns Namespace) bool { return len(ns.imageFields()) > 0 })
}

// Pictures finds the pictures the image fields of the records name. A name
// without a picture is left out.
func Pictures(defs []Definition, records []Record, galleries []pictures.Gallery) ([]RecordPicture, error) {
	out := []RecordPicture{}
	for _, rec := range records {
		def, ok := definitionByUID(defs, rec.ExtUID)
		if !ok {
			continue
		}
		ns, ok := def.namespace(rec.Namespace)
		if !ok {
			continue
		}
		fields := ns.imageFields()
		if len(fields) == 0 {
			continue
		}
		var value any
		if err := json.Unmarshal([]byte(rec.ValueJSON), &value); err != nil {
			return nil, err
		}
		object, _ := value.(map[string]any)
		seen := map[string]bool{}
		for _, field := range fields {
			for _, name := range pictureNames(object[field]) {
				if seen[name] {
					continue
				}
				seen[name] = true
				if picture, ok := pictures.Find(def.galleriesFor(galleries), def.pictureEntry(rec.Entry), name); ok {
					out = append(out, RecordPicture{ExtUID: rec.ExtUID, Namespace: rec.Namespace, Entry: rec.Entry, Name: name, Picture: picture})
				}
			}
		}
	}
	return out, nil
}

// pictureNames reads one name or a list of them.
func pictureNames(value any) []string {
	switch value := value.(type) {
	case string:
		if strings.TrimSpace(value) != "" {
			return []string{value}
		}
	case []any:
		var out []string
		for _, item := range value {
			out = append(out, pictureNames(item)...)
		}
		return out
	}
	return nil
}

// withoutPictures is a record as a model gets it: what a picture field names is
// for the person who looks at it. It is empty when nothing else is stored.
func withoutPictures(defs []Definition, rec Record) (string, error) {
	def, ok := definitionByUID(defs, rec.ExtUID)
	if !ok {
		return rec.ValueJSON, nil
	}
	ns, ok := def.namespace(rec.Namespace)
	if !ok || len(ns.imageFields()) == 0 {
		return rec.ValueJSON, nil
	}
	var object map[string]json.RawMessage
	if json.Unmarshal([]byte(rec.ValueJSON), &object) != nil || object == nil {
		return rec.ValueJSON, nil // not an object, so it has no fields
	}
	held := len(object)
	for _, name := range ns.imageFields() {
		delete(object, name)
	}
	if len(object) == held {
		return rec.ValueJSON, nil
	}
	if len(object) == 0 {
		return "", nil
	}
	out, err := json.Marshal(object)
	return string(out), err
}

// addPictures applies an "add" to a list of pictures: a picture is in the list
// once, without the counts and near matches that a list of things has.
func addPictures(value, change any) []any {
	list, ok := value.([]any)
	if !ok {
		list = []any{}
		if name, ok := value.(string); ok && strings.TrimSpace(name) != "" {
			list = append(list, name)
		}
	}
	for _, name := range pictureNames(change) {
		name = strings.TrimSpace(name)
		name, remove := strings.CutPrefix(name, "-")
		if !remove {
			name = strings.TrimPrefix(name, "+")
		}
		if name = strings.TrimSpace(name); name == "" {
			continue
		}
		at := slices.IndexFunc(list, func(item any) bool {
			held, ok := item.(string)
			return ok && (held == name || pictures.Tag(held) == pictures.Tag(name))
		})
		switch {
		case remove && at >= 0:
			list = slices.Delete(list, at, at+1)
		case !remove && at < 0:
			list = append(list, name)
		}
	}
	return list
}

// amendPictures handles the picture fields of an "add" and returns what is left
// of the change. Adding to a single picture replaces it.
func (ns *Namespace) amendPictures(value, change any) (any, any) {
	fields, ok := change.(map[string]any)
	if !ok || len(ns.imageFields()) == 0 {
		return value, change
	}
	object, ok := value.(map[string]any)
	if !ok {
		if value != nil {
			return value, change
		}
		object = map[string]any{}
	}
	rest := map[string]any{}
	for name, next := range fields {
		at := slices.IndexFunc(ns.Fields, func(f Field) bool { return f.Name == name })
		switch {
		case at >= 0 && ns.Fields[at].Type == fieldImages:
			object[name] = addPictures(object[name], next)
		case at >= 0 && ns.Fields[at].Type == fieldImage:
			held := addPictures(object[name], next)
			if len(held) == 0 {
				delete(object, name)
			} else {
				object[name] = held[len(held)-1]
			}
		default:
			rest[name] = next
		}
	}
	return object, rest
}
