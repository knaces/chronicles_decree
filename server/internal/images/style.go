package images

import (
	"strings"

	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/provider"
)

// builtInImageStyle is the lowest style bias layer. It is empty (no built-in
// bias); explicit non-empty layers override it in fixed order.
const builtInImageStyle = ""

// resolveImageStyle applies style bias layers from lowest to highest
// precedence: built-in -> profile image style -> active scenario image_style
// -> target connection style -> chat override. Empty layers inherit the prior
// value; an all-empty chain resolves to empty.
func resolveImageStyle(builtIn string, layers ...string) string {
	style := strings.TrimSpace(builtIn)
	for _, layer := range layers {
		if trimmed := strings.TrimSpace(layer); trimmed != "" {
			style = trimmed
		}
	}
	return style
}

func resolveLayeredImageStyle(profile, scenario, connection, chatOverride string) string {
	return resolveImageStyle(builtInImageStyle, profile, scenario, connection, chatOverride)
}

// connectionImageStyle reads the target connection's stored image options
// style layer from a resolved provider connection snapshot.
func connectionImageStyle(snap provider.ConnectionSnapshot) string {
	if len(snap.Options) == 0 {
		return ""
	}
	raw, ok := snap.Options["style"]
	if !ok || raw == nil {
		return ""
	}
	s, _ := raw.(string)
	return strings.TrimSpace(s)
}

// snapshotPayloadMap converts the admission snapshot into the plain payload
// map stored on the action payload.
func snapshotPayloadMap(s generation.ImageAdmissionSnapshot) map[string]any {
	out := map[string]any{
		"connection_id": s.ConnectionID,
		"max_tokens":    s.MaxTokens,
		"max_turns":     s.MaxTurns,
		"width":         s.Width,
		"height":        s.Height,
		"steps":         s.Steps,
		"cfg":           s.Cfg,
	}
	if strings.TrimSpace(s.Style) != "" {
		out["style"] = s.Style
	}
	if strings.TrimSpace(s.TextgenConnectionID) != "" {
		out["textgen_connection_id"] = s.TextgenConnectionID
	}
	if s.PromptPre != "" {
		out["prompt_pre"] = s.PromptPre
	}
	if s.PromptPost != "" {
		out["prompt_post"] = s.PromptPost
	}
	if s.Focus != "" {
		out["focus"] = s.Focus
	}
	return out
}

func clonePayloadMap(in map[string]any) map[string]any {
	out := make(map[string]any, len(in)+1)
	for k, v := range in {
		out[k] = v
	}
	return out
}
