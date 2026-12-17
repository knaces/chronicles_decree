package scroll

import "chronicles-decree/server/internal/apperr"

// ValidatePromptbookPlacement validates the promptbook placement vocabulary:
// instruction blocks join the instruction stage, post blocks join the post
// instruction stage.
func ValidatePromptbookPlacement(placement string) error {
	switch placement {
	case "instruction", "post":
		return nil
	default:
		return apperr.Validation("invalid promptbook placement", "placement must be instruction|post")
	}
}
