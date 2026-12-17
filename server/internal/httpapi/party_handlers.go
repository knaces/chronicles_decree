package httpapi

import (
	"errors"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/party"
)

func partyManagerOf(c *Call) (*party.Manager, error) {
	if c.Space == nil || c.Space.Party == nil {
		return nil, apperr.Internal(errors.New("httpapi: party manager is not available"))
	}
	return c.Space.Party, nil
}

func (h *handlers) getParty(c *Call, _ NoRequest) (PartyResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return PartyResponse{}, err
	}
	m, err := partyManagerOf(c)
	if err != nil {
		return PartyResponse{}, err
	}
	p, err := m.Get(c.Context, chatID)
	if err != nil {
		return PartyResponse{}, err
	}
	return PartyResponse{Party: partyDTO(p)}, nil
}

func (h *handlers) putParty(c *Call, req PartyPutRequest) (PartyResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return PartyResponse{}, err
	}
	m, err := partyManagerOf(c)
	if err != nil {
		return PartyResponse{}, err
	}
	p, err := m.Put(c.Context, chatID, partyPutInput(req))
	if err != nil {
		return PartyResponse{}, err
	}
	return PartyResponse{Party: partyDTO(p)}, nil
}
