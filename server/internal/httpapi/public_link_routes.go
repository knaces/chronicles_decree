package httpapi

import (
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/publiclink"
	"chronicles-decree/server/internal/space"
)

// publicMediaPrefix starts every address that carries a link's secret.
const publicMediaPrefix = "/public/media/"

// PublicLinkCreateRequest is POST /public-links. OwnerID is the chat,
// character, or universe the picture belongs to.
type PublicLinkCreateRequest struct {
	Kind      string `json:"kind"`
	OwnerID   string `json:"owner_id"`
	MediaID   string `json:"media_id"`
	ExpiresAt int64  `json:"expires_at,omitempty"`
}

// PublicLinkResponse is one link without its secret. ExpiresAt 0 = no end.
type PublicLinkResponse struct {
	ID        string `json:"id"`
	Kind      string `json:"kind"`
	OwnerID   string `json:"owner_id"`
	MediaID   string `json:"media_id"`
	CreatedAt int64  `json:"created_at"`
	ExpiresAt int64  `json:"expires_at"`
}

// PublicLinkCreatedResponse carries the address, which is shown only once.
type PublicLinkCreatedResponse struct {
	Link PublicLinkResponse `json:"link"`
	Path string             `json:"path"`
}

// PublicLinksResponse is GET /public-links. Allowed is the administrator's
// switch; while it is off no link works.
type PublicLinksResponse struct {
	Allowed bool                 `json:"allowed"`
	Links   []PublicLinkResponse `json:"links"`
}

// RegisterPublicLinkRoutes registers link management and the one route that
// serves profile content without a session.
func RegisterPublicLinkRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}
	Register[NoRequest, PublicLinksResponse](reg, http.MethodGet, "/public-links",
		"List the account's live picture links", AccessSession, h.listPublicLinks)
	Register[PublicLinkCreateRequest, PublicLinkCreatedResponse](reg, http.MethodPost, "/public-links",
		"Create a link that shows one picture to anyone who has it", AccessSession, h.createPublicLink)
	Register[NoRequest, Empty](reg, http.MethodDelete, "/public-links/{id}",
		"Revoke one picture link", AccessSession, h.revokePublicLink)
	RegisterStream[NoRequest, []byte](reg, http.MethodGet, publicMediaPrefix+"{token}",
		"Show the picture of a link; every link that does not work answers the same 404", AccessPublic, h.publicMedia)
}

func (h *handlers) publicLinksAllowed(c *Call) (bool, error) {
	if h.deps.Links == nil || h.deps.Resolver == nil {
		return false, apperr.NotConfigured("httpapi: public links are not configured")
	}
	v, _, err := h.deps.Resolver.ApplicationValue(c.Context, "sharing.public_links")
	allowed, _ := v.(bool)
	return allowed, err
}

// assetVersion names the exact bytes of a gallery file: a card imported again can
// put another picture under the same name.
func assetVersion(asset media.Asset) string {
	return asset.StoragePath + "@" + strconv.FormatInt(asset.CreatedAt, 10)
}

// openLinked opens the picture a reference names. version changes whenever the
// picture behind the same id does.
func openLinked(c *Call, sp *space.Space, ref publiclink.Ref) (file *os.File, mime, version string, err error) {
	switch ref.Kind {
	case publiclink.KindChat:
		if sp.Images == nil {
			return nil, "", "", apperr.NotConfigured("httpapi: images manager is not configured")
		}
		f, img, err := sp.Images.OpenBytes(c.Context, ref.OwnerID, ref.MediaID)
		return f, img.MIME, img.StoragePath, err
	case publiclink.KindCharacter, publiclink.KindUniverse:
		if sp.Media == nil {
			return nil, "", "", apperr.NotConfigured("httpapi: media manager is not configured")
		}
		f, asset, err := sp.Media.OpenAsset(c.Context, ref.Kind, ref.OwnerID, ref.MediaID)
		return f, asset.MIME, assetVersion(asset), err
	}
	return nil, "", "", apperr.Validation("invalid kind", "kind must be chat, character, or universe")
}

// linkLives reports whether a link still names the picture it was made for.
func linkLives(c *Call, sp *space.Space, link publiclink.Link) (bool, error) {
	file, _, version, err := openLinked(c, sp, link.Ref)
	if apperr.Is(err, apperr.CodeNotFound) || apperr.Is(err, apperr.CodeConflict) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	_ = file.Close()
	return version == link.Version, nil
}

func (h *handlers) listPublicLinks(c *Call, _ NoRequest) (PublicLinksResponse, error) {
	allowed, err := h.publicLinksAllowed(c)
	if err != nil {
		return PublicLinksResponse{}, err
	}
	links, err := h.deps.Links.List(c.Context, c.Auth.Account.ID)
	if err != nil {
		return PublicLinksResponse{}, err
	}
	out := PublicLinksResponse{Allowed: allowed, Links: []PublicLinkResponse{}}
	for _, link := range links {
		alive, err := linkLives(c, c.Space, link)
		if err != nil {
			return PublicLinksResponse{}, err
		}
		if alive {
			out.Links = append(out.Links, publicLinkResponse(link))
			continue
		}
		// It already stopped working when its picture went.
		if err := h.deps.Links.Revoke(c.Context, link.AccountID, link.ID); err != nil && !apperr.Is(err, apperr.CodeNotFound) {
			return PublicLinksResponse{}, err
		}
	}
	return out, nil
}

func (h *handlers) createPublicLink(c *Call, req PublicLinkCreateRequest) (PublicLinkCreatedResponse, error) {
	allowed, err := h.publicLinksAllowed(c)
	if err != nil {
		return PublicLinkCreatedResponse{}, err
	}
	if !allowed {
		return PublicLinkCreatedResponse{}, apperr.Forbidden("public links are turned off on this server")
	}
	ref := publiclink.Ref{Kind: req.Kind, OwnerID: req.OwnerID, MediaID: req.MediaID}
	file, _, version, err := openLinked(c, c.Space, ref)
	if err != nil {
		return PublicLinkCreatedResponse{}, err
	}
	_ = file.Close()
	link, token, err := h.deps.Links.Create(c.Context, c.Auth.Account.ID, ref, version, req.ExpiresAt)
	if err != nil {
		return PublicLinkCreatedResponse{}, err
	}
	return PublicLinkCreatedResponse{Link: publicLinkResponse(link), Path: publicMediaPrefix + token}, nil
}

func (h *handlers) revokePublicLink(c *Call, _ NoRequest) (Empty, error) {
	if h.deps.Links == nil {
		return Empty{}, apperr.NotConfigured("httpapi: public links are not configured")
	}
	return Empty{}, h.deps.Links.Revoke(c.Context, c.Auth.Account.ID, c.Params["id"])
}

func (h *handlers) publicMedia(c *Call, _ NoRequest) error {
	header := c.ResponseWriter.Header()
	header.Set("Cache-Control", "no-store")
	header.Set("X-Robots-Tag", "noindex")
	allowed, err := h.publicLinksAllowed(c)
	if err != nil {
		return err
	}
	if !allowed {
		return apperr.NotFound("not found")
	}
	link, err := h.deps.Links.Find(c.Context, c.Params["token"])
	if err != nil {
		return h.linkMiss(c, err)
	}
	sp, release, err := c.srv.pinAccountSpace(c.Context, link.AccountID)
	if err != nil {
		return err
	}
	defer release()
	file, mime, version, err := openLinked(c, sp, link.Ref)
	if err != nil {
		return h.linkMiss(c, err)
	}
	defer func() { _ = file.Close() }()
	if version != link.Version {
		return h.linkMiss(c, apperr.NotFound("not found"))
	}
	info, err := file.Stat()
	if err != nil {
		return err
	}
	// Short, so a revoked link soon stops everywhere.
	header.Set("Cache-Control", "public, max-age=60")
	header.Set("Content-Type", mime)
	header.Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	c.ResponseWriter.WriteHeader(http.StatusOK)
	_, err = io.Copy(c.ResponseWriter, file)
	return err
}

// linkMiss turns every reason a link does not work into one answer and counts
// it against the address. Working links are never held back, so a few dead ones
// on a page cannot block the rest.
func (h *handlers) linkMiss(c *Call, err error) error {
	if !apperr.Is(err, apperr.CodeNotFound) && !apperr.Is(err, apperr.CodeConflict) {
		return err
	}
	if h.deps.Auth != nil {
		if err := h.deps.Auth.LinkMissed(c.Client); err != nil {
			return err
		}
	}
	return apperr.NotFound("not found")
}

func publicLinkResponse(l publiclink.Link) PublicLinkResponse {
	return PublicLinkResponse{ID: l.ID, Kind: l.Ref.Kind, OwnerID: l.Ref.OwnerID, MediaID: l.Ref.MediaID,
		CreatedAt: l.CreatedAt, ExpiresAt: l.ExpiresAt}
}

// loggedPath is the request path without a link's secret.
func loggedPath(r *http.Request) string {
	if strings.HasPrefix(r.URL.Path, publicMediaPrefix) {
		return publicMediaPrefix + "..."
	}
	return r.URL.Path
}
