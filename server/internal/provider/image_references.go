package provider

import (
	"context"
	"regexp"
	"strings"
	"time"

	"chronicles-decree/server/internal/api"
)

// sentPicture is a picture inside a request body, which the call record leaves
// out.
var sentPicture = regexp.MustCompile(`(;base64,)[A-Za-z0-9+/=]+`)

// referenceListRetry is how long a model the image list does not know is left
// alone before the list is asked again.
const referenceListRetry = time.Hour

// ReferenceLimit is how many avatars a picture of this connection may take
// along: 0 while the user has not switched it on, or when the model or the
// protocol takes none. The provider's own list goes first.
func (m *Manager) ReferenceLimit(ctx context.Context, connectionID string) (int, error) {
	conn, err := m.GetConnection(ctx, connectionID)
	if err != nil || conn.Type != "image" {
		return 0, err
	}
	opts, err := imageOptionsForConnection(conn)
	if err != nil || opts.SendAvatars == nil || !*opts.SendAvatars {
		return 0, err
	}
	apiRow, err := m.GetAPI(ctx, conn.APIID)
	if err != nil {
		return 0, err
	}
	protocol, err := m.protocolFor(apiRow)
	if err != nil {
		return 0, err
	}
	takes, ok := protocol.(api.ReferenceProtocol)
	if !ok {
		return 0, nil
	}
	if apiRow.Protocol == api.ProtocolComfyUI && len(opts.Workflow) > 0 {
		return api.WorkflowReferences(opts.Workflow), nil
	}
	if m.models == nil {
		return takes.MaxReferences(), nil
	}
	listed := m.models.Listed(conn.APIID, conn.Model).References
	if listed == nil && m.askImageList(conn.APIID, conn.Model, apiRow.Protocol) {
		listCtx, cancel := context.WithTimeout(ctx, testPatience)
		defer cancel()
		// A list that cannot be read leaves the protocol's own figure.
		if _, err := m.ListAPIModels(listCtx, conn.APIID, "image"); err == nil {
			listed = m.models.Listed(conn.APIID, conn.Model).References
		}
	}
	if listed != nil {
		return *listed, nil
	}
	return takes.MaxReferences(), nil
}

// askImageList says whether to read the image list of a service that states it for a model nothing
// is known about, once per referenceListRetry.
func (m *Manager) askImageList(apiID, model, protocol string) bool {
	switch protocol {
	case api.ProtocolOpenRouter, api.ProtocolNanoGPT, api.ProtocolSwarmUI, api.ProtocolComfyUI:
	default:
		return false
	}
	key := apiID + "\x00" + strings.TrimSpace(model)
	now := m.clock()
	if last, ok := m.imageListAsked.Load(key); ok && now.Sub(last.(time.Time)) < referenceListRetry {
		return false
	}
	m.imageListAsked.Store(key, now)
	return true
}
