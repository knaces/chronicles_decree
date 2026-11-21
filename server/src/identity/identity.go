// Package identity owns entity naming: the creation-time date prefix,
// display stripping, duplicate allocation, version comparison, and the
// content fingerprint used to detect re-imports.
//
// Canonical name: <code>[<symbol>]_<display>
//
//	code   = base36((YY*366)+dayOfYear) in UTC, zero-padded to 3 chars
//	symbol = optional duplicate slot from [0-9@A-Z], ASCII order
//	display = the human name, never containing the prefix
//
// The prefix is part of the canonical name so uniqueness, folder names,
// references, and exports keep working unchanged; UI and prompts render
// DisplayName.
package identity

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"chronicles-decree/server/src/apperr"
)

const (
	// codeWidth is the fixed width of the date code (zero-padded so the
	// scheme survives the year-2100 two-digit rollover).
	codeWidth = 3
	// symbols is the duplicate-slot alphabet in ASCII order: digits, then
	// '@', then uppercase letters.
	symbols = "0123456789@ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	// base36Digits is the date-code alphabet.
	base36Digits = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
)

// prefixRe matches a canonical name's leading prefix. The '@' slot is
// accepted anywhere so a hand-created prefix still strips.
var prefixRe = regexp.MustCompile(`^[0-9@A-Z]{3,4}_`)

// DateCode is the 3-char base36 day code: base36((YY*366)+dayOfYear) in
// UTC. One code per calendar day; the two-digit year cycles every 100 years
// by design (codes are not century-unique).
func DateCode(t time.Time) string {
	u := t.UTC()
	return base36((u.Year()%100)*366+u.YearDay(), codeWidth)
}

// Prefix is DateCode without the separator (e.g. "7L7").
func Prefix(t time.Time) string { return DateCode(t) }

// Canonical joins a code and a display name. Empty code returns the
// display name unchanged.
func Canonical(code, display string) string {
	code = strings.TrimSpace(code)
	display = strings.TrimSpace(display)
	if code == "" {
		return display
	}
	return code + "_" + display
}

// EnsureCanonical canonicalizes an incoming name: an existing prefix keeps
// its code, a plain name gets the day prefix. It returns the canonical name
// and the stripped display (validate the display before storing it).
func EnsureCanonical(now time.Time, name string) (canonical, display string) {
	display = strings.TrimSpace(DisplayName(name))
	if HasPrefix(name) {
		return Canonical(CodeOf(name), display), display
	}
	return Canonical(Prefix(now), display), display
}

// KeepCode returns an existing code, else today's prefix. Edits, imports,
// and renames keep the creation code of the entity they derive from.
func KeepCode(code string, now time.Time) string {
	if strings.TrimSpace(code) != "" {
		return code
	}
	return Prefix(now)
}

// HasPrefix reports whether name starts with a canonical prefix.
func HasPrefix(name string) bool { return prefixRe.MatchString(name) }

// PrefixOf returns the leading prefix including the separator ("7L7_"),
// or "" for a legacy/plain name.
func PrefixOf(name string) string { return prefixRe.FindString(name) }

// CodeOf returns the leading prefix without the separator ("7L7").
func CodeOf(name string) string { return strings.TrimSuffix(PrefixOf(name), "_") }

// DisplayName strips a leading prefix. Names without one are returned
// unchanged (the loader tolerates hand-created entities).
func DisplayName(name string) string { return prefixRe.ReplaceAllString(name, "") }

// CreatedAt decodes the creation date from a canonical name. The three-char
// date code is base36((YY*366)+dayOfYear); the optional duplicate slot is
// ignored. A plain/legacy name has no date and returns ok=false.
//
// The code cycles every 100 years by design, so the result assumes the
// 2000+YY century for display; it is not a unique timestamp.
func CreatedAt(name string) (time.Time, bool) {
	code := CodeOf(name)
	if len(code) < codeWidth {
		return time.Time{}, false
	}
	value, ok := parseBase36(code[:codeWidth])
	if !ok || value <= 0 {
		return time.Time{}, false
	}
	year := value / 366
	day := value % 366
	if day == 0 {
		// Day 366 of a leap year encodes as the next year's day 0.
		year--
		day = 366
	}
	if year < 0 || year > 99 || day < 1 || day > 366 {
		return time.Time{}, false
	}
	y := 2000 + year
	t := time.Date(y, time.January, 1, 0, 0, 0, 0, time.UTC).AddDate(0, 0, day-1)
	if t.Year() != y {
		return time.Time{}, false // day 366 in a non-leap year
	}
	return t, true
}

func parseBase36(s string) (int, bool) {
	value := 0
	for _, r := range s {
		index := strings.IndexRune(base36Digits, r)
		if index < 0 {
			return 0, false
		}
		value = value*36 + index
	}
	return value, true
}

// ValidateDisplay rejects empty names and names that already look like a
// canonical prefix. Prefix-like display names would make stripping
// ambiguous.
func ValidateDisplay(name string) error {
	display := strings.TrimSpace(name)
	if display == "" {
		return fmt.Errorf("%w: name is required", apperr.ErrValidation)
	}
	if prefixRe.MatchString(display) {
		return fmt.Errorf("%w: name %q starts with a reserved prefix code", apperr.ErrValidation, display)
	}
	return nil
}

// Allocate returns the first free canonical name for display under code:
// the plain code first, then code+symbol for every slot in ASCII order.
// Exhaustion wraps apperr.ErrConflict.
func Allocate(code, display string, taken func(string) bool) (string, error) {
	code = strings.TrimSpace(code)
	if code == "" {
		return "", fmt.Errorf("%w: allocation code is required", apperr.ErrValidation)
	}
	display = strings.TrimSpace(display)
	if taken == nil {
		return Canonical(code, display), nil
	}
	if candidate := Canonical(code, display); !taken(candidate) {
		return candidate, nil
	}
	for _, sym := range symbols {
		candidate := Canonical(code+string(sym), display)
		if !taken(candidate) {
			return candidate, nil
		}
	}
	return "", fmt.Errorf("%w: no free name for %q under code %s",
		apperr.ErrConflict, display, code)
}

// CompareVersions compares dotted numeric versions ("1.2.10" > "1.2.9").
// ok is false when either side is not a dotted numeric string; callers
// must not auto-upgrade on an unknown comparison.
func CompareVersions(a, b string) (cmp int, ok bool) {
	as, ok := parseVersion(a)
	if !ok {
		return 0, false
	}
	bs, ok := parseVersion(b)
	if !ok {
		return 0, false
	}
	n := len(as)
	if len(bs) > n {
		n = len(bs)
	}
	for i := 0; i < n; i++ {
		var x, y int
		if i < len(as) {
			x = as[i]
		}
		if i < len(bs) {
			y = bs[i]
		}
		switch {
		case x < y:
			return -1, true
		case x > y:
			return 1, true
		}
	}
	return 0, true
}

func parseVersion(raw string) ([]int, bool) {
	s := strings.TrimSpace(raw)
	s = strings.TrimPrefix(strings.TrimPrefix(s, "v"), "V")
	if s == "" {
		return nil, false
	}
	parts := strings.Split(s, ".")
	out := make([]int, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part == "" {
			return nil, false
		}
		n, err := strconv.Atoi(part)
		if err != nil || n < 0 {
			return nil, false
		}
		out = append(out, n)
	}
	return out, true
}

// Fingerprint is a stable digest of a decoded value: encode, decode into
// a generic value (normalizing map key order), re-encode, sha256. It is
// the re-import check: identical content must not create a copy.
func Fingerprint(v any) (string, error) {
	raw, err := json.Marshal(v)
	if err != nil {
		return "", fmt.Errorf("identity: encode fingerprint: %w", err)
	}
	var generic any
	if err := json.Unmarshal(raw, &generic); err != nil {
		return "", fmt.Errorf("identity: normalize fingerprint: %w", err)
	}
	canonical, err := json.Marshal(generic)
	if err != nil {
		return "", fmt.Errorf("identity: canonical fingerprint: %w", err)
	}
	sum := sha256.Sum256(canonical)
	return hex.EncodeToString(sum[:]), nil
}

// Same reports whether two values have the same fingerprint.
func Same(a, b any) (bool, error) {
	af, err := Fingerprint(a)
	if err != nil {
		return false, err
	}
	bf, err := Fingerprint(b)
	if err != nil {
		return false, err
	}
	return af == bf, nil
}

// CanUpgrade reports whether an incoming shared item is a strictly newer
// version from the same creator. Unknown or unparsable versions never
// auto-upgrade (the safe default for third-party re-imports).
func CanUpgrade(incomingCreator, incomingVersion, existingCreator, existingVersion string) bool {
	createdBy := strings.TrimSpace(incomingCreator)
	if createdBy == "" || createdBy != strings.TrimSpace(existingCreator) {
		return false
	}
	cmp, ok := CompareVersions(incomingVersion, existingVersion)
	return ok && cmp > 0
}

// NextVersion bumps the last numeric component of a dotted version
// ("1.2" -> "1.3", "1.2.0" -> "1.2.1", "v2" -> "v3"). Free-form versions
// are returned unchanged with ok=false: the app never invents a revision
// for a label it cannot compare.
func NextVersion(version string) (string, bool) {
	raw := strings.TrimSpace(version)
	parts, ok := parseVersion(raw)
	if !ok || len(parts) == 0 {
		return version, false
	}
	parts[len(parts)-1]++
	text := make([]string, len(parts))
	for i, n := range parts {
		text[i] = strconv.Itoa(n)
	}
	next := strings.Join(text, ".")
	if raw != "" && (raw[0] == 'v' || raw[0] == 'V') {
		next = raw[:1] + next
	}
	return next, true
}

func base36(v, width int) string {
	if v <= 0 {
		return strings.Repeat("0", width)
	}
	var buf [16]byte
	i := len(buf)
	for v > 0 {
		i--
		buf[i] = base36Digits[v%36]
		v /= 36
	}
	s := string(buf[i:])
	for len(s) < width {
		s = "0" + s
	}
	return s
}

// ErrConflict reports an exhausted duplicate set.
var ErrConflict = apperr.ErrConflict
