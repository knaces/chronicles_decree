package httpapi

import "chronicles-decree/server/internal/expression"

// ChatExpressionsResponse is GET /chats/{id}/expressions: the universe card
// (empty member_id) and each party member with a character sheet.
type ChatExpressionsResponse struct {
	Speakers []expression.Speaker `json:"speakers"`
	// Chosen are the pictures replies show by id instead of by a feeling.
	Chosen []expression.ChosenPicture `json:"chosen"`
}

func (h *handlers) chatExpressions(c *Call, _ NoRequest) (ChatExpressionsResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatExpressionsResponse{}, err
	}
	speakers, err := c.Space.Expressions.Speakers(c.Context, chatID)
	if err != nil {
		return ChatExpressionsResponse{}, err
	}
	chosen, err := c.Space.Expressions.Chosen(c.Context, chatID, speakers)
	return ChatExpressionsResponse{Speakers: speakers, Chosen: chosen}, err
}
