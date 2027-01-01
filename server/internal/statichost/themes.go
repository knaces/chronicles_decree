package statichost

import (
	"errors"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// Theme is one installed theme folder.
type Theme struct {
	ID string
	// WrongAddress: the entry page asks for files of another address, so the
	// theme was built for a folder of another name and cannot work in this one.
	WrongAddress bool
}

// themeID is what a folder name needs to serve as an address.
var themeID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

// entryAddress finds the root-absolute addresses in an entry page.
var entryAddress = regexp.MustCompile(`\s(?:src|href)="(/[^/"][^"]*)"`)

// Themes lists the theme folders that have an entry page, by name. It reads the
// folder each time, so a copied one is there at once.
func (h *Host) Themes() ([]Theme, error) {
	entries, err := os.ReadDir(h.cfg.Root)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	out := []Theme{}
	for _, entry := range entries {
		if theme, ok := h.theme(entry.Name()); ok {
			out = append(out, theme)
		}
	}
	return out, nil
}

func (h *Host) theme(id string) (Theme, bool) {
	if !themeID.MatchString(id) {
		return Theme{}, false
	}
	page, err := os.ReadFile(filepath.Join(h.cfg.Root, id, "index.html"))
	if err != nil {
		return Theme{}, false
	}
	theme := Theme{ID: id}
	for _, match := range entryAddress.FindAllSubmatch(page, -1) {
		if strings.HasPrefix(string(match[1]), "/"+id+"/") {
			return Theme{ID: id}, true
		}
		theme.WrongAddress = true
	}
	return theme, true
}

// OutsideThemes reports whether the address is a valid one that lies in no
// theme folder.
func (h *Host) OutsideThemes(u *url.URL) bool {
	segs, ok := parseSegments(u)
	if !ok || len(segs) == 0 {
		return ok
	}
	info, err := os.Stat(filepath.Join(h.cfg.Root, segs[0]))
	return err != nil || !info.IsDir()
}
