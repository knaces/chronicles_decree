// Package compress owns the chat compression lease protocol, the
// compare-and-swap writer for non-empty compressed_text, lease revocation, and
// the scan selection policy. The chat row owner owns chat_row rows and clears
// compressed columns while revoking leases in the same row-edit/delete/
// selection transaction; compress is the sole writer of non-empty compressed
// text (lease + CAS). Scroll only reads compression columns; compressor runs the worker
// through the chat manager's session-held wrappers (ScanCompressed,
// ClearCompressed) rather than raw storage handles.
package compress

import "chronicles-decree/server/internal/scroll"

// Compression profile names. Off is the master disable; custom uses a
// caller-supplied keep rate. The vocabulary and rate mapping are owned by
// scroll (budget/policy) so compression systems share one definition.
const (
	ProfileOff      = scroll.CompressionProfileOff
	ProfileLight    = scroll.CompressionProfileLight
	ProfileBalanced = scroll.CompressionProfileBalanced
	ProfileStrong   = scroll.CompressionProfileStrong
	ProfileCustom   = scroll.CompressionProfileCustom
)

// NormalizeProfile trims and lowercases a profile name. Known names pass
// through; empty or unknown values resolve to balanced. Legacy aliases
// (high/middle/low) are intentionally not accepted.
func NormalizeProfile(profile string) string {
	return scroll.NormalizeCompressionProfile(profile)
}

// RateFor maps a profile to the fraction of tokens kept. Off reports 0;
// custom uses customRate when it is in (0, 1]; unknown/empty profiles use the
// balanced rate 0.65.
func RateFor(profile string, customRate float64) float64 {
	return scroll.CompressionKeep(profile, customRate)
}
