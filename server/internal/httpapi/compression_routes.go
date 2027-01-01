package httpapi

import (
	"errors"
	"net/http"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/space"
)

// RegisterCompressionRoutes registers the browser compression claim/write/
// release routes. All three are session routes pinned to the caller's space.
// Claims return enabled=false when browser is not the first enabled profile
// engine; writes and releases reuse the chat manager CAS/lease wrappers.
func RegisterCompressionRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	Register[CompressionClaimRequest, space.CompressionClaimResult](reg, http.MethodPost, "/compression/claim",
		"Lease eligible compression candidates to one browser session", AccessSession, h.compressionClaim)
	Register[CompressionPreviewRequest, CompressionPreviewResponse](reg, http.MethodPost, "/compression/preview",
		"Compress a text for review without storing it", AccessSession, h.compressionPreview)
	Register[CompressionWriteRequest, CompressionWriteResponse](reg, http.MethodPost, "/compression/write",
		"Write compressed text for a leased turn through the CAS path", AccessSession, h.compressionWrite)
	Register[Empty, CompressionAgainResponse](reg, http.MethodPost, "/compression/again",
		"Write the compressed texts that coming prompts can use again under the current settings", AccessSession,
		func(c *Call, _ Empty) (CompressionAgainResponse, error) {
			turns, err := c.Space.CompressAgain(c.Context)
			return CompressionAgainResponse{Turns: turns}, err
		})
	Register[CompressionReleaseRequest, CompressionReleaseResponse](reg, http.MethodPost, "/compression/release",
		"Release a compression lease", AccessSession, h.compressionRelease)
}

func (h *handlers) compressionClaim(c *Call, req CompressionClaimRequest) (space.CompressionClaimResult, error) {
	sessionID, err := validateCompressionClaim(req)
	if err != nil {
		return space.CompressionClaimResult{Claims: []space.CompressionClaim{}}, err
	}
	if c.Space == nil {
		return space.CompressionClaimResult{Claims: []space.CompressionClaim{}}, apperr.Internal(errors.New("httpapi: space is not available"))
	}
	return c.Space.ClaimCompression(c.Context, sessionID)
}

// maxPreviewBytes bounds one text sent for manual compression.
const maxPreviewBytes = 256 << 10

func (h *handlers) compressionPreview(c *Call, req CompressionPreviewRequest) (CompressionPreviewResponse, error) {
	if strings.TrimSpace(req.Text) == "" || len(req.Text) > maxPreviewBytes {
		return CompressionPreviewResponse{}, apperr.Validation("invalid text", "text is required and at most 256 KiB")
	}
	if c.Space == nil {
		return CompressionPreviewResponse{}, apperr.Internal(errors.New("httpapi: space is not available"))
	}
	out, err := c.Space.PreviewCompression(c.Context, req.Text)
	if err != nil {
		return CompressionPreviewResponse{}, err
	}
	return CompressionPreviewResponse{Text: out.Text, Model: out.Model}, nil
}

func (h *handlers) compressionWrite(c *Call, req CompressionWriteRequest) (CompressionWriteResponse, error) {
	chatID, turnID, err := validateCompressionWrite(req)
	if err != nil {
		return CompressionWriteResponse{}, err
	}
	if c.Space == nil {
		return CompressionWriteResponse{}, apperr.Internal(errors.New("httpapi: space is not available"))
	}
	if c.Space.Chat == nil {
		return CompressionWriteResponse{}, apperr.Internal(errors.New("httpapi: chat manager is not configured"))
	}
	written, err := c.Space.Chat.WriteCompressed(c.Context, chatID, turnID, req.Source, req.Text, req.LeaseToken, req.Model)
	if err != nil {
		return CompressionWriteResponse{}, err
	}
	return CompressionWriteResponse{Written: written}, nil
}

func (h *handlers) compressionRelease(c *Call, req CompressionReleaseRequest) (CompressionReleaseResponse, error) {
	chatID, turnID, err := validateCompressionRelease(req)
	if err != nil {
		return CompressionReleaseResponse{}, err
	}
	if c.Space == nil {
		return CompressionReleaseResponse{}, apperr.Internal(errors.New("httpapi: space is not available"))
	}
	if c.Space.Chat == nil {
		return CompressionReleaseResponse{}, apperr.Internal(errors.New("httpapi: chat manager is not configured"))
	}
	if err := c.Space.Chat.ReleaseCompressionLease(c.Context, chatID, turnID, req.LeaseToken); err != nil {
		return CompressionReleaseResponse{}, err
	}
	return CompressionReleaseResponse{}, nil
}

func validateCompressionClaim(req CompressionClaimRequest) (string, error) {
	sessionID := strings.TrimSpace(req.SessionID)
	if sessionID == "" {
		return "", apperr.Validation("invalid compression session", "session_id is required")
	}
	if len(sessionID) > space.CompressionSessionIDMaxBytes {
		return "", apperr.Validation("invalid compression session", "session_id is too long")
	}
	return sessionID, nil
}

func validateCompressionWrite(req CompressionWriteRequest) (string, string, error) {
	chatID := strings.TrimSpace(req.ChatID)
	if chatID == "" {
		return "", "", apperr.Validation("invalid chat id", "chat_id is required")
	}
	turnID := strings.TrimSpace(req.TurnID)
	if turnID == "" {
		return "", "", apperr.Validation("invalid turn id", "turn_id is required")
	}
	if req.Source == "" {
		return "", "", apperr.Validation("invalid source text", "source is required")
	}
	if strings.TrimSpace(req.Text) == "" {
		return "", "", apperr.Validation("invalid compressed text", "text is required")
	}
	return chatID, turnID, nil
}

func validateCompressionRelease(req CompressionReleaseRequest) (string, string, error) {
	chatID := strings.TrimSpace(req.ChatID)
	if chatID == "" {
		return "", "", apperr.Validation("invalid chat id", "chat_id is required")
	}
	turnID := strings.TrimSpace(req.TurnID)
	if turnID == "" {
		return "", "", apperr.Validation("invalid turn id", "turn_id is required")
	}
	return chatID, turnID, nil
}
