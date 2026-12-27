package httpapi

import (
	"encoding/json"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/sharing"
)

// registerSharedWriteRoutes registers the shared drop-folder upload, delete,
// export, and import routes. The sharing manager owns path safety, the catalog owns
// the bundle formats; the handlers only apply the role rule.
func registerSharedWriteRoutes(reg *Registry, h *handlers) {
	Register[NoRequest, SharedFileResponse](reg, http.MethodPut, "/shared-files/{name}",
		"Upload a shared drop-folder file from the raw body (?root=public|profile&overwrite=)", AccessSession, h.uploadSharedFile)
	Register[Empty, Empty](reg, http.MethodDelete, "/shared-files/{name}",
		"Delete a shared drop-folder file (?root=public|profile; public needs admin)", AccessSession, h.deleteSharedFile)
	Register[SharedExportRequest, SharedFileResponse](reg, http.MethodPost, "/shared-files/export",
		"Export one entity into a shared drop folder", AccessSession, h.exportSharedFile)
	Register[Empty, BundleImportResponse](reg, http.MethodPost, "/shared-files/{name}/import",
		"Import a .json bundle or .zip archive from a shared drop folder (?root=&mode=)", AccessSession, h.importSharedFile)
}

// checkSharedOverwrite keeps one account from replacing a file every account
// reads: replacing in the public folder needs an admin. Anyone may add.
func checkSharedOverwrite(c *Call, root string, overwrite bool) error {
	if overwrite && root == sharing.RootPublic && !c.Auth.Account.IsAdmin {
		return apperr.Forbidden("replacing a public shared file requires admin")
	}
	return nil
}

func (h *handlers) uploadSharedFile(c *Call, _ NoRequest) (SharedFileResponse, error) {
	root := sharedRoot(c)
	overwrite := false
	if raw := c.Request.URL.Query().Get("overwrite"); raw != "" {
		v, err := strconv.ParseBool(raw)
		if err != nil {
			return SharedFileResponse{}, apperr.Validation("invalid overwrite flag", raw)
		}
		overwrite = v
	}
	if err := checkSharedOverwrite(c, root, overwrite); err != nil {
		return SharedFileResponse{}, err
	}
	data, err := readRawBody(c, sharing.DefaultMaxBytes)
	if err != nil {
		return SharedFileResponse{}, err
	}
	info, err := c.Space.Sharing.Write(c.Context, root, c.Params["name"], data, overwrite)
	if err != nil {
		return SharedFileResponse{}, err
	}
	return SharedFileResponse{File: info}, nil
}

func (h *handlers) deleteSharedFile(c *Call, _ Empty) (Empty, error) {
	root := sharedRoot(c)
	if root == sharing.RootPublic && !c.Auth.Account.IsAdmin {
		return Empty{}, apperr.Forbidden("deleting a public shared file requires admin")
	}
	return Empty{}, c.Space.Sharing.Delete(c.Context, root, c.Params["name"])
}

func (h *handlers) exportSharedFile(c *Call, req SharedExportRequest) (SharedFileResponse, error) {
	root := strings.TrimSpace(req.Root)
	if root == "" {
		root = sharing.RootPublic
	}
	if err := checkSharedOverwrite(c, root, req.Overwrite); err != nil {
		return SharedFileResponse{}, err
	}
	var (
		data []byte
		name string
		err  error
	)
	switch req.Format {
	case "", "json":
		var out bundle.JSONBundle
		out, name, err = c.Space.Catalog.ExportJSON(c.Context, req.Kind, req.ID)
		if err == nil {
			data, err = json.Marshal(out)
		}
	case "archive":
		data, name, err = c.Space.Catalog.ExportArchive(c.Context, req.Kind, req.ID)
	default:
		err = apperr.Validation("invalid export format", "format must be json|archive")
	}
	if err != nil {
		return SharedFileResponse{}, err
	}
	info, err := c.Space.Sharing.Write(c.Context, root, name, data, req.Overwrite)
	if err != nil {
		return SharedFileResponse{}, err
	}
	return SharedFileResponse{File: info}, nil
}

func (h *handlers) importSharedFile(c *Call, _ Empty) (BundleImportResponse, error) {
	mode, err := library.ParseMode(c.Request.URL.Query().Get("mode"))
	if err != nil {
		return BundleImportResponse{}, err
	}
	name := c.Params["name"]
	ext := strings.ToLower(filepath.Ext(name))
	if ext != ".json" && ext != bundle.ArchiveExt {
		return BundleImportResponse{}, apperr.Validation("shared file type cannot be imported", ext)
	}
	data, err := c.Space.Sharing.Read(c.Context, sharedRoot(c), name)
	if err != nil {
		return BundleImportResponse{}, err
	}
	if ext == bundle.ArchiveExt {
		res, err := c.Space.Catalog.ImportArchive(c.Context, data, mode, catalog.FileSource(name))
		if err != nil {
			return BundleImportResponse{}, err
		}
		return BundleImportResponse{Tally: res.Tally, Results: res.Results, Unresolved: res.Unresolved}, nil
	}
	in, err := bundle.DecodeFile(data)
	if err != nil {
		return BundleImportResponse{}, err
	}
	res, err := c.Space.Catalog.ImportBundle(c.Context, in, mode, catalog.FileSource(name))
	if err != nil {
		return BundleImportResponse{}, err
	}
	return BundleImportResponse{Tally: res.Tally, Results: res.Results, Unresolved: res.Unresolved}, nil
}
