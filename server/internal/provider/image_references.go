package provider

import (
	"context"
	"regexp"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/modelinfo"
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
	listed := m.listedImage(ctx, conn, apiRow.Protocol, func(l modelinfo.Listed) bool { return l.References != nil })
	if listed.References != nil {
		return *listed.References, nil
	}
	return takes.MaxReferences(), nil
}

// listedImage is what the provider's image list said about the connection's
// model. The list is read again when it does not have what known looks for, and
// whoever asks meanwhile waits for the same reading. One that cannot be read
// leaves things as they are.
func (m *Manager) listedImage(ctx context.Context, conn Connection, protocol string, known func(modelinfo.Listed) bool) modelinfo.Listed {
	if m.models == nil {
		return modelinfo.Listed{}
	}
	if listed := m.models.Listed(conn.APIID, conn.Model); known(listed) {
		return listed
	}
	switch protocol {
	case api.ProtocolOpenRouter, api.ProtocolNanoGPT, api.ProtocolSwarmUI, api.ProtocolComfyUI:
	default:
		return m.models.Listed(conn.APIID, conn.Model)
	}
	kept, _ := m.imageLists.LoadOrStore(conn.APIID+"\x00"+strings.TrimSpace(conn.Model), &imageListReading{})
	reading := kept.(*imageListReading)
	reading.Lock()
	defer reading.Unlock()
	if now := m.clock(); now.Sub(reading.asked) >= referenceListRetry {
		reading.asked = now
		// The dialog that asked may close while a picture waits for the answer.
		listCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), testPatience)
		defer cancel()
		_, _ = m.ListAPIModels(listCtx, conn.APIID, "image")
	}
	return m.models.Listed(conn.APIID, conn.Model)
}

// imageListReading is when the image list was last read for a model, locked
// while it is being read.
type imageListReading struct {
	sync.Mutex
	asked time.Time
}
