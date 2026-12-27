// Budget planning: pure arithmetic for the scroll window. No storage, no
// engine state; shared by the engine, previews, and the share draft route.
package scroll

import (
	"fmt"
	"maps"
	"math"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/lore"
)

// Shipped defaults (mirrored from the scroll catalog; callers resolve config
// before constructing snapshots, these only fill absent/zero fields).
const (
	currentTurnPercent           = 5
	DefaultRecentRounds          = 4
	DefaultLorePercent           = 15
	DefaultLoreTransientPercent  = 40
	DefaultLoreAppendPercent     = 15
	DefaultTTLSeconds            = 86400
	DefaultDeathSeconds          = 604800
	DefaultRebuildTurnsMin       = 4
	DefaultRebuildTurnsMax       = 32
	CompressionProfileOff        = "off"
	CompressionProfileLight      = "light"
	CompressionProfileBalanced   = "balanced"
	CompressionProfileStrong     = "strong"
	CompressionProfileCustom     = "custom"
	DefaultCompressionCustomKeep = 0.65
	MinCurrentTurnBuffer         = 512
	MaxCurrentTurnBuffer         = 4000

	// The Auto split moves from its small to its large form between these
	// context sizes. They shape one formula; they are not settings.
	autoSmallContext = 8192
	autoLargeContext = 65536
)

// BudgetInput is the pure plan input.
type BudgetInput struct {
	MCW    int
	Config ScrollBudgetConfig
	Hard   BudgetHard
}

// CompressionKeep maps a compression profile to the fraction of tokens kept.
// Custom uses the optional rate when it is in (0,1]; otherwise 0.65. Legacy
// aliases are intentionally not accepted (unknown -> balanced).
func CompressionKeep(profile string, rates ...float64) float64 {
	rate := 0.0
	if len(rates) > 0 {
		rate = rates[0]
	}
	switch NormalizeCompressionProfile(profile) {
	case CompressionProfileOff:
		return 0
	case CompressionProfileLight:
		return 0.8
	case CompressionProfileStrong:
		return 0.5
	case CompressionProfileCustom:
		if rate > 0 && rate <= 1 {
			return rate
		}
		return DefaultCompressionCustomKeep
	case CompressionProfileBalanced:
		return 0.65
	default:
		return 0.65
	}
}

// NormalizeCompressionProfile resolves the compression profile name. Unknown
// or empty values fall back to balanced; legacy aliases are dropped.
func NormalizeCompressionProfile(profile string) string {
	name := strings.ToLower(strings.TrimSpace(profile))
	if IsCompressionProfile(name) {
		return name
	}
	return CompressionProfileBalanced
}

// IsCompressionProfile reports whether profile names a known compression
// profile, without falling back to balanced.
func IsCompressionProfile(profile string) bool {
	switch strings.ToLower(strings.TrimSpace(profile)) {
	case CompressionProfileOff, CompressionProfileLight, CompressionProfileBalanced,
		CompressionProfileStrong, CompressionProfileCustom:
		return true
	default:
		return false
	}
}

// NormalizedBudgetMode resolves simple|advanced (default simple).
func NormalizedBudgetMode(mode string) string {
	if strings.EqualFold(strings.TrimSpace(mode), "advanced") {
		return "advanced"
	}
	return "simple"
}

// NormalizedBudgetPreset resolves balanced|traditional (default balanced).
func NormalizedBudgetPreset(preset string) string {
	if strings.EqualFold(strings.TrimSpace(preset), "traditional") {
		return "traditional"
	}
	return "balanced"
}

// ResolveMCW resolves the prompt's token limit: the context size (the chat
// max_tokens when explicitly set, else the connection's), held under what the
// model takes. The reply has no other part in it. Missing/invalid values are
// typed errors naming MCW; there is no hidden fallback.
func ResolveMCW(settings ChatSettings, conn ConnectionSnapshot) (int, error) {
	size := conn.ContextSize
	if settings.MaxTokens != nil {
		size = *settings.MaxTokens
		if size <= 0 {
			return 0, apperr.Validation(
				fmt.Sprintf("context window (MCW) must be positive: chat max_tokens is %d", size),
				"mcw")
		}
	}
	if size <= 0 {
		return 0, apperr.NotConfigured(
			fmt.Sprintf("context window (MCW) is not configured: connection context size is %d", size))
	}
	if conn.InputLimit > 0 {
		return min(size, conn.InputLimit), nil
	}
	return size, nil
}

// ResolveLoreSettings preserves effective profile values, including explicit
// zeros (zero disables that budget side: transient soft share, append sides).
// A completely zero unconfigured fixture still resolves the shipped defaults;
// Configured lets the profile resolver preserve an explicitly all-zero block.
func ResolveLoreSettings(l LoreSettings) LoreSettings {
	if l.Configured {
		return l
	}
	if l == (LoreSettings{}) {
		return LoreSettings{
			Tokens: 0, Percent: DefaultLorePercent,
			TransientPercent: DefaultLoreTransientPercent,
			AppendTokens:     0, AppendPercent: DefaultLoreAppendPercent,
			AllowOverage: false,
		}
	}
	return l
}

// LoreBudgetFor resolves the lore ceiling for a profile lore settings block.
// Both configured sides zero means uncapped (0).
func LoreBudgetFor(mcw int, l LoreSettings) int {
	l = ResolveLoreSettings(l)
	return lore.LoreBudgetFor(mcw, l.Tokens, l.Percent)
}

// ResolvedBudget is the effective budget config after defaults.
type ResolvedBudget struct {
	Mode         string
	Preset       string
	Compression  string
	COT          bool
	RebuildTurns int
	RecentRounds int
	Shares       BudgetShares
}

// retiredBudgetKeys were settings once: thresholds beside the context size, and
// room for a message that is measured anyway.
var retiredBudgetKeys = []string{"ramp_min", "ramp_max", "current_turn_percent", "current_turn_tokens"}

// WithoutRetiredBudgetKeys is a saved budget block without the settings that no
// longer exist, so data saved with them still passes the strict decode.
func WithoutRetiredBudgetKeys(budget map[string]any) map[string]any {
	out := maps.Clone(budget)
	for _, key := range retiredBudgetKeys {
		delete(out, key)
	}
	return out
}

// InForce is the config as the prompt uses it: a Simple split has only its
// preset, so saved Advanced values wait for Advanced without any effect.
func (cfg ScrollBudgetConfig) InForce() ScrollBudgetConfig {
	if NormalizedBudgetMode(cfg.Mode) == "advanced" {
		return cfg
	}
	rounds := DefaultRecentRounds
	return ScrollBudgetConfig{
		Mode:         cfg.Mode,
		Preset:       cfg.Preset,
		Compression:  CompressionProfileBalanced,
		RecentRounds: &rounds,
	}
}

func resolveBudgetConfig(cfg ScrollBudgetConfig) ResolvedBudget {
	out := ResolvedBudget{
		Mode:         NormalizedBudgetMode(cfg.Mode),
		Preset:       NormalizedBudgetPreset(cfg.Preset),
		Compression:  NormalizeCompressionProfile(cfg.Compression),
		RebuildTurns: cfg.RebuildTurns,
		RecentRounds: DefaultRecentRounds,
		Shares:       cfg.Shares,
	}
	out.COT = out.Preset != "traditional"
	if cfg.COT != nil && out.Mode == "advanced" {
		out.COT = *cfg.COT
	}
	if cfg.RecentRounds != nil {
		out.RecentRounds = *cfg.RecentRounds
	}
	if out.RecentRounds < 0 {
		out.RecentRounds = 0
	}
	return out
}

// cotInForce reports whether a connection's prompts use COT: only then is it
// asked for.
func cotInForce(mcw int, cfg ScrollBudgetConfig) bool {
	return resolveShares(mcw, resolveBudgetConfig(cfg)).summaryOn
}

// budgetScale maps the context size onto 0..1, from the small to the large
// form of the Auto split.
func budgetScale(mcw int) float64 {
	if mcw <= autoSmallContext {
		return 0
	}
	if mcw >= autoLargeContext {
		return 1
	}
	return float64(mcw-autoSmallContext) / float64(autoLargeContext-autoSmallContext)
}

type resolvedShares struct {
	reserved  float64
	verbatim  float64
	compress  float64
	summaryOn bool // COT is asked for, kept and has room
	warnings  []string
}

// explicitShares validates Advanced explicit shares with one explicit scaling
// rule: when all three configured values are <= 1 they are fractions of AT
// (sum <= 1 required; an over-1 fraction sum is invalid, not reinterpreted as
// tiny percentages); otherwise all three are percentages of AT (0..100 with
// sum <= 100). All three shares are required; negative/NaN/Inf is invalid.
// Callers fall back to Simple with a warning on invalid input.
func explicitShares(sh BudgetShares) (reserved, verbatim, compression float64, ok bool) {
	if sh.Reserved == nil || sh.Verbatim == nil || sh.Compression == nil {
		return 0, 0, 0, false
	}
	r, v, c := *sh.Reserved, *sh.Verbatim, *sh.Compression
	if r < 0 || v < 0 || c < 0 || math.IsNaN(r) || math.IsNaN(v) || math.IsNaN(c) {
		return 0, 0, 0, false
	}
	sum := r + v + c
	if math.IsInf(sum, 0) {
		return 0, 0, 0, false
	}
	if r <= 1 && v <= 1 && c <= 1 {
		if sum > 1.0000001 {
			return 0, 0, 0, false
		}
		return r, v, c, true
	}
	if r <= 100 && v <= 100 && c <= 100 && sum <= 100.0000001 {
		return r / 100, v / 100, c / 100, true
	}
	return 0, 0, 0, false
}

// withoutCompressed gives the room of compressed turns to verbatim ones, which
// take what no other part uses.
func (s *resolvedShares) withoutCompressed() {
	s.verbatim += s.compress
	s.compress = 0
}

func applySimplePreset(out *resolvedShares, preset string) {
	if preset == "traditional" {
		out.withoutCompressed()
	}
}

func resolveShares(mcw int, cfg ResolvedBudget) resolvedShares {
	s := budgetScale(mcw)
	out := resolvedShares{
		reserved:  0.15 + 0.05*s,
		verbatim:  0.55 - 0.10*s,
		compress:  0.20 + 0.05*s,
		summaryOn: cfg.COT,
	}
	if cfg.Mode == "advanced" {
		reserved, verbatim, compression, ok := explicitShares(cfg.Shares)
		if ok {
			out.reserved = reserved
			out.verbatim = verbatim
			out.compress = compression
		} else {
			applySimplePreset(&out, cfg.Preset)
			// No shares at all is Advanced with every share left on Auto.
			if cfg.Shares != (BudgetShares{}) {
				out.warnings = append(out.warnings,
					"advanced shares incomplete or over 100%; using the Simple split")
			}
		}
	} else {
		applySimplePreset(&out, cfg.Preset)
	}
	if cfg.Compression == CompressionProfileOff {
		out.withoutCompressed()
	}
	if out.reserved < 0 {
		out.reserved = 0
	}
	if out.verbatim < 0 {
		out.verbatim = 0
	}
	if out.compress < 0 {
		out.compress = 0
	}
	if out.reserved+out.verbatim+out.compress > 1.0000001 {
		over := out.reserved + out.verbatim + out.compress - 1
		if out.compress >= over {
			out.compress -= over
		} else {
			over -= out.compress
			out.compress = 0
			if out.verbatim >= over {
				out.verbatim -= over
			} else {
				out.verbatim = 0
				out.reserved = 1
			}
		}
		out.warnings = append(out.warnings, "budget shares exceeded 100%; clamped")
	}
	// Without room no COT is ever sent, so none is asked for either.
	if out.reserved+out.verbatim+out.compress > 1-1e-6 {
		out.summaryOn = false
	}
	if !out.summaryOn {
		out.verbatim = 1 - out.reserved - out.compress
	}
	return out
}

// roundedTargets computes bucket targets. Reserved/Verbatim/Compression are
// rounded half-up; Summary is the residual. The residual can be zero when the
// explicit shares sum to 100%. If rounding pushes the buckets over AT, the
// overage is subtracted from Compression then Verbatim so targets sum to AT.
func roundedTargets(at int, sh resolvedShares) BudgetTargets {
	if at <= 0 {
		t := BudgetTargets{}
		return t
	}
	t := BudgetTargets{
		Reserved:    int(math.Round(sh.reserved * float64(at))),
		Verbatim:    int(math.Round(sh.verbatim * float64(at))),
		Compression: int(math.Round(sh.compress * float64(at))),
	}
	if sh.summaryOn {
		t.Summary = at - t.Reserved - t.Verbatim - t.Compression
		if t.Summary < 0 {
			over := -t.Summary
			t.Summary = 0
			if t.Compression >= over {
				t.Compression -= over
			} else {
				over -= t.Compression
				t.Compression = 0
				if t.Verbatim >= over {
					t.Verbatim -= over
				} else {
					t.Verbatim = 0
					t.Reserved = at
				}
			}
		}
	} else {
		t.Summary = 0
		t.Verbatim = at - t.Reserved - t.Compression
		if t.Verbatim < 0 {
			t.Verbatim = 0
			t.Reserved = at
		}
	}
	if sum := t.Reserved + t.Verbatim + t.Compression + t.Summary; sum != at {
		if sh.summaryOn {
			t.Summary += at - sum
			if t.Summary < 0 {
				t.Summary = 0
			}
		} else {
			t.Verbatim += at - sum
			if t.Verbatim < 0 {
				t.Verbatim = 0
			}
		}
	}
	return t
}

// PlanBudget computes the token budget targets from MCW and scroll config. It
// returns a typed validation error when the protected minimum (instructions +
// current turn) does not fit or MCW is not positive.
func PlanBudget(in BudgetInput) (BudgetReport, error) {
	if in.MCW <= 0 {
		return BudgetReport{}, apperr.Validation(
			fmt.Sprintf("context window (MCW) must be positive: got %d", in.MCW), "mcw")
	}
	cfg := resolveBudgetConfig(in.Config)
	shares := resolveShares(in.MCW, cfg)
	hard := in.Hard
	hardSum := hard.Instructions + hard.CurrentTurn + hard.RecentRounds + hard.Lore
	at := in.MCW - hardSum
	if at < 0 {
		at = 0
	}
	report := BudgetReport{
		MCW:         in.MCW,
		Mode:        cfg.Mode,
		Preset:      cfg.Preset,
		Compression: cfg.Compression,
		Scale:       math.Round(budgetScale(in.MCW)*1000) / 1000,
		Hard:        hard,
		Available:   at,
		AT:          at,
		SummaryOn:   shares.summaryOn,
		Warnings:    append([]string(nil), shares.warnings...),
	}
	report.Targets = roundedTargets(at, shares)

	if hard.Instructions+hard.CurrentTurn > in.MCW {
		// Same message builder as the engine's hard-minimum failure so
		// previews and live pulls name the same overrunning components.
		report.HardError = hardMinimumErrorMessage(
			in.MCW, hard.Instructions, hard.CurrentTurn, hard.Lore, hard.RecentRounds, cfg.RecentRounds)
		report.Warnings = nil
		return report, apperr.Validation(report.HardError, "mcw")
	}
	if hardSum > in.MCW {
		report.Warnings = append(report.Warnings, fmt.Sprintf(
			"hard requirements use %d of %d tokens; history has no room and every turn will rebuild", hardSum, in.MCW))
	}
	return report, nil
}

// DraftShares computes the stateless share draft over AT=MCW.
func DraftShares(req ShareDraftRequest) (ShareDraftResponse, error) {
	if req.MCW <= 0 {
		return ShareDraftResponse{}, apperr.Validation(
			fmt.Sprintf("context window (MCW) must be positive: got %d", req.MCW), "mcw")
	}
	cfg := resolveBudgetConfig(ScrollBudgetConfig{
		Mode:        req.Mode,
		Preset:      req.Preset,
		Compression: req.CompressionProfile,
		COT:         req.COT,
		Shares:      req.Shares,
	})
	shares := resolveShares(req.MCW, cfg)
	report := BudgetReport{
		MCW:         req.MCW,
		Mode:        cfg.Mode,
		Preset:      cfg.Preset,
		Compression: cfg.Compression,
		Scale:       math.Round(budgetScale(req.MCW)*1000) / 1000,
		Available:   req.MCW,
		AT:          req.MCW,
		SummaryOn:   shares.summaryOn,
		Warnings:    append([]string(nil), shares.warnings...),
	}
	report.Targets = roundedTargets(req.MCW, shares)
	return ShareDraftResponse{
		MCW:      req.MCW,
		Mode:     cfg.Mode,
		Preset:   cfg.Preset,
		Targets:  report.Targets,
		Warnings: report.Warnings,
	}, nil
}

// AutoRebuildTurns is the plan's default cadence.
func AutoRebuildTurns(mcw int) int {
	if mcw < 0 {
		mcw = 0
	}
	rb := (mcw + 2000) / 4000
	if rb < DefaultRebuildTurnsMin {
		return DefaultRebuildTurnsMin
	}
	if rb > DefaultRebuildTurnsMax {
		return DefaultRebuildTurnsMax
	}
	return rb
}

// ResolveRebuildTurns resolves RBT: chat setting (explicit 0 = auto) ->
// connection scroll budget -> AutoRebuildTurns(MCW).
func ResolveRebuildTurns(settings ChatSettings, cfg ScrollBudgetConfig, mcw int) int {
	if settings.RebuildTurns != nil {
		if *settings.RebuildTurns > 0 {
			return *settings.RebuildTurns
		}
		return AutoRebuildTurns(mcw)
	}
	resolved := resolveBudgetConfig(cfg)
	if resolved.RebuildTurns > 0 {
		return resolved.RebuildTurns
	}
	return AutoRebuildTurns(mcw)
}
