package guided

import (
	"encoding/base64"
	"fmt"
	"strings"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/provider"
)

// File is PDF pages sent to the model as they are, for pages without text: a
// name and the bytes in base64.
type File struct {
	Name string `json:"name"`
	Data string `json:"data"`
}

// attachFiles checks the files and puts them on the last message, the one that
// holds the brief and the sources.
func (m *Manager) attachFiles(spec KindSpec, files []File, snapshot provider.ConnectionSnapshot, messages []api.Message) error {
	if len(files) == 0 {
		return nil
	}
	if !spec.Files || len(messages) == 0 {
		return apperr.Validation("invalid guided request", fmt.Sprintf("%s does not take files", spec.Kind))
	}
	if !m.opts.Providers.TakesPDF(snapshot.APIID, snapshot.Protocol, snapshot.Model, snapshot.Options) {
		return apperr.Validation("This connection's model is not known to take PDF files", "files")
	}
	last := &messages[len(messages)-1]
	for i, file := range files {
		// "%PDF" is what a PDF starts with.
		head, err := base64.StdEncoding.DecodeString(file.Data[:min(len(file.Data), 8)])
		if err != nil || !strings.HasPrefix(string(head), "%PDF") {
			return apperr.Validation("A file is not a PDF", fmt.Sprintf("files[%d].data", i))
		}
		last.Files = append(last.Files, api.File{Name: file.Name, Data: file.Data})
	}
	return nil
}
