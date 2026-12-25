package httpapi

import "chronicles-decree/server/internal/expression"

// ChatExpressionsResponse is GET /chats/{id}/expressions: the universe card
// (empty member_id) and each party member with a character sheet.
type ChatExpressionsResponse struct {
	Speakers []expression.Speaker `json:"speakers"`
}

func (h *handlers) chatExpressions(c *Call, _ NoRequest) (ChatExpressionsResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatExpressionsResponse{}, err
	}
	speakers, err := c.Space.Expressions.Speakers(c.Context, chatID)
	return ChatExpressionsResponse{Speakers: speakers}, err
}
