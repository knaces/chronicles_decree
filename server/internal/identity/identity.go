// Package identity owns entity naming: the creation-time date prefix, display
// stripping, duplicate slot allocation, version comparison, and the content
// fingerprint used to detect re-imports.
//
// Canonical name: <code>[<symbol>]_<display>
//
//	code   = base36((YY*366)+dayOfYear) in UTC, zero-padded to 3 chars
//	symbol = optional duplicate slot from [0-9@A-Z], ASCII order
//	display = the human name, never containing the prefix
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

	"chronicles-decree/server/internal/apperr"
)

const (
	codeWidth    = 3
	symbols      = "0123456789@ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	base36Digits = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
)

var prefixRe = regexp.MustCompile(`^[0-9@A-Z]{3,4}_`)

// DateCode is the 3-char base36 day code: base36((YY*366)+dayOfYear) in UTC.
func DateCode(t time.Time) string {
	u := t.UTC()
	return base36((u.Year()%100)*366+u.YearDay(), codeWidth)
}

// Prefix is DateCode without the separator (e.g. "7L7").
func Prefix(t time.Time) string { return DateCode(t) }

// Canonical joins a code and a display name. Empty code returns the display
// name unchanged.
func Canonical(code, display string) string {
	code = strings.TrimSpace(code)
	display = strings.TrimSpace(display)
	if code == "" {
		return display
	}
	return code + "_" + display
}

// EnsureCanonical canonicalizes an incoming name: an existing prefix keeps its
// code, a plain name gets the day prefix. Returns canonical and display.
func EnsureCanonical(now time.Time, name string) (canonical, display string) {
	display = strings.TrimSpace(DisplayName(name))
	if HasPrefix(name) {
		return Canonical(CodeOf(name), display), display
	}
	return Canonical(Prefix(now), display), display
}

// EnsureCanonicalOn canonicalizes an incoming name like EnsureCanonical, but a
// plain name uses the identity date code for createdDate (YYYY-MM-DD) when
// provided; an empty createdDate keeps the now prefix.
func EnsureCanonicalOn(now time.Time, name, createdDate string) (canonical, display string, err error) {
	display = strings.TrimSpace(DisplayName(name))
	if HasPrefix(name) {
		return Canonical(CodeOf(name), display), display, nil
	}
	code := Prefix(now)
	if strings.TrimSpace(createdDate) != "" {
		code, err = CodeForDate(createdDate)
		if err != nil {
			return "", "", err
		}
	}
	return Canonical(code, display), display, nil
}

// UpdateCode returns the code for an update: an explicit createdDate
// recomputes the code, otherwise the existing code stays (or now when empty).
func UpdateCode(existingName, createdDate string, now time.Time) (string, error) {
	if strings.TrimSpace(createdDate) != "" {
		return CodeForDate(createdDate)
	}
	return KeepCode(CodeOf(existingName), now), nil
}

// DateLayout is the YYYY-MM-DD UTC date form accepted as created_date.
const DateLayout = "2006-01-02"

// FormatDate renders t as a YYYY-MM-DD UTC date.
func FormatDate(t time.Time) string { return t.UTC().Format(DateLayout) }

// ParseDate parses a real YYYY-MM-DD UTC date representable by the date-code
// identity (years 2000-2099 so DateCode -> CreatedAt round-trips exactly).
func ParseDate(raw string) (time.Time, error) {
	s := strings.TrimSpace(raw)
	t, err := time.Parse(DateLayout, s)
	if err != nil || FormatDate(t) != s {
		return time.Time{}, apperr.Validation("invalid created_date", fmt.Sprintf("created_date %q must be a real YYYY-MM-DD date", raw))
	}
	if t.Year() < 2000 || t.Year() > 2099 {
		return time.Time{}, apperr.Validation("invalid created_date", fmt.Sprintf("created_date %q must be between 2000-01-01 and 2099-12-31", raw))
	}
	if decoded, ok := CreatedAt(Canonical(DateCode(t), "date")); !ok || FormatDate(decoded) != FormatDate(t) {
		return time.Time{}, apperr.Validation("invalid created_date", fmt.Sprintf("created_date %q is not representable as a date code", raw))
	}
	return t, nil
}

// CodeForDate validates a YYYY-MM-DD date and returns its identity date code.
func CodeForDate(raw string) (string, error) {
	t, err := ParseDate(raw)
	if err != nil {
		return "", err
	}
	return DateCode(t), nil
}

// CreatedDate derives the YYYY-MM-DD UTC date from a canonical name's date
// code; names without a valid code return "".
func CreatedDate(name string) string {
	t, ok := CreatedAt(name)
	if !ok {
		return ""
	}
	return FormatDate(t)
}

// KeepCode returns an existing code, else today's prefix.
func KeepCode(code string, now time.Time) string {
	if strings.TrimSpace(code) != "" {
		return code
	}
	return Prefix(now)
}

// HasPrefix reports whether name starts with a canonical prefix.
func HasPrefix(name string) bool { return prefixRe.MatchString(name) }

// PrefixOf returns the leading prefix including the separator, or "".
func PrefixOf(name string) string { return prefixRe.FindString(name) }

// CodeOf returns the leading prefix without the separator.
func CodeOf(name string) string { return strings.TrimSuffix(PrefixOf(name), "_") }

// DisplayName strips a leading prefix. Names without one are returned as-is.
func DisplayName(name string) string { return prefixRe.ReplaceAllString(name, "") }

// CreatedAt decodes the creation date from a canonical name.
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
		year--
		day = 366
	}
	if year < 0 || year > 99 || day < 1 || day > 366 {
		return time.Time{}, false
	}
	y := 2000 + year
	t := time.Date(y, time.January, 1, 0, 0, 0, 0, time.UTC).AddDate(0, 0, day-1)
	if t.Year() != y {
		return time.Time{}, false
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
// canonical prefix.
func ValidateDisplay(name string) error {
	display := strings.TrimSpace(name)
	if display == "" {
		return apperr.Validation("name is required", "name")
	}
	if prefixRe.MatchString(display) {
		return apperr.Validation(fmt.Sprintf("name %q starts with a reserved prefix code", display), "name")
	}
	return nil
}

// Allocate returns the first free canonical name for display under code: the
// plain code first, then code+symbol for every slot in ASCII order.
func Allocate(code, display string, taken func(string) bool) (string, error) {
	code = strings.TrimSpace(code)
	if code == "" {
		return "", apperr.Validation("allocation code is required", "code")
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
	return "", apperr.Conflict(fmt.Sprintf("no free name for %q under code %s", display, code), nil)
}

// CompareVersions compares dotted numeric versions; ok is false when either
// side is not a dotted numeric string.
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

// NormalizeVersion trims and validates a content version. An empty version is
// normalized to "1.0"; non-empty versions must be dotted numeric.
func NormalizeVersion(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "1.0", nil
	}
	if _, ok := parseVersion(s); !ok {
		return "", apperr.Validation("invalid version", fmt.Sprintf("version %q must be dotted numeric", s))
	}
	return s, nil
}

// Fingerprint is a stable digest of a decoded value: encode, decode into a
// generic value (normalizing map key order), re-encode, sha256.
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
// version from the same non-empty creator.
func CanUpgrade(incomingCreator, incomingVersion, existingCreator, existingVersion string) bool {
	createdBy := strings.TrimSpace(incomingCreator)
	if createdBy == "" || createdBy != strings.TrimSpace(existingCreator) {
		return false
	}
	cmp, ok := CompareVersions(incomingVersion, existingVersion)
	return ok && cmp > 0
}

// NextVersion bumps the last numeric component of a dotted version.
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
