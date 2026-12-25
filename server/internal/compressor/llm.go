package compressor

import (
	"context"
	"errors"
	"regexp"
	"strings"

	"chronicles-decree/server/internal/lore"
)

// LLMCall sends one instruction and one text to the configured chat model and
// returns its answer. complete is false when the model was cut off.
type LLMCall func(ctx context.Context, instruction, text string) (answer string, complete bool, err error)

// llmProvider shortens one turn with a chat model. Weak models are expected, so
// an answer counts only when it passes checkLLMAnswer.
type llmProvider struct {
	cfg    LLMConfig
	before []string
	call   LLMCall
}

// NewLLMProvider builds the llm engine's provider for one turn; before holds
// the turns that precede it, oldest first.
func NewLLMProvider(cfg LLMConfig, before []string, call LLMCall) Provider {
	return &llmProvider{cfg: cfg, before: before, call: call}
}

func (p *llmProvider) Name() string { return "llm" }

// Compress ignores rate: the instruction sets how much is dropped.
func (p *llmProvider) Compress(ctx context.Context, text string, _ float64) (string, error) {
	instruction, input := p.cfg.TrimPrompt, "<turn>\n"+text+"\n</turn>"
	known := text
	if p.cfg.Mode == "summary" {
		instruction = p.cfg.SummaryPrompt
		if len(p.before) > 0 {
			before := strings.Join(p.before, "\n\n")
			input = "<before>\n" + before + "\n</before>\n\n" + input
			known += "\n" + before
		}
	}
	answer, complete, err := p.call(ctx, instruction, input)
	if err != nil {
		return text, err
	}
	if !complete {
		return text, errors.New("the model's answer was cut off")
	}
	answer = cleanLLMAnswer(answer)
	if err := checkLLMAnswer(p.cfg.Mode, text, known, answer); err != nil {
		return text, err
	}
	return answer, nil
}

var (
	llmThinking = regexp.MustCompile(`(?s)^\s*<think(?:ing)?>.*?</think(?:ing)?>`)
	llmTurnTag  = regexp.MustCompile(`</?turn>`)
)

// cleanLLMAnswer removes a leading thinking block and echoed input tags.
func cleanLLMAnswer(answer string) string {
	return strings.TrimSpace(llmTurnTag.ReplaceAllString(llmThinking.ReplaceAllString(answer, ""), ""))
}

// checkLLMAnswer rejects answers that cannot stand for the turn: next to
// nothing, or mostly words the model was not given (a refusal, a comment, a
// continued story). The runner rejects answers that are not shorter.
func checkLLMAnswer(mode, source, known, answer string) error {
	leastLength, leastKnown := 0.2, 0.8
	if mode == "summary" {
		leastLength, leastKnown = 0.05, 0.4
	}
	if float64(len(answer)) < leastLength*float64(len(source)) {
		return errors.New("the model's answer is too short to stand for the turn")
	}
	given := map[string]bool{}
	for _, term := range lore.SearchTerms(known) {
		given[term] = true
	}
	terms := lore.SearchTerms(answer)
	found := 0
	for _, term := range terms {
		if given[term] {
			found++
		}
	}
	if len(terms) == 0 || float64(found) < leastKnown*float64(len(terms)) {
		return errors.New("the model's answer is not about the turn")
	}
	return nil
}
