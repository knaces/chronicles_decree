package music

import (
	"context"
	"slices"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/provider"
)

// Settings of a chat.
const (
	SettingMode       = "music.mode"
	SettingCategories = "music.categories"
	// SettingConnectionID makes tracks; the others bound those the story asks
	// for (autolimit.Limit).
	SettingConnectionID = "music.connection_id"
	SettingAutoMax      = "music.auto_max"
	SettingAutoTurns    = "music.auto_turns"
	SettingAutoRest     = "music.auto_rest"
	SettingPerMood      = "music.per_mood"
	// SettingPick is what the user chose by hand last (chat.Music).
	SettingPick = "music.pick"
)

// Settings are how a chat plays music.
type Settings struct {
	Mode string
	// Categories of the user's own tracks it plays from; none means all.
	Categories []string
	Pick       *chat.Music
}

// Playing is what the chat plays now.
type Playing struct {
	Play   string `json:"play"`
	At     int64  `json:"at"`
	ByHand bool   `json:"by_hand"`
	// TrackIDs are the tracks that fit; they take turns. None is silence.
	TrackIDs []string `json:"track_ids"`
}

// MusicState is what the player of one chat shows.
type MusicState struct {
	Mode       string   `json:"mode"`
	Categories []string `json:"categories"`
	Tracks     []Track  `json:"tracks"`
	Now        *Playing `json:"now,omitempty"`
	// Wanted are moods the story asked for that have too few tracks and are not
	// being made; Making those that are.
	Wanted []Wanted `json:"wanted"`
	Making []string `json:"making"`
}

// Deps are the owners the manager reads. It writes the tracks it makes and what
// a chat plays.
type Deps struct {
	Chat     *chat.Manager
	Media    *media.Manager
	Settings func(ctx context.Context, chatID string) (Settings, error)
	Clock    func() time.Time

	// Making is how tracks are made for a chat, or ("") for the profile.
	Making            func(ctx context.Context, chatID string) (Making, error)
	ResolveConnection func(ctx context.Context, id string) (provider.ConnectionSnapshot, error)
	Generate          func(ctx context.Context, req provider.MusicRequest) ([]byte, error)
	MadeToday         func(ctx context.Context, connectionID string) (made, limit int, err error)
	// DuringChat reports whether the connection makes tracks beside the replies.
	DuringChat func(ctx context.Context, chatID string, conn provider.ConnectionSnapshot) (bool, error)
	// Queue holds the track jobs of a chat.
	Queue Queue
}

// Queue is where a chat's tracks wait to be made.
type Queue interface {
	QueuedMusic(ctx context.Context, chatID string) ([]generation.MusicPayload, error)
	SubmitMusic(ctx context.Context, chatID string, payload generation.MusicPayload, key string) (commands.Result, error)
}

// SetQueue wires the queue, which is built after the manager.
func (m *Manager) SetQueue(queue Queue) { m.deps.Queue = queue }

// Manager decides what a chat plays.
type Manager struct{ deps Deps }

// NewManager builds a Manager.
func NewManager(deps Deps) *Manager { return &Manager{deps: deps} }

var _ commands.MusicExecutor = (*Manager)(nil)

// groups are the tracks of the chat's universe and those made in the chat, then
// the user's own.
func (m *Manager) groups(ctx context.Context, chatID string, settings Settings) ([][]Track, error) {
	own, err := m.deps.Chat.GetSettings(ctx, chatID)
	if err != nil {
		return nil, err
	}
	universeID, _ := own.Values[chat.SettingUniverseID].(string)
	card, err := m.tracks(ctx, "universe", strings.TrimSpace(universeID))
	if err != nil {
		return nil, err
	}
	made, err := m.tracks(ctx, media.KindChat, chatID)
	if err != nil {
		return nil, err
	}
	mine, err := m.tracks(ctx, media.KindProfile, media.OwnMusicID)
	if err != nil {
		return nil, err
	}
	kept := slices.DeleteFunc(slices.Clone(mine), func(track Track) bool { return track.MadeIn != chatID })
	mine = slices.DeleteFunc(mine, func(track Track) bool { return track.MadeIn == chatID })
	return [][]Track{slices.Concat(card, made, kept), inCategories(mine, settings.Categories)}, nil
}

func (m *Manager) tracks(ctx context.Context, kind, id string) ([]Track, error) {
	if id == "" {
		return nil, nil
	}
	assets, err := m.deps.Media.Tracks(ctx, kind, id)
	if apperr.Is(err, apperr.CodeNotFound) {
		return nil, nil // the card is gone, the chat is not
	}
	out := make([]Track, len(assets))
	for i, asset := range assets {
		out[i] = TrackOf(asset)
	}
	return out, err
}

// State returns the tracks a chat may play and what it plays now.
func (m *Manager) State(ctx context.Context, chatID string) (MusicState, error) {
	settings, err := m.deps.Settings(ctx, chatID)
	if err != nil {
		return MusicState{}, err
	}
	// First what is being made, then what exists: a track that is finished in
	// between is seen, and never paid for twice.
	making, queued, err := m.beingMade(ctx, chatID)
	if err != nil {
		return MusicState{}, err
	}
	groups, err := m.groups(ctx, chatID, settings)
	if err != nil {
		return MusicState{}, err
	}
	out := MusicState{Mode: settings.Mode, Categories: append([]string{}, settings.Categories...), Tracks: append([]Track{}, slices.Concat(groups...)...), Wanted: []Wanted{}, Making: []string{}}
	if settings.Mode == ModeOff {
		return out, nil
	}
	out.Making = append(out.Making, queued...)
	asked := settings.Pick
	byHand := asked != nil
	if storyChooses(settings.Mode) {
		rows, err := m.deps.Chat.AllRows(ctx, chatID)
		if err != nil {
			return MusicState{}, err
		}
		if story := storyMusic(rows, groups); story != nil && (asked == nil || story.At > asked.At) {
			asked, byHand = story, false
		}
		if settings.Mode == ModeCreate {
			out.Wanted = append(out.Wanted, wanted(rows, groups, making, queued)...)
		}
	}
	if asked == nil {
		return out, nil
	}
	now := Playing{Play: asked.Play, At: asked.At, ByHand: byHand, TrackIDs: []string{}}
	for _, track := range Find(groups, asked.Play) {
		now.TrackIDs = append(now.TrackIDs, track.ID)
	}
	out.Now = &now
	return out, nil
}

// Moods returns the moods the story may choose from, sorted, and what plays now.
// Both are empty while the story does not choose.
func (m *Manager) Moods(ctx context.Context, chatID string) (moods []string, now string, err error) {
	state, err := m.State(ctx, chatID)
	if err != nil || !storyChooses(state.Mode) {
		return nil, "", err
	}
	seen := map[string]bool{}
	if state.Mode == ModeCreate {
		making, err := m.deps.Making(ctx, chatID)
		if err != nil {
			return nil, "", err
		}
		for _, mood := range making.Moods {
			seen[norm(mood.Name)] = true
			moods = append(moods, mood.Name)
		}
	}
	for _, track := range state.Tracks {
		for _, mood := range track.Moods {
			if key := norm(mood); !seen[key] {
				seen[key] = true
				moods = append(moods, mood)
			}
		}
	}
	slices.SortFunc(moods, func(a, b string) int { return strings.Compare(norm(a), norm(b)) })
	if state.Now != nil {
		now = state.Now.Play
	}
	return moods, now, nil
}

// storyMusic is what the story asked for last: by a mark on a reply, or by the
// feeling of one when there is music for a mood of that name.
func storyMusic(rows []chat.Row, groups [][]Track) *chat.Music {
	for _, row := range slices.Backward(rows) {
		if row.Meta.Music != nil {
			return row.Meta.Music
		}
		if feeling := row.Meta.Expression; feeling != "" && chat.IsPrimaryReplyRow(row) && len(Find(groups, feeling)) > 0 {
			return &chat.Music{Play: feeling, At: row.CreatedAt}
		}
	}
	return nil
}

// ExecuteMusic handles /music. By hand it is the user's choice for the chat; from
// a rule it belongs to the reply, so it goes back with a swipe or a deleted turn,
// and it counts only while the story may choose.
func (m *Manager) ExecuteMusic(ctx context.Context, cmd commands.MusicCommand, inv commands.Invocation) (commands.Result, error) {
	chatID := inv.Meta.ChatID
	settings, err := m.deps.Settings(ctx, chatID)
	if err != nil {
		return commands.Result{}, err
	}
	byHand := inv.Meta.Context == commands.ContextComposer
	if !byHand && !storyChooses(settings.Mode) {
		return commands.Result{Kind: commands.ResultToast, Message: "the story does not choose the music here"}, nil
	}
	if strings.EqualFold(cmd.Play, None) {
		cmd.Play = None
	} else {
		groups, err := m.groups(ctx, chatID, settings)
		if err != nil {
			return commands.Result{}, err
		}
		making, err := m.deps.Making(ctx, chatID)
		if err != nil {
			return commands.Result{}, err
		}
		if ask, ok := strings.CutSuffix(strings.ToLower(cmd.Play), " new"); ok && byHand {
			mood, words := moodWords(ask)
			return m.deps.Queue.SubmitMusic(ctx, chatID, generation.MusicPayload{Moods: []string{mood}, Words: words}, "")
		}
		mood, _ := moodWords(cmd.Play)
		_, known := making.mood(mood)
		if len(Find(groups, cmd.Play)) == 0 && !(settings.Mode == ModeCreate && known && !byHand) {
			if byHand {
				return commands.Result{}, apperr.Validation("no track found", "no track has this mood, id or tag: "+cmd.Play)
			}
			return commands.Result{Kind: commands.ResultToast, Message: "no track has this mood"}, nil
		}
	}
	if byHand {
		// The client reads the settings again: the choice is one of them.
		return commands.Result{Kind: commands.ResultToast, Message: "Music chosen", Data: map[string]any{"settings": true}}, m.Pick(ctx, chatID, cmd.Play)
	}
	rowID, err := m.replyID(ctx, chatID, cmd.RowID)
	if err != nil {
		return commands.Result{}, err
	}
	return commands.Result{
		Kind: commands.ResultRowChange, Message: "music set",
		Data: map[string]any{"row_id": rowID, "music": cmd.Play},
	}, m.deps.Chat.SetRowMusic(ctx, chatID, rowID, cmd.Play)
}

func (m *Manager) replyID(ctx context.Context, chatID, rowID string) (string, error) {
	rows, err := m.deps.Chat.AllRows(ctx, chatID)
	if err != nil {
		return "", err
	}
	for _, row := range slices.Backward(rows) {
		if row.Role == "assistant" && (rowID == "" || row.ID == rowID) {
			return row.ID, nil
		}
	}
	return "", apperr.NotFound("reply not found")
}

// Pick keeps what the user chose by hand. Choosing switches music on.
func (m *Manager) Pick(ctx context.Context, chatID, play string) error {
	settings, err := m.deps.Settings(ctx, chatID)
	if err != nil {
		return err
	}
	patch := map[string]any{SettingPick: chat.Music{Play: play, At: m.deps.Clock().UnixMilli()}}
	if settings.Mode == ModeOff && play != None {
		patch[SettingMode] = ModeMe
	}
	for range 3 {
		var now chat.Settings
		if now, err = m.deps.Chat.GetSettings(ctx, chatID); err != nil {
			return err
		}
		if _, err = m.deps.Chat.PatchSettings(ctx, chatID, now.Revision, patch, nil); !apperr.Is(err, apperr.CodeConflict) {
			break // another change of the settings came in between: once more
		}
	}
	return err
}
