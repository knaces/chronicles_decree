package party

import "strings"

// ConnectionChoice carries candidate connection ids for one party/universe
// call in precedence order. The caller selects ChatPartyConnectionID from the chat
// party response/generation override setting and RoleConnectionID from the
// party/group role connection according to the call kind; member connection and
// response/generation overrides resolve into MemberConnectionID.
type ConnectionChoice struct {
	MemberConnectionID    string
	ChatPartyConnectionID string
	RoleConnectionID      string
	ChatConnectionID      string
}

// ResolveConnection returns the first trimmed non-empty connection id in
// frozen precedence order: member connection (member connection_id or member
// overrides) -> chat party-response/generation override -> party/group role
// connection -> chat connection. Empty strings or whitespace fall through.
func ResolveConnection(c ConnectionChoice) string {
	for _, raw := range []string{
		c.MemberConnectionID,
		c.ChatPartyConnectionID,
		c.RoleConnectionID,
		c.ChatConnectionID,
	} {
		if v := strings.TrimSpace(raw); v != "" {
			return v
		}
	}
	return ""
}
