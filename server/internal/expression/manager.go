package expression

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/images"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/pictures"
)

// Speaker is one source of replies in a chat that has a gallery: the universe
// card (no member id) or a party member with a character sheet.
type Speaker struct {
	MemberID   string    `json:"member_id"`
	EntityKind string    `json:"entity_kind"`
	EntityID   string    `json:"entity_id"`
	Pictures   []Picture `json:"pictures"`
}

// Deps are the owners the manager reads; only Chat is written, through
// SetRowExpression.
type Deps struct {
	Chat  *chat.Manager
	Party *party.Manager
	Media *media.Manager
	// Galleries are those a reply can take a picture from by id or tag.
	Galleries func(ctx context.Context, chatID string) ([]pictures.Gallery, error)
	Settings  func(ctx context.Context, chatID string) (Settings, error)
	// ViewsPerPlace is how many pictures of one place the chat may make by
	// itself (0 = no limit).
	ViewsPerPlace func(ctx context.Context, chatID string) (int, error)
	// SceneInTheMaking finds a picture of a place that is not finished yet, or "".
	SceneInTheMaking func(ctx context.Context, chatID, place string) (string, error)
	// MakeScene has a background made for a place without a picture.
	MakeScene func(ctx context.Context, req images.SceneRequest) (commands.Result, error)
}

// Manager resolves speakers and stores the feeling of a reply.
type Manager struct{ deps Deps }

// NewManager builds a Manager.
func NewManager(deps Deps) *Manager { return &Manager{deps: deps} }

var _ commands.ExpressionExecutor = (*Manager)(nil)

// Settings are how the chat chooses and shows its expressions.
func (m *Manager) Settings(ctx context.Context, chatID string) (Settings, error) {
	return m.deps.Settings(ctx, chatID)
}

// Speakers lists the chat's speakers with their pictures. A speaker without
// any is listed with none.
func (m *Manager) Speakers(ctx context.Context, chatID string) ([]Speaker, error) {
	own, err := m.deps.Chat.GetSettings(ctx, chatID)
	if err != nil {
		return nil, err
	}
	roster, err := m.deps.Party.Get(ctx, chatID)
	if err != nil {
		return nil, err
	}
	out := []Speaker{}
	add := func(memberID, kind, id string) error {
		if id == "" {
			return nil
		}
		assets, err := m.deps.Media.List(ctx, kind, id)
		if apperr.Is(err, apperr.CodeNotFound) {
			return nil
		}
		if err != nil {
			return err
		}
		out = append(out, Speaker{MemberID: memberID, EntityKind: kind, EntityID: id, Pictures: Pictures(assets)})
		return nil
	}
	universeID, _ := own.Values[chat.SettingUniverseID].(string)
	if err := add("", "universe", strings.TrimSpace(universeID)); err != nil {
		return nil, err
	}
	for _, member := range roster.Members {
		if err := add(member.ID, "character", member.CharacterID); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// names returns the feelings the speaker of row can show.
func (m *Manager) names(ctx context.Context, chatID string, row chat.Row) ([]string, error) {
	memberID := ""
	if row.Origin == "party" {
		if memberID = row.MemberID; memberID == "" {
			return nil, nil
		}
	}
	speakers, err := m.Speakers(ctx, chatID)
	if err != nil {
		return nil, err
	}
	for _, speaker := range speakers {
		if speaker.MemberID == memberID {
			return Names(speaker.Pictures), nil
		}
	}
	return nil, nil
}

func (m *Manager) reply(ctx context.Context, chatID, rowID string) (chat.Row, error) {
	rows, err := m.deps.Chat.AllRows(ctx, chatID)
	if err != nil {
		return chat.Row{}, err
	}
	for _, row := range slices.Backward(rows) {
		if row.Role == "assistant" && (rowID == "" || row.ID == rowID) {
			return row, nil
		}
	}
	if rowID == "" {
		return chat.Row{}, apperr.NotFound("there is no reply yet that this could belong to")
	}
	return chat.Row{}, apperr.NotFound("reply not found")
}

// pictureID finds a picture for a reply by id or tags: the speaker's own first,
// then the card's.
func (m *Manager) pictureID(ctx context.Context, chatID string, row chat.Row, search string) (string, error) {
	galleries, err := m.deps.Galleries(ctx, chatID)
	if err != nil {
		return "", err
	}
	speaker := ""
	if row.Origin == "party" {
		roster, err := m.deps.Party.Get(ctx, chatID)
		if err != nil {
			return "", err
		}
		for _, member := range roster.Members {
			if member.ID != row.MemberID {
				continue
			}
			if at := slices.IndexFunc(galleries, func(g pictures.Gallery) bool { return g.Kind == "character" && g.ID == member.CharacterID }); at >= 0 {
				speaker = galleries[at].Name
			}
		}
	}
	_, ref, _ := pictures.FindRef(galleries, speaker, search)
	return ref, nil
}

// ChosenPicture is a picture that a reply shows by its id.
type ChosenPicture struct {
	Name string `json:"name"`
	pictures.Picture
}

// Chosen lists the pictures that replies of the chat show by id, not by the
// name of a feeling.
func (m *Manager) Chosen(ctx context.Context, chatID string, speakers []Speaker) ([]ChosenPicture, error) {
	rows, err := m.deps.Chat.AllRows(ctx, chatID)
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{"": true}
	for _, speaker := range speakers {
		for _, picture := range speaker.Pictures {
			seen[picture.Name] = true
		}
	}
	var names []string
	for _, row := range rows {
		if name := row.Meta.Expression; !seen[name] {
			seen[name] = true
			names = append(names, name)
		}
	}
	out := []ChosenPicture{}
	if len(names) == 0 {
		return out, nil
	}
	galleries, err := m.deps.Galleries(ctx, chatID)
	if err != nil {
		return nil, err
	}
	for _, name := range names {
		if found, ok := pictures.Find(galleries, "", name); ok {
			out = append(out, ChosenPicture{Name: name, Picture: found})
		}
	}
	return out, nil
}

// ExecuteExpression runs /expression.
func (m *Manager) ExecuteExpression(ctx context.Context, cmd commands.ExpressionCommand, inv commands.Invocation) (commands.Result, error) {
	chatID := inv.Meta.ChatID
	row, err := m.reply(ctx, chatID, cmd.RowID)
	if err != nil {
		return commands.Result{}, err
	}
	name := ""
	if !strings.EqualFold(cmd.Name, "none") {
		names, err := m.names(ctx, chatID, row)
		if err != nil {
			return commands.Result{}, err
		}
		if name = Name(cmd.Name); !slices.Contains(names, name) {
			if name, err = m.pictureID(ctx, chatID, row, cmd.Name); err != nil {
				return commands.Result{}, err
			}
		}
		if name == "" {
			detail := "no picture has this id or these tags"
			if len(names) > 0 {
				detail = "use none, a picture's id or tags, or one of: " + strings.Join(names, ", ")
			}
			return commands.Result{}, apperr.Validation(fmt.Sprintf("unknown expression %q", cmd.Name), detail)
		}
	}
	if err := m.deps.Chat.SetRowExpression(ctx, chatID, row.ID, name); err != nil {
		return commands.Result{}, err
	}
	return commands.Result{
		Kind: commands.ResultRowChange, Message: "expression set",
		Data: map[string]any{"row_id": row.ID, "expression": name},
	}, nil
}

// Follow chooses a feeling by keywords for a committed reply that has none.
func (m *Manager) Follow(ctx context.Context, chatID, rowID string) error {
	settings, err := m.deps.Settings(ctx, chatID)
	if err != nil || !settings.detects() {
		return err
	}
	row, err := m.reply(ctx, chatID, rowID)
	if err != nil || row.Meta.Expression != "" {
		return err
	}
	names, err := m.names(ctx, chatID, row)
	if err != nil {
		return err
	}
	name := Detect(row.Text, names, settings.Keywords)
	if name == "" {
		return nil
	}
	return m.deps.Chat.SetRowExpression(ctx, chatID, row.ID, name)
}
