// Budget planning: pure arithmetic for the scroll window. No storage, no
// engine state; shared by the engine, previews, and the share draft route.
package scroll

import (
	"fmt"
	"math"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/lore"
)

// Shipped defaults (mirrored from the scroll catalog; W2/W4 resolve config
// before constructing snapshots, these only fill absent/zero fields).
const (
	DefaultRampMin               = 8192
	DefaultRampMax               = 65536
	DefaultCurrentTurnPercent    = 5
	DefaultRecentRounds          = 4
	DefaultLorePercent           = 25
	DefaultLoreTransientPercent  = 40
	DefaultLoreAppendPercent     = 10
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

// replyReserveStep is the smallest automatic reply reserve and the step it
// grows in, so that ordinary differences between replies do not move the
// prompt's limit.
const replyReserveStep = 4096

// autoOutputReserve keeps about twice the chat's largest recent reply free, in
// whole steps and never over limit.
func autoOutputReserve(limit, largestReply int) int {
	steps := max(1, (2*largestReply+replyReserveStep-1)/replyReserveStep)
	return min(steps*replyReserveStep, limit)
}

// contextWindow is the chat's max_tokens when set, else the connection's
// context size.
func contextWindow(settings ChatSettings, conn ConnectionSnapshot) int {
	if settings.MaxTokens != nil {
		return *settings.MaxTokens
	}
	return conn.ContextSize
}

// ResolveMCW resolves the prompt's token limit: the context window (chat
// max_tokens when explicitly set, else connection context size) less the
// connection's output reserve, because the reply shares the window with the
// prompt. A chat limit that already leaves the reserve free inside the
// connection window is used as is. Missing/invalid values are typed errors
// naming MCW; there is no hidden fallback.
func ResolveMCW(settings ChatSettings, conn ConnectionSnapshot) (int, error) {
	window := contextWindow(settings, conn)
	if settings.MaxTokens != nil {
		if window <= 0 {
			return 0, apperr.Validation(
				fmt.Sprintf("context window (MCW) must be positive: chat max_tokens is %d", window),
				"mcw")
		}
		if window+conn.OutputReserve <= conn.ContextSize {
			return window, nil
		}
	}
	if window <= 0 {
		return 0, apperr.NotConfigured(
			fmt.Sprintf("context window (MCW) is not configured: connection context size is %d", conn.ContextSize))
	}
	return window - min(conn.OutputReserve, window/2), nil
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
	Mode               string
	Preset             string
	Compression        string
	RebuildTurns       int
	CurrentTurnTokens  int
	CurrentTurnPercent int
	RecentRounds       int
	Shares             BudgetShares
	RampMin            int
	RampMax            int
}

func resolveBudgetConfig(cfg ScrollBudgetConfig) ResolvedBudget {
	out := ResolvedBudget{
		Mode:               NormalizedBudgetMode(cfg.Mode),
		Preset:             NormalizedBudgetPreset(cfg.Preset),
		Compression:        NormalizeCompressionProfile(cfg.Compression),
		RebuildTurns:       cfg.RebuildTurns,
		CurrentTurnTokens:  0,
		CurrentTurnPercent: DefaultCurrentTurnPercent,
		RecentRounds:       DefaultRecentRounds,
		Shares:             cfg.Shares,
		RampMin:            cfg.RampMin,
		RampMax:            cfg.RampMax,
	}
	if cfg.CurrentTurnTokens != nil {
		out.CurrentTurnTokens = *cfg.CurrentTurnTokens
	}
	if cfg.CurrentTurnPercent != nil {
		out.CurrentTurnPercent = *cfg.CurrentTurnPercent
	}
	if cfg.RecentRounds != nil {
		out.RecentRounds = *cfg.RecentRounds
	}
	if out.RecentRounds < 0 {
		out.RecentRounds = 0
	}
	if out.CurrentTurnTokens < 0 {
		out.CurrentTurnTokens = 0
	}
	if out.CurrentTurnPercent < 0 {
		out.CurrentTurnPercent = 0
	}
	if out.RampMin <= 0 {
		out.RampMin = DefaultRampMin
	}
	if out.RampMax <= 0 || out.RampMax <= out.RampMin {
		out.RampMax = DefaultRampMax
	}
	return out
}

// budgetScale maps MCW onto 0..1 between the configured ramp bounds.
func budgetScale(mcw, rampMin, rampMax int) float64 {
	if mcw <= rampMin {
		return 0
	}
	if mcw >= rampMax {
		return 1
	}
	return float64(mcw-rampMin) / float64(rampMax-rampMin)
}

type resolvedShares struct {
	reserved  float64
	verbatim  float64
	compress  float64
	summaryOn bool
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

func applySimplePreset(out *resolvedShares, preset string) {
	if preset != "traditional" {
		return
	}
	out.compress = 0
	out.summaryOn = false
	out.verbatim = 1 - out.reserved
}

func resolveShares(mcw int, cfg ResolvedBudget) resolvedShares {
	s := budgetScale(mcw, cfg.RampMin, cfg.RampMax)
	out := resolvedShares{
		reserved:  0.15 + 0.05*s,
		verbatim:  0.55 - 0.10*s,
		compress:  0.20 + 0.05*s,
		summaryOn: true,
	}
	if cfg.Mode == "advanced" {
		reserved, verbatim, compression, ok := explicitShares(cfg.Shares)
		if ok {
			out.reserved = reserved
			out.verbatim = verbatim
			out.compress = compression
			out.summaryOn = true
		} else {
			applySimplePreset(&out, cfg.Preset)
			out.warnings = append(out.warnings,
				"advanced shares incomplete or over 100%; using the Simple split")
		}
	} else {
		applySimplePreset(&out, cfg.Preset)
	}
	if cfg.Compression == CompressionProfileOff {
		out.compress = 0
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
		t.Compression = 0
		t.Summary = 0
		t.Verbatim = at - t.Reserved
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
		Scale:       math.Round(budgetScale(in.MCW, cfg.RampMin, cfg.RampMax)*1000) / 1000,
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
		Shares:      req.Shares,
	})
	shares := resolveShares(req.MCW, cfg)
	report := BudgetReport{
		MCW:         req.MCW,
		Mode:        cfg.Mode,
		Preset:      cfg.Preset,
		Compression: cfg.Compression,
		Scale:       math.Round(budgetScale(req.MCW, cfg.RampMin, cfg.RampMax)*1000) / 1000,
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

// SimpleShares returns the Simple-mode AT fractions for one MCW (used by the
// connection editor prefill). Explicit Advanced shares and mode are ignored.
func SimpleShares(mcw int, cfg ScrollBudgetConfig) BudgetTargets {
	if mcw <= 0 {
		mcw = 1
	}
	simple := resolveBudgetConfig(ScrollBudgetConfig{
		Mode:        "simple",
		Preset:      cfg.Preset,
		Compression: cfg.Compression,
		RampMin:     cfg.RampMin,
		RampMax:     cfg.RampMax,
	})
	shares := resolveShares(mcw, simple)
	return roundedTargets(mcw, shares)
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
