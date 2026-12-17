package party

import "testing"

func TestResolveConnectionPrecedence(t *testing.T) {
	cases := []struct {
		name string
		in   ConnectionChoice
		want string
	}{
		{
			name: "all set picks member",
			in: ConnectionChoice{
				MemberConnectionID: "member", ChatPartyConnectionID: "chat-party",
				RoleConnectionID: "role", ChatConnectionID: "chat",
			},
			want: "member",
		},
		{
			name: "member blank falls through to chat party override",
			in: ConnectionChoice{
				MemberConnectionID: "  ", ChatPartyConnectionID: " chat-party ",
				RoleConnectionID: "role", ChatConnectionID: "chat",
			},
			want: "chat-party",
		},
		{
			name: "chat party override blank falls through to role",
			in: ConnectionChoice{
				ChatPartyConnectionID: "", RoleConnectionID: " role ",
				ChatConnectionID: "chat",
			},
			want: "role",
		},
		{
			name: "role blank falls through to chat",
			in: ConnectionChoice{
				MemberConnectionID: "", ChatPartyConnectionID: " ",
				RoleConnectionID: "", ChatConnectionID: " chat ",
			},
			want: "chat",
		},
		{
			name: "all empty returns empty",
			in:   ConnectionChoice{},
			want: "",
		},
		{
			name: "whitespace only returns empty",
			in: ConnectionChoice{
				MemberConnectionID: " ", ChatPartyConnectionID: "\t",
				RoleConnectionID: "\n", ChatConnectionID: "  ",
			},
			want: "",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := ResolveConnection(tc.in); got != tc.want {
				t.Fatalf("ResolveConnection(%+v) = %q, want %q", tc.in, got, tc.want)
			}
		})
	}
}
