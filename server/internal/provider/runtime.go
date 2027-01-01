package provider

import (
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"math"
	"slices"
	"strings"
	"time"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chatgpt"
	"chronicles-decree/server/internal/modelinfo"
	vals "chronicles-decree/server/internal/values"
)

func (m *Manager) protocolFor(apiRow API) (api.Protocol, error) {
	p, ok := m.reg.Get(apiRow.Protocol)
	if !ok {
		return nil, apperr.NotConfigured(fmt.Sprintf("protocol %q is not registered", apiRow.Protocol))
	}
	return p, nil
}

func validateStoredEndpointMode(apiRow API) error {
	switch strings.ToLower(strings.TrimSpace(apiRow.EndpointMode)) {
	case "api", "fixed":
		return nil
	default:
		return apperr.NotConfigured(fmt.Sprintf("api endpoint_mode %q is not supported", apiRow.EndpointMode))
	}
}

// mergedHeaders lays the connection's headers over those of its API. Header
// names are the same in any spelling of upper and lower case.
func mergedHeaders(apiRow API, conn *Connection) map[string]string {
	out := vals.CloneMapNonNil(apiRow.ExtraHeaders)
	if conn != nil {
		for name, value := range conn.ExtraHeaders {
			maps.DeleteFunc(out, func(have, _ string) bool { return strings.EqualFold(have, name) })
			out[name] = value
		}
	}
	return out
}

// decryptSecret is the value a call to the API signs in with: the stored key,
// or for a ChatGPT plan the current access token of its sign-in.
func (m *Manager) decryptSecret(ctx context.Context, apiRow API) (string, error) {
	if apiRow.Protocol == api.ProtocolChatGPT {
		return m.ChatGPT.Token(ctx, apiRow.SecretName)
	}
	if chatgpt.IsSecret(apiRow.SecretName) {
		// It holds a whole sign-in and must never reach another service.
		return "", apperr.NotConfigured("this API names a ChatGPT sign-in instead of a key")
	}
	if apiRow.SecretName == "" {
		return "", nil
	}
	if m.sec == nil {
		return "", apperr.NotConfigured("secrets manager is not configured")
	}
	plaintext, _, err := m.sec.Decrypt(ctx, apiRow.SecretName)
	if err != nil {
		if apperr.Is(err, apperr.CodeNotFound) {
			return "", apperr.NotConfigured(fmt.Sprintf("secret %q is not configured", apiRow.SecretName))
		}
		return "", err
	}
	return plaintext, nil
}

func authFor(apiRow API, secretValue string) api.Auth {
	return api.Auth{Mode: apiRow.AuthMode, Header: apiRow.AuthHeader, Value: secretValue}
}

// errorReporter maps failures of one provider call to application errors. It
// holds the call's credential values so they can be redacted from provider text.
type errorReporter struct {
	show    func(ctx context.Context) bool
	secrets []string
}

func (m *Manager) errorReporter(auth api.Auth, headers map[string]string) errorReporter {
	secrets := []string{auth.Value}
	for _, value := range headers {
		secrets = append(secrets, value)
	}
	return errorReporter{show: m.showProviderText, secrets: secrets}
}

// describe appends the provider's reason to a status summary when the space's
// user may read it.
func (r errorReporter) describe(ctx context.Context, summary string, ue *api.UpstreamError) string {
	text := ue.ProviderText(r.secrets...)
	if text == "" || r.show == nil || !r.show(ctx) {
		return summary
	}
	return summary + ": " + text
}

func (r errorReporter) appError(ctx context.Context, err error) error {
	if err == nil {
		return nil
	}
	if _, ok := apperr.From(err); ok {
		return err
	}
	var ue *api.UpstreamError
	if errors.As(err, &ue) {
		msg := strings.TrimSpace(ue.Message)
		if msg == "" {
			msg = "upstream provider error"
		}
		if text := api.PlanErrorText(ue.Code); text != "" {
			msg = text
		} else {
			msg = r.describe(ctx, api.SanitizeSummary(msg), ue)
		}
		details := map[string]any{"retryable": ue.Retryable()}
		if ue.Status > 0 {
			details["upstream_status"] = ue.Status
		}
		if code := api.SanitizeToken(ue.Code); code != "" {
			details["upstream_code"] = code
		}
		if typ := api.SanitizeToken(ue.Type); typ != "" {
			details["upstream_type"] = typ
		}
		if ue.RetryAfter > 0 {
			seconds := int(math.Ceil(ue.RetryAfter.Seconds()))
			if seconds < 1 {
				seconds = 1
			}
			details["retry_after"] = seconds
		}
		return &apperr.Error{Code: apperr.CodeUpstream, Message: msg, Details: details, Cause: ue}
	}
	return apperr.Internal(err)
}

// ErrorRetry reports the retry classification and retry-after delay carried by
// an upstream failure (direct *api.UpstreamError or *apperr.Error details).
func ErrorRetry(err error) (retryable bool, retryAfter time.Duration) {
	if err == nil {
		return false, 0
	}
	if ae, ok := apperr.From(err); ok && ae.Details != nil {
		if value, has := ae.Details["retryable"]; has {
			retryable, _ = value.(bool)
			return retryable, retryAfterFromDetails(ae.Details)
		}
	}
	var ue *api.UpstreamError
	if errors.As(err, &ue) {
		return ue.Retryable(), ue.RetryAfter
	}
	if ae, ok := apperr.From(err); ok && ae.Details != nil {
		return false, retryAfterFromDetails(ae.Details)
	}
	return false, 0
}

func retryAfterFromDetails(details map[string]any) time.Duration {
	switch value := details["retry_after"].(type) {
	case int:
		if value > 0 {
			return time.Duration(value) * time.Second
		}
	case int64:
		if value > 0 {
			return time.Duration(value) * time.Second
		}
	case float64:
		if value > 0 {
			return time.Duration(value * float64(time.Second))
		}
	}
	return 0
}

// listTarget is where a list of an API is read and with what login.
func (m *Manager) listTarget(ctx context.Context, apiRow API) (target upstreamTarget, err error) {
	if err := validateStoredEndpointMode(apiRow); err != nil {
		return target, err
	}
	if err := m.checkClientHost(apiRow); err != nil {
		return target, err
	}
	protocol, err := m.protocolFor(apiRow)
	if err != nil {
		return target, err
	}
	return m.finishUpstreamTarget(ctx, connectionRequestBase{apiRow: apiRow, protocol: protocol})
}

// ListAPIVoices lists the voices the API's provider offers for a speech model.
// It is empty when the provider lists none; voice names can always be typed.
func (m *Manager) ListAPIVoices(ctx context.Context, apiID, model string) ([]api.Voice, error) {
	apiRow, err := m.GetAPI(ctx, apiID)
	if err != nil {
		return nil, err
	}
	target, err := m.listTarget(ctx, apiRow)
	if err != nil {
		return nil, err
	}
	voices, err := m.client.ListVoices(ctx, target.protocol, target.endpoint, target.auth, target.headers, strings.TrimSpace(model))
	if err != nil {
		return nil, m.errorReporter(target.auth, target.headers).appError(ctx, err)
	}
	return voices, nil
}

// ListAPIImageChoices lists the samplers and schedulers a picture program
// offers, and the size it states for a model. It is empty for other services.
func (m *Manager) ListAPIImageChoices(ctx context.Context, apiID, model string) (api.ImageChoices, error) {
	apiRow, err := m.GetAPI(ctx, apiID)
	if err != nil {
		return api.ImageChoices{}, err
	}
	target, err := m.listTarget(ctx, apiRow)
	if err != nil {
		return api.ImageChoices{}, err
	}
	choices, err := m.client.ListImageChoices(ctx, target.protocol, target.endpoint, target.auth, target.headers, strings.TrimSpace(model))
	if err != nil {
		return api.ImageChoices{}, m.errorReporter(target.auth, target.headers).appError(ctx, err)
	}
	return choices, nil
}

// ListAPIModels lists the API's provider models, enriches them from modelinfo,
// and warns when the catalog itself is unavailable. A model the catalog does not
// know carries the `default` metadata source instead of a warning. A connection
// type (chat, image, tts) asks for the models of that type where the provider
// lists them apart; empty is the provider's ordinary list.
func (m *Manager) ListAPIModels(ctx context.Context, apiID, connectionType string) (ModelsResult, error) {
	switch connectionType {
	case "", "chat", "image", "tts", "music", "embedding":
	default:
		return ModelsResult{}, apperr.Validation("invalid model type", "type must be chat, image, tts, music, or embedding")
	}
	apiRow, err := m.GetAPI(ctx, apiID)
	if err != nil {
		return ModelsResult{}, err
	}
	if err := validateStoredEndpointMode(apiRow); err != nil {
		return ModelsResult{}, err
	}
	if err := m.checkClientHost(apiRow); err != nil {
		return ModelsResult{}, err
	}
	protocol, err := m.protocolFor(apiRow)
	if err != nil {
		return ModelsResult{}, err
	}
	secretValue, err := m.decryptSecret(ctx, apiRow)
	if err != nil {
		return ModelsResult{}, err
	}
	auth := authFor(apiRow, secretValue)
	models, err := m.client.ListModelsFor(ctx, protocol, m.endpointFor(apiRow), auth, apiRow.ExtraHeaders, connectionType)
	if err != nil {
		return ModelsResult{}, m.errorReporter(auth, apiRow.ExtraHeaders).appError(ctx, err)
	}
	result := ModelsResult{Models: make([]ModelInfo, 0, len(models)), Warnings: []string{}}
	if slices.ContainsFunc(models, func(model ModelInfo) bool {
		return model.SubscriptionIncluded != nil && *model.SubscriptionIncluded
	}) {
		// It only fills in a setting, so the list does not fail with it.
		result.PlanPays, _ = m.client.PlanPays(ctx, protocol, m.endpointFor(apiRow), auth, apiRow.ExtraHeaders)
	}
	if m.models == nil {
		result.Warnings = append(result.Warnings, "model catalog unavailable")
	} else if statusErr := m.models.Status().Error; statusErr != "" {
		result.Warnings = append(result.Warnings, "model catalog: "+statusErr)
	}
	if m.models != nil {
		listed := map[string]modelinfo.Listed{}
		for _, model := range models {
			row := modelinfo.Listed{
				PDF: model.TakesPDF, References: model.ReferenceImages, Sizes: model.ImageSizes, Aspects: model.ImageAspects, MaxOutput: model.MaxOutputTokens, Efforts: model.ReasoningEfforts, Settings: model.Settings,
				Input: model.InputCostPerMillion, Output: model.OutputCostPerMillion,
				CacheRead: model.CachedInputCostPerMillion, CacheWrite: model.CacheWriteCostPerMillion,
				CacheWrite1h: model.CacheWrite1hCostPerMillion, Track: model.Track,
			}
			if row.PDF != nil || row.References != nil || row.Sizes != nil || row.MaxOutput > 0 || len(row.Efforts) > 0 || len(row.Settings) > 0 || row.Input > 0 || row.Track != nil {
				listed[model.ID] = row
			}
		}
		m.models.RememberListed(apiID, listed)
	}
	for _, model := range models {
		model.ListedContext = model.ContextWindow
		if known := m.knownSettings(apiRow.Protocol, apiRow.BaseURL, model.ID); known != nil {
			model.Settings = known
		}
		if m.models == nil {
			result.Models = append(result.Models, model)
			continue
		}
		entry, ok := m.models.Lookup(apiRow.Protocol, model.ID)
		if !ok {
			if model.MetadataSource == "" {
				model.MetadataSource = modelinfo.SourceDefault
			}
			result.Models = append(result.Models, model)
			continue
		}
		enriched := false
		if model.ContextWindow <= 0 && entry.ContextWindow > 0 {
			model.ContextWindow = entry.ContextWindow
			enriched = true
		}
		if model.MaxOutputTokens <= 0 && entry.MaxOutput > 0 {
			model.MaxOutputTokens = entry.MaxOutput
			enriched = true
		}
		for _, capability := range entry.Capabilities {
			switch strings.ToLower(strings.TrimSpace(capability)) {
			case "vision":
				if !model.SupportsVision {
					model.SupportsVision = true
					enriched = true
				}
			case "reasoning":
				if !model.SupportsReasoning {
					model.SupportsReasoning = true
					enriched = true
				}
			}
		}
		if model.Mode == "" {
			if mode, ok := entry.Raw["mode"].(string); ok && strings.TrimSpace(mode) != "" {
				model.Mode = strings.ToLower(strings.TrimSpace(mode))
				enriched = true
			}
		}
		if enriched {
			if model.MetadataSource == "" {
				model.MetadataSource = entry.Source
			} else if model.MetadataSource != entry.Source {
				model.MetadataSource += "+" + entry.Source
			}
		}
		result.Models = append(result.Models, model)
	}
	return result, nil
}

// refreshListed reads a router's model list again in the background when what
// is kept of it is a day old, so that calls are priced by its current figures.
func (m *Manager) refreshListed(apiID, protocol string) {
	if m.models == nil || (protocol != api.ProtocolOpenRouter && protocol != api.ProtocolNanoGPT) || !m.models.ListedDue(apiID) {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), testPatience)
		defer cancel()
		// A list that cannot be read leaves the figures as they are.
		_, _ = m.ListAPIModels(ctx, apiID, "")
		if protocol == api.ProtocolNanoGPT { // lists music apart
			_, _ = m.ListAPIModels(ctx, apiID, "music")
		}
	}()
}

const clientHostHint = " (the model program on your computer must accept network connections)"

// probeAPI runs the health check for a stored API row using the resolved
// protocol, endpoint, secret, auth, and merged extra headers. Configuration
// and secret resolution failures return ok:false with the error rather than
// failing the request.
func (m *Manager) probeAPI(ctx context.Context, apiRow API, headers map[string]string) HealthResult {
	if err := validateStoredEndpointMode(apiRow); err != nil {
		return HealthResult{OK: false, Error: err.Error()}
	}
	if err := m.checkClientHost(apiRow); err != nil {
		return HealthResult{OK: false, Error: err.Error()}
	}
	protocol, err := m.protocolFor(apiRow)
	if err != nil {
		return HealthResult{OK: false, Error: err.Error()}
	}
	secretValue, err := m.decryptSecret(ctx, apiRow)
	if err != nil {
		return HealthResult{OK: false, Error: err.Error()}
	}
	auth := authFor(apiRow, secretValue)
	ctx, cancel := context.WithTimeout(ctx, testPatience)
	defer cancel()
	result := m.client.CheckHealth(ctx, protocol, m.endpointFor(apiRow), auth, headers)
	if !result.OK && !result.Reachable && usesClientHost(apiRow) {
		result.Error += clientHostHint
	}
	if result.Upstream != nil {
		result.Error = m.errorReporter(auth, headers).describe(ctx, result.Error, result.Upstream)
	}
	return result
}

// TestAPI probes a stored API row directly using its own headers and secret.
func (m *Manager) TestAPI(ctx context.Context, id string) (HealthResult, error) {
	apiRow, err := m.GetAPI(ctx, id)
	if err != nil {
		return HealthResult{}, err
	}
	return m.probeAPI(ctx, apiRow, mergedHeaders(apiRow, nil)), nil
}

// testPatience bounds a test. The UI waits 30 seconds for any answer.
const testPatience = 25 * time.Second

// TestConnection asks a chat connection's own model for a word, the way a chat
// would, and stops at the first piece of the answer. Pictures cost too much to
// ask for: a picture program is asked whether it has what the connection names,
// and other connections only have their API checked.
func (m *Manager) TestConnection(ctx context.Context, id string) (HealthResult, error) {
	conn, err := m.GetConnection(ctx, id)
	if err != nil {
		return HealthResult{}, err
	}
	apiRow, err := m.GetAPI(ctx, conn.APIID)
	if err != nil {
		return HealthResult{}, err
	}
	ask, note := m.askForWord, ""
	if conn.Type == "embedding" {
		ask = func(ctx context.Context, id string) error {
			_, err := m.embed(ctx, id, []string{"ready"}, CallTag{}) // no purpose: a test is not usage
			return err
		}
	} else if protocol, ok := m.reg.Get(apiRow.Protocol); ok && conn.Type == "image" && api.MakesImagesLocally(protocol) {
		ask = func(ctx context.Context, _ string) (err error) {
			note, err = m.checkImages(ctx, apiRow, conn)
			return err
		}
	} else if conn.Type != "chat" {
		return m.probeAPI(ctx, apiRow, mergedHeaders(apiRow, &conn)), nil
	}
	ctx, cancel := context.WithTimeout(ctx, testPatience)
	defer cancel()
	start := time.Now()
	err = ask(ctx, id)
	result := HealthResult{OK: err == nil, LatencyMS: time.Since(start).Milliseconds(), Note: note}
	switch {
	case err == nil:
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		result.Error = fmt.Sprintf("%s did not answer within %d seconds", conn.Model, int(testPatience.Seconds()))
	default:
		result.Error = err.Error()
		if ae, ok := apperr.From(err); ok {
			result.Error = ae.Message
			if ae.Details["upstream_type"] == "network" && usesClientHost(apiRow) {
				result.Error += clientHostHint
			}
		}
	}
	return result, nil
}

// checkImages looks for the connection's model, sampler or workflow nodes in its
// picture program.
func (m *Manager) checkImages(ctx context.Context, apiRow API, conn Connection) (string, error) {
	protocol, err := m.protocolFor(apiRow)
	if err != nil {
		return "", err
	}
	local, ok := protocol.(api.LocalImageProtocol)
	if !ok {
		return "", apperr.Internal(errors.New("provider: not a picture program"))
	}
	target, err := m.listTarget(ctx, apiRow)
	if err != nil {
		return "", err
	}
	headers := mergedHeaders(apiRow, &conn)
	req, err := buildImageRequest(conn, ImageBackendLocal, GenerateImageRequest{Prompt: "test"})
	if err != nil {
		return "", err
	}
	note, err := m.client.CheckImages(ctx, local, target.endpoint, target.auth, headers, req)
	if err != nil {
		return "", m.errorReporter(target.auth, headers).appError(ctx, err)
	}
	return note, nil
}

func (m *Manager) askForWord(ctx context.Context, connectionID string) error {
	stream, err := m.OpenChat(ctx, OpenChatRequest{
		ConnectionID: connectionID,
		Messages:     []api.Message{{Role: "user", Content: "Reply with the word OK."}},
		Stream:       true,
	})
	if err != nil {
		return err
	}
	defer func() { _ = stream.Close() }()
	for {
		ev, err := stream.Next(ctx)
		if errors.Is(err, io.EOF) {
			return &apperr.Error{Code: apperr.CodeUpstream, Message: "The model sent an empty reply"}
		}
		if err != nil {
			return err
		}
		if (ev.Kind == "text" || ev.Kind == "reasoning") && ev.Text != "" {
			return nil
		}
	}
}

// ListAPIProviders returns the upstream providers a router lists for one model,
// cached; empty without a model and for an API that is no router. A list that
// could not be read, with no earlier one, is an error. The cache key includes API identity (id, protocol, endpoint, secret
// account, model) so edits never reuse stale provider metadata.
func (m *Manager) ListAPIProviders(ctx context.Context, apiID, model string) ([]api.ProviderInfo, error) {
	model = strings.TrimSpace(model)
	apiRow, err := m.GetAPI(ctx, apiID)
	if err != nil {
		return nil, err
	}
	if err := validateStoredEndpointMode(apiRow); err != nil {
		return nil, err
	}
	if err := m.checkClientHost(apiRow); err != nil {
		return nil, err
	}
	protocol, err := m.protocolFor(apiRow)
	if err != nil {
		return nil, err
	}
	if path, ok := protocol.UpstreamProvidersPath(apiRow.BaseURL, model); !ok || path == "" {
		return []api.ProviderInfo{}, nil
	}
	secretAccount := ""
	if apiRow.SecretName != "" && m.sec != nil {
		info, err := m.sec.Get(ctx, apiRow.SecretName)
		if err != nil {
			return nil, err
		}
		secretAccount = info.Account
	}
	fetch := func(ctx context.Context) ([]modelinfo.UpstreamProvider, error) {
		secretValue, err := m.decryptSecret(ctx, apiRow)
		if err != nil {
			return nil, err
		}
		auth, headers := authFor(apiRow, secretValue), mergedHeaders(apiRow, nil)
		infos, err := m.client.ListProviders(ctx, protocol, m.endpointFor(apiRow), auth, headers, model)
		if err != nil {
			return nil, m.errorReporter(auth, headers).appError(ctx, err)
		}
		out := make([]modelinfo.UpstreamProvider, 0, len(infos))
		for _, info := range infos {
			if id := strings.TrimSpace(info.ID); id != "" {
				out = append(out, modelinfo.UpstreamProvider{
					ID:          id,
					Name:        strings.TrimSpace(info.Name),
					Description: strings.TrimSpace(info.Description),
					Available:   info.Available,

					ContextWindow:        info.ContextWindow,
					InputCostPerMillion:  info.InputCostPerMillion,
					OutputCostPerMillion: info.OutputCostPerMillion,

					PromptCache:               info.PromptCache,
					CachedInputCostPerMillion: info.CachedInputCostPerMillion,
				})
			}
		}
		return out, nil
	}
	key := upstreamCatalogKey(apiRow, secretAccount, model)
	var entries []modelinfo.UpstreamProvider
	if m.models != nil {
		entries, err = m.models.UpstreamCatalog(ctx, key, fetch)
		if err != nil && len(entries) == 0 {
			return nil, err
		}
	} else {
		entries, err = fetch(ctx)
		if err != nil {
			return nil, err
		}
	}
	out := make([]api.ProviderInfo, 0, len(entries))
	for _, entry := range entries {
		if strings.TrimSpace(entry.ID) == "" {
			continue
		}
		out = append(out, api.ProviderInfo{
			ID:          entry.ID,
			Name:        entry.Name,
			Description: entry.Description,
			Available:   entry.Available,

			ContextWindow:        entry.ContextWindow,
			InputCostPerMillion:  entry.InputCostPerMillion,
			OutputCostPerMillion: entry.OutputCostPerMillion,

			PromptCache:               entry.PromptCache,
			CachedInputCostPerMillion: entry.CachedInputCostPerMillion,
		})
	}
	return out, nil
}

func upstreamCatalogKey(apiRow API, secretAccount, model string) string {
	return strings.Join([]string{
		strings.TrimSpace(apiRow.ID),
		strings.ToLower(strings.TrimSpace(apiRow.Protocol)),
		normalizedBase(apiRow),
		strings.TrimSpace(secretAccount),
		strings.TrimSpace(model),
	}, "\x1f")
}
