package space

import (
	"context"
	"errors"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/music"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/provider"
)

// profileConnectionRef describes one profile config leaf that stores a
// provider connection id and the connection type it must reference.
type profileConnectionRef struct {
	key      string
	wantType string
}

// profileChatConnectionKey is the normal-chat capability role default key
// (new-chat preselection and cleared chat connection override inheritance).
const profileChatConnectionKey = "chat.connection_id"

// rewordConnectionKey is the model that words finished replies anew.
const rewordConnectionKey = "reword.connection_id"

// profileConnectionRefs is the single list of profile connection reference
// leaves validated on profile patch and scanned by the connection delete guard.
var profileConnectionRefs = []profileConnectionRef{
	{key: profileChatConnectionKey, wantType: "chat"},
	{key: "image.connection_id", wantType: "image"},
	{key: "image.text_connection_id", wantType: "chat"},
	{key: speechSettingConnectionID, wantType: "tts"},
	{key: music.SettingConnectionID, wantType: "music"},
	{key: "party.role.response_connection_id", wantType: "chat"},
	{key: "party.role.generation_connection_id", wantType: "chat"},
	{key: "guided.connection_id", wantType: "chat"},
	{key: "compression.llm.connection_id", wantType: "chat"},
	{key: rewordConnectionKey, wantType: "chat"},
	{key: vectorsConnectionID, wantType: "embedding"},
}

// profileConnectionID reads one trimmed non-empty string connection reference
// from profile values; absent, empty, and non-string values report false.
func profileConnectionID(values map[string]any, key string) (string, bool) {
	raw, ok := config.GetPath(values, key)
	if !ok || raw == nil {
		return "", false
	}
	value, ok := raw.(string)
	if !ok {
		return "", false
	}
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return "", false
	}
	return trimmed, true
}

// profileConnectionRefValidator validates non-empty profile connection
// references against the provider manager before a profile patch commits.
// Missing connections fail with a validation error naming the leaf key; a
// connection of the wrong type fails with the type requirement.
func profileConnectionRefValidator(providers *provider.Manager) config.Validator {
	return func(ctx context.Context, values map[string]any) error {
		if providers == nil {
			return apperr.Internal(errors.New("space: profile connection validator requires a provider manager"))
		}
		for _, ref := range profileConnectionRefs {
			id, ok := profileConnectionID(values, ref.key)
			if !ok {
				continue
			}
			conn, err := providers.GetConnection(ctx, id)
			if err != nil {
				if apperr.Is(err, apperr.CodeNotFound) {
					return apperr.Validation("invalid profile config", ref.key+": connection not found")
				}
				return err
			}
			if conn.Type != ref.wantType {
				article := "a "
				if ref.wantType == "image" {
					article = "an "
				}
				return apperr.Validation("invalid profile config", ref.key+": must reference "+article+ref.wantType+" connection")
			}
		}
		// Party text role pair is written together: response and generation
		// keys are either both set or both absent/cleared.
		_, hasResponse := profileConnectionID(values, "party.role.response_connection_id")
		_, hasGeneration := profileConnectionID(values, "party.role.generation_connection_id")
		if hasResponse != hasGeneration {
			return apperr.Validation("invalid profile config",
				"party.role.response_connection_id and party.role.generation_connection_id must be set together")
		}
		return nil
	}
}

// profileWorldTriggersValidator refuses triggers a new party chat could not
// take over, which would keep every chat from being made.
func profileWorldTriggersValidator(_ context.Context, values map[string]any) error {
	if err := party.CheckWorldTriggers(stringSlicePath(values, party.SettingChatWorldTriggers)); err != nil {
		return apperr.Validation("invalid profile config", party.SettingChatWorldTriggers+": "+err.Error())
	}
	return nil
}
