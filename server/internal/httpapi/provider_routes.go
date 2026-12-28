package httpapi

import (
	"errors"
	"net/http"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chatgpt"
	"chronicles-decree/server/internal/modelinfo"
	"chronicles-decree/server/internal/online"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/secrets"
	"chronicles-decree/server/internal/space"
)

// RegisterProviderRoutes registers the provider/secrets/model-info routes.
func RegisterProviderRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	Register[NoRequest, SecretsResponse](reg, http.MethodGet, "/secrets",
		"List stored secret metadata", AccessSession, h.listSecrets)
	Register[PutSecretRequest, SecretResponse](reg, http.MethodPut, "/secrets/{name}",
		"Store or rotate an encrypted secret", AccessSession, h.putSecret)
	Register[Empty, Empty](reg, http.MethodDelete, "/secrets/{name}",
		"Delete a secret when no API references it", AccessSession, h.deleteSecret)

	Register[NoRequest, ChatGPTSignInsResponse](reg, http.MethodGet, "/chatgpt/sign-ins",
		"List the ChatGPT accounts signed in to pay with their plan; never a token", AccessSession, h.listChatGPTSignIns)
	Register[ChatGPTStartRequest, ChatGPTAttemptResponse](reg, http.MethodPost, "/chatgpt/sign-ins",
		"Start a ChatGPT sign-in and return the page to open; secret_name renews an earlier one", AccessSession, h.startChatGPTSignIn)
	Register[Empty, ChatGPTSignOutResponse](reg, http.MethodDelete, "/chatgpt/sign-ins/{name}",
		"Sign out of ChatGPT and drop the tokens; an account no API uses is forgotten", AccessSession, h.signOutChatGPT)
	Register[NoRequest, ChatGPTAttemptResponse](reg, http.MethodGet, "/chatgpt/attempts/{id}",
		"Report a started ChatGPT sign-in", AccessSession, h.chatGPTAttempt)
	Register[ChatGPTFinishRequest, ChatGPTAttemptResponse](reg, http.MethodPost, "/chatgpt/attempts/{id}/finish",
		"Complete a ChatGPT sign-in with the address the browser was sent to", AccessSession, h.finishChatGPTSignIn)
	Register[Empty, Empty](reg, http.MethodDelete, "/chatgpt/attempts/{id}",
		"Drop a started ChatGPT sign-in", AccessSession, h.cancelChatGPTSignIn)

	Register[NoRequest, APIsResponse](reg, http.MethodGet, "/apis",
		"List API configurations", AccessSession, h.listAPIs)
	Register[APIInput, APIResponse](reg, http.MethodPost, "/apis",
		"Create an API configuration", AccessSession, h.createAPI)
	Register[NoRequest, APIResponse](reg, http.MethodGet, "/apis/{id}",
		"Get an API configuration", AccessSession, h.getAPI)
	Register[APIPatchRequest, APIResponse](reg, http.MethodPatch, "/apis/{id}",
		"Patch an API configuration with revision CAS", AccessSession, h.patchAPI)
	Register[DeleteRequest, Empty](reg, http.MethodDelete, "/apis/{id}",
		"Delete an API configuration when no connection references it", AccessSession, h.deleteAPI)
	Register[NoRequest, ConnectionsResponse](reg, http.MethodGet, "/apis/{id}/connections",
		"List connections belonging to an API", AccessSession, h.listAPIConnections)
	Register[NoRequest, ModelsResponse](reg, http.MethodGet, "/apis/{id}/models",
		"List provider models enriched with model metadata (query: type chat|image|tts)", AccessSession, h.listAPIModels)
	Register[NoRequest, ProvidersResponse](reg, http.MethodGet, "/apis/{id}/providers",
		"List the upstream providers a router has for a model (query: model); empty for other APIs", AccessSession, h.listAPIProviders)
	Register[NoRequest, VoicesResponse](reg, http.MethodGet, "/apis/{id}/voices",
		"List the voices of a speech model (query: model); empty when the provider has no list", AccessSession, h.listAPIVoices)
	Register[NoRequest, ImageChoicesResponse](reg, http.MethodGet, "/apis/{id}/image-choices",
		"List the samplers and schedulers of a picture program, and the size it states for a model (query: model); empty for other services", AccessSession, h.listAPIImageChoices)
	Register[Empty, TestConnectionResponse](reg, http.MethodPost, "/apis/{id}/test",
		"Probe a stored API configuration", AccessSession, h.testAPI)

	Register[NoRequest, ConnectionsResponse](reg, http.MethodGet, "/connections",
		"List connections (optional api_id filter)", AccessSession, h.listConnections)
	Register[ConnectionInput, ConnectionResponse](reg, http.MethodPost, "/connections",
		"Create a connection", AccessSession, h.createConnection)
	Register[NoRequest, ConnectionResponse](reg, http.MethodGet, "/connections/{id}",
		"Get a connection", AccessSession, h.getConnection)
	Register[ConnectionPatchRequest, ConnectionResponse](reg, http.MethodPatch, "/connections/{id}",
		"Patch a connection with revision CAS", AccessSession, h.patchConnection)
	Register[DeleteRequest, Empty](reg, http.MethodDelete, "/connections/{id}",
		"Delete a connection", AccessSession, h.deleteConnection)
	Register[ConnectionDuplicateRequest, ConnectionResponse](reg, http.MethodPost, "/connections/{id}/duplicate",
		"Copy a connection; the copy shares the API and secret reference", AccessSession, h.duplicateConnection)
	Register[NoRequest, ConnectionUsesResponse](reg, http.MethodGet, "/connections/{id}/uses",
		"List the defaults and chats that use a connection and so block its deletion", AccessSession, h.connectionUses)
	Register[NoRequest, ConnectionImagesTodayResponse](reg, http.MethodGet, "/connections/{id}/images-today",
		"Count the pictures a connection made today", AccessSession, h.connectionImagesToday)
	Register[ConnectionReplaceRequest, ConnectionUsesResponse](reg, http.MethodPost, "/connections/{id}/replace",
		"Give everything that uses a connection another one of the same type; returns what was moved", AccessSession, h.replaceConnection)
	Register[Empty, TestConnectionResponse](reg, http.MethodPost, "/connections/{id}/test",
		"Probe the API behind a connection", AccessSession, h.testConnection)

	Register[NoRequest, LookupResponse](reg, http.MethodGet, "/models/lookup",
		"Look up cached model metadata", AccessSession, h.lookupModel)
	Register[Empty, ModelCatalogResponse](reg, http.MethodPost, "/models/fallback/refresh",
		"Download the models.dev fallback catalog", AccessSession, h.refreshModelFallback)
	Register[NoRequest, online.OnlineFile](reg, http.MethodGet, "/online",
		"Models tried for a job and the newest release, from the project's online file", AccessSession, h.onlineFile)
}

func (h *handlers) onlineFile(_ *Call, _ NoRequest) (online.OnlineFile, error) {
	if h.deps.Online == nil {
		return online.OnlineFile{}, apperr.Internal(errors.New("httpapi: online file service is not configured"))
	}
	return h.deps.Online.Current(), nil
}

func requireSecretsSpace(c *Call) error {
	if c.Space == nil || c.Space.Secrets == nil {
		return apperr.Internal(errors.New("httpapi: secret manager is not available"))
	}
	return nil
}

func requireProvidersSpace(c *Call) error {
	if c.Space == nil || c.Space.Providers == nil {
		return apperr.Internal(errors.New("httpapi: provider manager is not available"))
	}
	return nil
}

func (h *handlers) listSecrets(c *Call, _ NoRequest) (SecretsResponse, error) {
	if err := requireSecretsSpace(c); err != nil {
		return SecretsResponse{}, err
	}
	infos, err := c.Space.Secrets.List(c.Context)
	if err != nil {
		return SecretsResponse{}, err
	}
	out := make([]SecretDTO, 0, len(infos))
	for _, info := range infos {
		if chatgpt.IsSecret(info.Name) {
			continue // a sign-in, not a key to choose or edit
		}
		out = append(out, secretDTOFrom(info))
	}
	return SecretsResponse{Secrets: out}, nil
}

func (h *handlers) putSecret(c *Call, req PutSecretRequest) (SecretResponse, error) {
	if err := requireSecretsSpace(c); err != nil {
		return SecretResponse{}, err
	}
	if chatgpt.IsSecret(c.Params["name"]) {
		return SecretResponse{}, apperr.Validation("Names starting with chatgpt: are for ChatGPT sign-ins", "name")
	}
	info, err := c.Space.Secrets.Set(c.Context, c.Params["name"], req.Value, req.Account)
	if err != nil {
		return SecretResponse{}, err
	}
	return SecretResponse{Secret: secretDTOFrom(info)}, nil
}

func (h *handlers) deleteSecret(c *Call, _ Empty) (Empty, error) {
	if err := requireSecretsSpace(c); err != nil {
		return Empty{}, err
	}
	if chatgpt.IsSecret(c.Params["name"]) {
		return Empty{}, apperr.Validation("Sign out of ChatGPT instead of deleting its sign-in", "name")
	}
	var refs secrets.ReferenceChecker
	if c.Space.Providers != nil {
		refs = c.Space.Providers
	}
	if err := c.Space.Secrets.Delete(c.Context, c.Params["name"], refs); err != nil {
		return Empty{}, err
	}
	return Empty{}, nil
}

func (h *handlers) listAPIs(c *Call, _ NoRequest) (APIsResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return APIsResponse{}, err
	}
	rows, err := c.Space.Providers.ListAPIs(c.Context)
	if err != nil {
		return APIsResponse{}, err
	}
	out := make([]APIDTO, 0, len(rows))
	for _, row := range rows {
		out = append(out, apiDTOFrom(row))
	}
	return APIsResponse{APIs: out}, nil
}

func (h *handlers) createAPI(c *Call, req APIInput) (APIResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return APIResponse{}, err
	}
	row, err := c.Space.Providers.CreateAPI(c.Context, apiInputFromDTO(req))
	if err != nil {
		return APIResponse{}, err
	}
	return APIResponse{API: apiDTOFrom(row)}, nil
}

func (h *handlers) getAPI(c *Call, _ NoRequest) (APIResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return APIResponse{}, err
	}
	row, err := c.Space.Providers.GetAPI(c.Context, c.Params["id"])
	if err != nil {
		return APIResponse{}, err
	}
	return APIResponse{API: apiDTOFrom(row)}, nil
}

func (h *handlers) patchAPI(c *Call, req APIPatchRequest) (APIResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return APIResponse{}, err
	}
	row, err := c.Space.Providers.UpdateAPI(c.Context, c.Params["id"], req.ExpectedRevision, apiPatchFromDTO(req))
	if err != nil {
		return APIResponse{}, err
	}
	return APIResponse{API: apiDTOFrom(row)}, nil
}

func (h *handlers) deleteAPI(c *Call, req DeleteRequest) (Empty, error) {
	if err := requireProvidersSpace(c); err != nil {
		return Empty{}, err
	}
	if err := c.Space.Providers.DeleteAPIWithRevision(c.Context, c.Params["id"], req.ExpectedRevision); err != nil {
		return Empty{}, err
	}
	return Empty{}, nil
}

func (h *handlers) listAPIConnections(c *Call, _ NoRequest) (ConnectionsResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return ConnectionsResponse{}, err
	}
	apiID := c.Params["id"]
	if _, err := c.Space.Providers.GetAPI(c.Context, apiID); err != nil {
		return ConnectionsResponse{}, err
	}
	rows, err := c.Space.Providers.ListConnections(c.Context, apiID)
	if err != nil {
		return ConnectionsResponse{}, err
	}
	return h.connectionsResponseFrom(c, rows)
}

func (h *handlers) listAPIModels(c *Call, _ NoRequest) (ModelsResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return ModelsResponse{}, err
	}
	result, err := c.Space.Providers.ListAPIModels(c.Context, c.Params["id"], c.Request.URL.Query().Get("type"))
	if err != nil {
		return ModelsResponse{}, err
	}
	models := make([]ModelInfoDTO, 0, len(result.Models))
	for _, model := range result.Models {
		models = append(models, modelInfoDTOFrom(model))
	}
	warnings := result.Warnings
	if warnings == nil {
		warnings = []string{}
	}
	return ModelsResponse{Models: models, Warnings: warnings, PlanPays: result.PlanPays}, nil
}

func (h *handlers) listAPIProviders(c *Call, _ NoRequest) (ProvidersResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return ProvidersResponse{}, err
	}
	rows, err := c.Space.Providers.ListAPIProviders(c.Context, c.Params["id"], c.Request.URL.Query().Get("model"))
	if err != nil {
		return ProvidersResponse{}, err
	}
	out := make([]ProviderInfoDTO, 0, len(rows))
	for _, row := range rows {
		out = append(out, providerInfoDTOFrom(row))
	}
	return ProvidersResponse{Providers: out}, nil
}

func (h *handlers) listAPIVoices(c *Call, _ NoRequest) (VoicesResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return VoicesResponse{}, err
	}
	voices, err := c.Space.Providers.ListAPIVoices(c.Context, c.Params["id"], c.Request.URL.Query().Get("model"))
	if err != nil {
		return VoicesResponse{}, err
	}
	out := make([]VoiceDTO, 0, len(voices))
	for _, voice := range voices {
		out = append(out, VoiceDTO(voice))
	}
	return VoicesResponse{Voices: out}, nil
}

func (h *handlers) listAPIImageChoices(c *Call, _ NoRequest) (ImageChoicesResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return ImageChoicesResponse{}, err
	}
	choices, err := c.Space.Providers.ListAPIImageChoices(c.Context, c.Params["id"], c.Request.URL.Query().Get("model"))
	if err != nil {
		return ImageChoicesResponse{}, err
	}
	list := func(rows []api.ImageChoice) []ImageChoiceDTO {
		out := make([]ImageChoiceDTO, 0, len(rows))
		for _, row := range rows {
			out = append(out, ImageChoiceDTO(row))
		}
		return out
	}
	return ImageChoicesResponse{
		Samplers: list(choices.Samplers), Schedulers: list(choices.Schedulers), Width: choices.Width, Height: choices.Height,
	}, nil
}

func (h *handlers) listConnections(c *Call, _ NoRequest) (ConnectionsResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return ConnectionsResponse{}, err
	}
	apiID := ""
	if c.Request != nil && c.Request.URL != nil {
		apiID = c.Request.URL.Query().Get("api_id")
	}
	rows, err := c.Space.Providers.ListConnections(c.Context, apiID)
	if err != nil {
		return ConnectionsResponse{}, err
	}
	return h.connectionsResponseFrom(c, rows)
}

func (h *handlers) connectionsResponseFrom(c *Call, rows []provider.Connection) (ConnectionsResponse, error) {
	out := make([]ConnectionDTO, 0, len(rows))
	for _, row := range rows {
		dto, err := h.connectionDTOWithCacheIdentity(c, row)
		if err != nil {
			return ConnectionsResponse{}, err
		}
		out = append(out, dto)
	}
	return ConnectionsResponse{Connections: out}, nil
}

func (h *handlers) createConnection(c *Call, req ConnectionInput) (ConnectionResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return ConnectionResponse{}, err
	}
	row, err := c.Space.Providers.CreateConnection(c.Context, connectionInputFromDTO(req))
	if err != nil {
		return ConnectionResponse{}, err
	}
	dto, err := h.connectionDTOWithCacheIdentity(c, row)
	if err != nil {
		return ConnectionResponse{}, err
	}
	return ConnectionResponse{Connection: dto}, nil
}

func (h *handlers) duplicateConnection(c *Call, req ConnectionDuplicateRequest) (ConnectionResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return ConnectionResponse{}, err
	}
	row, err := c.Space.Providers.DuplicateConnection(c.Context, c.Params["id"], req.Name)
	if err != nil {
		return ConnectionResponse{}, err
	}
	dto, err := h.connectionDTOWithCacheIdentity(c, row)
	if err != nil {
		return ConnectionResponse{}, err
	}
	return ConnectionResponse{Connection: dto}, nil
}

func (h *handlers) getConnection(c *Call, _ NoRequest) (ConnectionResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return ConnectionResponse{}, err
	}
	row, err := c.Space.Providers.GetConnection(c.Context, c.Params["id"])
	if err != nil {
		return ConnectionResponse{}, err
	}
	dto, err := h.connectionDTOWithCacheIdentity(c, row)
	if err != nil {
		return ConnectionResponse{}, err
	}
	return ConnectionResponse{Connection: dto}, nil
}

func (h *handlers) patchConnection(c *Call, req ConnectionPatchRequest) (ConnectionResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return ConnectionResponse{}, err
	}
	row, err := c.Space.Providers.UpdateConnection(c.Context, c.Params["id"], req.ExpectedRevision, connectionPatchFromDTO(req))
	if err != nil {
		return ConnectionResponse{}, err
	}
	dto, err := h.connectionDTOWithCacheIdentity(c, row)
	if err != nil {
		return ConnectionResponse{}, err
	}
	return ConnectionResponse{Connection: dto}, nil
}

func connectionUsesFrom(uses space.ConnectionUses) ConnectionUsesResponse {
	out := ConnectionUsesResponse{Defaults: uses.Defaults, Chats: make([]ConnectionUseChat, len(uses.Chats))}
	for i, item := range uses.Chats {
		out.Chats[i] = ConnectionUseChat{ID: item.ID, Name: item.Name}
	}
	return out
}

func (h *handlers) connectionUses(c *Call, _ NoRequest) (ConnectionUsesResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return ConnectionUsesResponse{}, err
	}
	uses, err := c.Space.ConnectionUses(c.Context, c.Params["id"])
	if err != nil {
		return ConnectionUsesResponse{}, err
	}
	return connectionUsesFrom(uses), nil
}

func (h *handlers) connectionImagesToday(c *Call, _ NoRequest) (ConnectionImagesTodayResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return ConnectionImagesTodayResponse{}, err
	}
	count, _, err := c.Space.Providers.ImagesToday(c.Context, c.Params["id"])
	return ConnectionImagesTodayResponse{Count: count}, err
}

func (h *handlers) replaceConnection(c *Call, req ConnectionReplaceRequest) (ConnectionUsesResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return ConnectionUsesResponse{}, err
	}
	uses, err := c.Space.ReplaceConnection(c.Context, c.Params["id"], req.With)
	if err != nil {
		return ConnectionUsesResponse{}, err
	}
	return connectionUsesFrom(uses), nil
}

func (h *handlers) deleteConnection(c *Call, req DeleteRequest) (Empty, error) {
	if err := requireProvidersSpace(c); err != nil {
		return Empty{}, err
	}
	if err := c.Space.Providers.DeleteConnectionWithRevision(c.Context, c.Params["id"], req.ExpectedRevision); err != nil {
		return Empty{}, err
	}
	return Empty{}, nil
}

func testConnectionResponseFrom(result provider.HealthResult) TestConnectionResponse {
	return TestConnectionResponse{OK: result.OK, LatencyMS: result.LatencyMS, Error: result.Error, Note: result.Note}
}

func (h *handlers) testConnection(c *Call, _ Empty) (TestConnectionResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return TestConnectionResponse{}, err
	}
	result, err := c.Space.Providers.TestConnection(c.Context, c.Params["id"])
	if err != nil {
		return TestConnectionResponse{}, err
	}
	return testConnectionResponseFrom(result), nil
}

func (h *handlers) testAPI(c *Call, _ Empty) (TestConnectionResponse, error) {
	if err := requireProvidersSpace(c); err != nil {
		return TestConnectionResponse{}, err
	}
	result, err := c.Space.Providers.TestAPI(c.Context, c.Params["id"])
	if err != nil {
		return TestConnectionResponse{}, err
	}
	return testConnectionResponseFrom(result), nil
}

func (h *handlers) lookupModel(c *Call, _ NoRequest) (LookupResponse, error) {
	if h.deps.ModelInfo == nil {
		return LookupResponse{}, apperr.Internal(errors.New("httpapi: model info service is not configured"))
	}
	providerName := ""
	model := ""
	if c.Request != nil && c.Request.URL != nil {
		query := c.Request.URL.Query()
		providerName = query.Get("provider")
		model = query.Get("model")
	}
	entry, found := h.deps.ModelInfo.Lookup(providerName, model)
	resp := LookupResponse{Found: found, Source: modelinfo.SourceDefault, Warnings: []string{}}
	if c.Space != nil && c.Space.Providers != nil {
		resp.Settings = c.Space.Providers.ProtocolSettings(providerName, model)
	}
	if found {
		resp.Source = entry.Source
		dto := lookupEntryDTOFrom(entry)
		resp.Entry = &dto
	}
	if status := h.deps.ModelInfo.Status(); status.Error != "" {
		resp.Warnings = append(resp.Warnings, "model catalog: "+status.Error)
	}
	return resp, nil
}

// refreshModelFallback reports a failed download in the status, not as a
// request error; the prior cache stays in use.
func (h *handlers) refreshModelFallback(c *Call, _ Empty) (ModelCatalogResponse, error) {
	if h.deps.ModelInfo == nil {
		return ModelCatalogResponse{}, apperr.Internal(errors.New("httpapi: model info service is not configured"))
	}
	_ = h.deps.ModelInfo.RefreshFallback(c.Context)
	return ModelCatalogResponse{Status: h.deps.ModelInfo.Status()}, nil
}
