package httpapi

import (
	"errors"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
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

func (h *handlers) renameMember(c *Call, req PartyRenameRequest) (PartyResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return PartyResponse{}, err
	}
	memberID, err := chatParam(c, "memberID", "member id")
	if err != nil {
		return PartyResponse{}, err
	}
	m, err := partyManagerOf(c)
	if err != nil {
		return PartyResponse{}, err
	}
	p, err := m.Rename(c.Context, chatID, memberID, party.RenameInput{ExpectedRevision: req.ExpectedRevision, Name: req.Name, Tell: req.Tell})
	if err != nil {
		return PartyResponse{}, err
	}
	return PartyResponse{Party: partyDTO(p)}, nil
}

func (h *handlers) nextSpeaker(c *Call, req PartyNextRequest) (PartyNextResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return PartyNextResponse{}, err
	}
	m, err := partyManagerOf(c)
	if err != nil {
		return PartyNextResponse{}, err
	}
	chats, err := chatManagerOf(c)
	if err != nil {
		return PartyNextResponse{}, err
	}
	settings, err := chats.GetSettings(c.Context, chatID)
	if err != nil {
		return PartyNextResponse{}, err
	}
	if !chat.IsPartyChat(settings.Values) {
		return PartyNextResponse{}, apperr.Validation("only a party chat picks its next speaker", "chat")
	}
	rows, err := chats.AllRows(c.Context, chatID)
	if err != nil {
		return PartyNextResponse{}, err
	}
	values, err := chats.WithSettingDefaults(c.Context, settings.Values)
	if err != nil {
		return PartyNextResponse{}, err
	}
	next, err := m.Next(c.Context, chatID, values, rows, req.Passed)
	if err != nil {
		return PartyNextResponse{}, err
	}
	line := make([]PartyCandidateResponse, 0, len(next.Line))
	for _, one := range next.Line {
		line = append(line, PartyCandidateResponse{MemberID: one.MemberID, Reason: one.Reason, Waited: one.Waited})
	}
	return PartyNextResponse{AfterRowID: next.AfterRowID, MemberID: next.MemberID, Name: next.Name, Line: line}, nil
}
