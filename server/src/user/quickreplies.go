// Quick replies (spec §7 MISC: "Macro Quick Reply Support: Easy").
//
// User-scoped macro buttons that insert canned text into a chat.
// Kept as a stub inside the user package (not its own package) until
// it grows an engine of its own.
package user

// QuickReply is one macro quick reply. Schema TBD.
type QuickReply struct {
	ID    int64  `json:"id"`
	Label string `json:"label"`
	Text  string `json:"text"`
}
