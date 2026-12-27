package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/regex"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/space"
)

// maxPromptTokenTexts bounds one token-count preview request.
const maxPromptTokenTexts = 1024

// maxPromptDisplayTexts bounds one display request.
const maxPromptDisplayTexts = 256

func chatIDParam(c *Call) (string, error) {
	id := c.Params["id"]
	if strings.TrimSpace(id) == "" {
		return "", apperr.Validation("invalid chat id", "id is required")
	}
	return id, nil
}

func promptSpace(c *Call) (*space.Space, error) {
	if c.Space == nil {
		return nil, apperr.Internal(errors.New("httpapi: space is not available"))
	}
	return c.Space, nil
}

func profileSpace(c *Call) (*space.Space, error) {
	if c.Space == nil || c.Space.Profile == nil {
		return nil, apperr.Internal(errors.New("httpapi: space is not available"))
	}
	return c.Space, nil
}

func (h *handlers) promptContext(c *Call, _ NoRequest) (PromptContextResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return PromptContextResponse{}, err
	}
	pd := h.deps.Prompt
	if pd == nil || pd.ContextPreview == nil {
		return PromptContextResponse{}, apperr.NotConfigured("prompt context preview is not configured")
	}
	sp, err := promptSpace(c)
	if err != nil {
		return PromptContextResponse{}, err
	}
	return pd.ContextPreview(c.Context, sp, chatID)
}

func (h *handlers) promptPayload(c *Call, req PromptPayloadRequest) (PromptPayloadResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return PromptPayloadResponse{}, err
	}
	if err := scroll.ValidateWindow(scroll.Window{
		Profile: req.Profile, Surface: req.Surface, Grouping: req.Grouping,
		Main: mainOrZero(req.Main),
	}); err != nil {
		return PromptPayloadResponse{}, err
	}
	pd := h.deps.Prompt
	if pd == nil || pd.PayloadPreview == nil {
		return PromptPayloadResponse{}, apperr.NotConfigured("prompt payload preview is not configured")
	}
	sp, err := promptSpace(c)
	if err != nil {
		return PromptPayloadResponse{}, err
	}
	return pd.PayloadPreview(c.Context, sp, chatID, req)
}

func mainOrZero(main *scroll.Main) scroll.Main {
	if main == nil {
		return scroll.Main{}
	}
	return *main
}

func (h *handlers) scrollShares(_ *Call, req scroll.ShareDraftRequest) (scroll.ShareDraftResponse, error) {
	return scroll.DraftShares(req)
}

func (h *handlers) promptTokens(c *Call, req PromptTokensRequest) (PromptTokensResponse, error) {
	pd := h.deps.Prompt
	if pd == nil || pd.CountTexts == nil {
		return PromptTokensResponse{}, apperr.NotConfigured("tokenizer is not configured")
	}
	if len(req.Texts) > maxPromptTokenTexts {
		return PromptTokensResponse{}, apperr.Validation("too many texts",
			fmt.Sprintf("at most %d texts per request", maxPromptTokenTexts))
	}
	sp, err := promptSpace(c)
	if err != nil {
		return PromptTokensResponse{}, err
	}
	counts, encoding, err := pd.CountTexts(c.Context, sp, req.ConnectionID, req.Texts)
	if err != nil {
		return PromptTokensResponse{}, err
	}
	if counts == nil {
		counts = []int{}
	}
	return PromptTokensResponse{Counts: counts, Encoding: encoding}, nil
}

func (h *handlers) promptDisplay(c *Call, req PromptDisplayRequest) (PromptDisplayResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return PromptDisplayResponse{}, err
	}
	if len(req.Items) > maxPromptDisplayTexts {
		return PromptDisplayResponse{}, apperr.Validation("too many texts",
			fmt.Sprintf("at most %d texts per request", maxPromptDisplayTexts))
	}
	pd := h.deps.Prompt
	if pd == nil || pd.Display == nil {
		return PromptDisplayResponse{}, apperr.NotConfigured("display rules are not configured")
	}
	sp, err := promptSpace(c)
	if err != nil {
		return PromptDisplayResponse{}, err
	}
	texts, err := pd.Display(c.Context, sp, chatID, req.Items)
	if err != nil {
		return PromptDisplayResponse{}, err
	}
	if texts == nil {
		texts = []string{}
	}
	return PromptDisplayResponse{Texts: texts}, nil
}

func (h *handlers) promptCommands(c *Call, req PromptCommandsRequest) (commands.Result, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return commands.Result{}, err
	}
	if strings.TrimSpace(req.Text) == "" {
		return commands.Result{}, apperr.Validation("command text is required", "text")
	}
	pd := h.deps.Prompt
	if pd == nil || pd.Command == nil {
		return commands.Result{}, apperr.NotConfigured("command executor is not configured")
	}
	sp, err := promptSpace(c)
	if err != nil {
		return commands.Result{}, err
	}
	return pd.Command(c.Context, sp, chatID, req.Text)
}

func emptyRegexRuleSet() regex.RuleSet {
	return regex.RuleSet{Request: []regex.Rule{}, Response: []regex.Rule{}, Display: []regex.Rule{}}
}

func decodeProfileRegex(values map[string]any) (regex.RuleSet, error) {
	raw, ok := config.GetPath(values, "prompting.regex")
	if !ok || raw == nil {
		return emptyRegexRuleSet(), nil
	}
	data, err := json.Marshal(raw)
	if err != nil {
		return regex.RuleSet{}, apperr.Internal(fmt.Errorf("httpapi: encode profile regex: %w", err))
	}
	var set regex.RuleSet
	if err := json.Unmarshal(data, &set); err != nil {
		return regex.RuleSet{}, apperr.Internal(fmt.Errorf("httpapi: decode profile regex: %w", err))
	}
	if set.Request == nil {
		set.Request = []regex.Rule{}
	}
	if set.Response == nil {
		set.Response = []regex.Rule{}
	}
	if set.Display == nil {
		set.Display = []regex.Rule{}
	}
	return set, nil
}

func (h *handlers) getProfileRegex(c *Call, _ NoRequest) (ProfileRegexResponse, error) {
	sp, err := profileSpace(c)
	if err != nil {
		return ProfileRegexResponse{}, err
	}
	snap, err := sp.Profile.Get(c.Context)
	if err != nil {
		return ProfileRegexResponse{}, err
	}
	rules, err := decodeProfileRegex(snap.Values)
	if err != nil {
		return ProfileRegexResponse{}, err
	}
	return ProfileRegexResponse{Rules: rules, Revision: snap.Revision}, nil
}

func (h *handlers) putProfileRegex(c *Call, req ProfileRegexPutRequest) (ProfileRegexResponse, error) {
	sp, err := profileSpace(c)
	if err != nil {
		return ProfileRegexResponse{}, err
	}
	if errs := append(regex.ValidateRuleSet(req.Rules), regex.ValidateScopes(req.Rules, false)...); len(errs) > 0 {
		details := make([]string, 0, len(errs))
		for _, e := range errs {
			details = append(details, e.Error())
		}
		return ProfileRegexResponse{}, apperr.Validation("invalid regex rules", strings.Join(details, "; "))
	}
	reqRaw, err := regexSliceToAny(req.Rules.Request)
	if err != nil {
		return ProfileRegexResponse{}, err
	}
	respRaw, err := regexSliceToAny(req.Rules.Response)
	if err != nil {
		return ProfileRegexResponse{}, err
	}
	displayRaw, err := regexSliceToAny(req.Rules.Display)
	if err != nil {
		return ProfileRegexResponse{}, err
	}
	patch := map[string]any{
		"prompting": map[string]any{
			"regex": map[string]any{
				"request":  reqRaw,
				"response": respRaw,
				"display":  displayRaw,
			},
		},
	}
	snap, err := sp.Profile.Patch(c.Context, req.ExpectedRevision, patch, nil)
	if err != nil {
		return ProfileRegexResponse{}, err
	}
	rules, err := decodeProfileRegex(snap.Values)
	if err != nil {
		return ProfileRegexResponse{}, err
	}
	return ProfileRegexResponse{Rules: rules, Revision: snap.Revision}, nil
}

// regexSliceToAny converts one rule section into raw JSON maps so the stored
// config shape keeps explicit request/response arrays even when empty.
func regexSliceToAny(rules []regex.Rule) ([]any, error) {
	if rules == nil {
		rules = []regex.Rule{}
	}
	data, err := json.Marshal(rules)
	if err != nil {
		return nil, apperr.Internal(fmt.Errorf("httpapi: encode regex rules: %w", err))
	}
	var out []any
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, apperr.Internal(fmt.Errorf("httpapi: decode regex rules: %w", err))
	}
	if out == nil {
		out = []any{}
	}
	return out, nil
}
