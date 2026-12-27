package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
)

// planProtocol is implemented by a protocol whose API key can belong to a
// subscription that covers some models.
type planProtocol interface {
	planPath(baseURL string) string
	parsePlan(body []byte) (bool, error)
}

// PlanPays reports whether requests for the models a subscription includes are
// charged to it right now. It is false without a request where an API has no
// such plan.
func (c *Client) PlanPays(ctx context.Context, protocol Protocol, ep Endpoint, auth Auth, headers map[string]string) (bool, error) {
	plan, ok := protocol.(planProtocol)
	if !ok {
		return false, nil
	}
	base, err := endpointBase(protocol, ep)
	if err != nil {
		return false, err
	}
	path := plan.planPath(base)
	if path == "" {
		return false, nil
	}
	body, _, err := c.getList(ctx, protocol, ep, auth, headers, path)
	if err != nil {
		return false, err
	}
	return plan.parsePlan(body)
}

// planPath is the subscription status of a NanoGPT key.
func (p *openAIProtocol) planPath(baseURL string) string {
	if p.kind.providerCatalog != ProtocolNanoGPT {
		return ""
	}
	const path = "/api/subscription/v1/usage"
	if u, err := url.Parse(strings.TrimSpace(baseURL)); err == nil && u.Scheme != "" && u.Host != "" {
		return u.Scheme + "://" + u.Host + path
	}
	return path
}

// parsePlan follows the recommendation NanoGPT gives for this key: an active
// plan alone does not say that its quota is left or that the key may use it.
func (p *openAIProtocol) parsePlan(body []byte) (bool, error) {
	var status struct {
		Routing struct {
			RecommendedMode string `json:"recommendedMode"`
		} `json:"routing"`
	}
	if err := json.Unmarshal(body, &status); err != nil {
		return false, fmt.Errorf("api: decode subscription: %w", err)
	}
	return status.Routing.RecommendedMode == "subscription", nil
}
