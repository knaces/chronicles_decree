package music

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/autolimit"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/provider"
)

// Mood is a name the story may ask for, and how music for it sounds.
type Mood struct {
	Name  string `json:"name"`
	Sound string `json:"sound"`
}

// Making is how tracks are made, for a chat or (chat id "") for the profile.
type Making struct {
	ConnectionID string
	Moods        []Mood
	// Style is added to every prompt.
	Style string
	// Limit bounds what the story asks for; PerName counts the tracks of a mood.
	Limit autolimit.Limit
}

// always ends every prompt: what is wanted is never a song.
const always = "background music, instrumental"

// Prompt is what a music model is asked for: the mood, how it sounds, words of
// its own, and the user's style. No model writes it, which saves a call.
func (mk Making) Prompt(mood, words string) string {
	mood = strings.TrimSpace(mood)
	parts := []string{mood}
	for _, known := range mk.Moods {
		if norm(known.Name) == norm(mood) {
			parts = append(parts, known.Sound)
		}
	}
	out := []string{}
	for _, part := range append(parts, words, mk.Style, always) {
		if part = strings.Trim(part, " \t\r\n,."); part != "" {
			out = append(out, part)
		}
	}
	return strings.Join(out, ", ")
}

// moodWords parts what was asked for into the mood and the words after it.
func moodWords(play string) (mood, words string) {
	mood, words, _ = strings.Cut(play, ",")
	return strings.TrimSpace(mood), strings.TrimSpace(words)
}

// PromptFor returns the prompt of a mood, for the user to read and change.
func (m *Manager) PromptFor(ctx context.Context, mood, words string) (string, error) {
	making, err := m.deps.Making(ctx, "")
	return making.Prompt(mood, words), err
}

func (m *Manager) connection(ctx context.Context, owner generation.Owner, payload generation.MusicPayload) (Making, provider.ConnectionSnapshot, error) {
	chatID := ""
	if owner.Kind == generation.OwnerChat {
		chatID = owner.ID
	}
	making, err := m.deps.Making(ctx, chatID)
	if err != nil {
		return making, provider.ConnectionSnapshot{}, err
	}
	if payload.ConnectionID != "" {
		making.ConnectionID = payload.ConnectionID
	}
	if making.ConnectionID == "" {
		return making, provider.ConnectionSnapshot{}, apperr.NotConfigured("no connection for music is chosen")
	}
	conn, err := m.deps.ResolveConnection(ctx, making.ConnectionID)
	if err == nil {
		err = provider.CheckMusicConnection(conn)
	}
	return making, conn, err
}

// ConnectionHint gives the scheduler the connection a track is made with.
func (m *Manager) ConnectionHint(ctx context.Context, owner generation.Owner, payload map[string]any) (generation.AdmissionHint, error) {
	p, err := generation.DecodeMusicPayload(payload)
	if err != nil {
		return generation.AdmissionHint{}, err
	}
	_, conn, err := m.connection(ctx, owner, p)
	if err != nil {
		return generation.AdmissionHint{}, err
	}
	return generation.SnapshotHint(conn), nil
}

// ValidateAction rejects a track without a usable connection before it waits.
func (m *Manager) ValidateAction(ctx context.Context, owner generation.Owner, payload map[string]any) error {
	if _, err := m.ConnectionHint(ctx, owner, payload); err != nil {
		return err
	}
	if by, _ := payload["reply_row_id"].(string); by != "" {
		return nil // one nobody asked for ends with a note instead
	}
	return m.deps.Media.Room(ctx)
}

// Run implements generation.Executor: it makes one track and stores it where it
// was asked for: with the universe, the user's own music, or the chat.
func (m *Manager) Run(ctx context.Context, job *generation.JobHandle) (map[string]any, error) {
	payload, err := generation.DecodeMusicPayload(job.Payload())
	if err != nil {
		return nil, err
	}
	owner := job.Owner()
	making, conn, err := m.connection(ctx, owner, payload)
	if err != nil {
		return nil, err
	}
	if payload.ReplyRowID != "" {
		// Nobody asked for it by hand: the chat goes on without it.
		made, limit, err := m.deps.MadeToday(ctx, conn.ID)
		if err != nil {
			return nil, err
		}
		if limit > 0 && made >= limit {
			job.AddAttemptError("", "daily_maximum", fmt.Sprintf("No track: the connection's maximum of %d a day is reached", limit))
			return nil, nil
		}
	}
	if err := m.deps.Media.Room(ctx); err != nil {
		if e, ok := apperr.From(err); ok && e.Code == apperr.CodeMediaLimit && payload.ReplyRowID != "" {
			job.AddAttemptError("", string(e.Code), "No track: "+e.Message)
			return nil, nil
		}
		return nil, err
	}
	prompt := strings.TrimSpace(payload.Prompt)
	if prompt == "" {
		mood := ""
		if len(payload.Moods) > 0 {
			mood = payload.Moods[0]
		}
		prompt = making.Prompt(mood, payload.Words)
	}
	job.SetPhase("generating")
	var data []byte
	err = job.ProviderCall(ctx, conn.ProviderIdentityKey, func(ctx context.Context) error {
		var err error
		data, err = m.deps.Generate(ctx, provider.MusicRequest{
			ConnectionID: conn.ID, Prompt: prompt, Seconds: payload.Seconds,
			Tag: provider.CallTag{ChatID: job.ChatID(), JobID: job.ID(), Purpose: "music"},
		})
		return err
	})
	if err != nil {
		return nil, err
	}
	kind, id := string(owner.Kind), owner.ID
	if owner.Kind == generation.OwnerGuided {
		kind, id = media.KindProfile, media.OwnMusicID
	}
	name := strings.TrimSpace(payload.Name)
	if name == "" && len(payload.Moods) > 0 {
		name = payload.Moods[0]
	}
	tags := []string{}
	for _, mood := range payload.Moods {
		tags = append(tags, media.MoodPrefix+mood)
	}
	for _, category := range payload.Categories {
		tags = append(tags, media.CategoryPrefix+category)
	}
	asset, err := m.deps.Media.AddMadeTrack(ctx, kind, id, data, name, tags, media.Made{
		Prompt: prompt, Provider: strings.TrimSpace(conn.Protocol), Model: strings.TrimSpace(conn.Model), ChatID: job.ChatID(), ReplyRowID: payload.ReplyRowID,
	})
	if err != nil {
		return nil, err
	}
	job.EmitArtifact("track", asset)
	return map[string]any{"asset_id": asset.ID, "entity_kind": kind, "entity_id": id, "name": asset.Note}, nil
}

// Wanted is a mood the story asked for that has too few tracks.
type Wanted struct {
	Mood  string `json:"mood"`
	Words string `json:"words,omitempty"`
	// RowID is the reply that asked last.
	RowID string `json:"row_id"`
}

// beingMade returns how the chat's tracks are made and the moods of those that
// wait or are being made.
func (m *Manager) beingMade(ctx context.Context, chatID string) (Making, []string, error) {
	making, err := m.deps.Making(ctx, chatID)
	if err != nil {
		return making, nil, err
	}
	queued, err := m.deps.Queue.QueuedMusic(ctx, chatID)
	moods := []string{}
	for _, payload := range queued {
		moods = append(moods, payload.Moods...)
	}
	return making, moods, err
}

// wanted are the moods the story asked for with too few tracks, the last asked
// for first. A mood that is being made is not among them.
func wanted(rows []chat.Row, groups [][]Track, making Making, queued []string) []Wanted {
	var out []Wanted
	seen := map[string]bool{}
	for _, mood := range queued {
		seen[norm(mood)] = true
	}
	for _, row := range slices.Backward(rows) {
		if row.Meta.Music == nil {
			continue
		}
		mood, words := moodWords(row.Meta.Music.Play)
		name, ok := making.mood(mood)
		if !ok || seen[norm(name)] {
			continue
		}
		seen[norm(name)] = true
		have := 0
		for _, group := range groups {
			have += len(Find([][]Track{group}, name))
		}
		if making.Limit.AllowsName(have) {
			out = append(out, Wanted{Mood: name, Words: words, RowID: row.ID})
		}
	}
	return out
}

// mood finds a mood of the closed list, which keeps "uneasy" and "nervous" from
// becoming tracks beside "tense".
func (mk Making) mood(name string) (string, bool) {
	for _, known := range mk.Moods {
		if norm(known.Name) == norm(name) {
			return known.Name, true
		}
	}
	return "", false
}

// MakeWanted has a track made for the mood a reply just asked for. Without room
// nothing waits: the mood comes back, and the player offers it meanwhile. Where
// a track would hold up the replies, only the user has it made.
func (m *Manager) MakeWanted(ctx context.Context, chatID, replyRowID string) error {
	state, err := m.State(ctx, chatID)
	if err != nil || state.Mode != ModeCreate {
		return err
	}
	i := slices.IndexFunc(state.Wanted, func(want Wanted) bool { return want.RowID == replyRowID })
	if i < 0 {
		return nil
	}
	want := state.Wanted[i]
	making, conn, err := m.connection(ctx, generation.Owner{Kind: generation.OwnerChat, ID: chatID}, generation.MusicPayload{})
	if err != nil {
		if apperr.Is(err, apperr.CodeNotConfigured) {
			return nil // the player says so where the user looks for the track
		}
		return err
	}
	if during, err := m.deps.DuringChat(ctx, chatID, conn); err != nil || !during {
		return err
	}
	rows, err := m.deps.Chat.AllRows(ctx, chatID)
	if err != nil {
		return err
	}
	turns, now := madeTurns(chatID, rows, state.Tracks)
	for range state.Making {
		turns = append(turns, now)
	}
	if !making.Limit.Allows(turns, now) {
		return nil
	}
	_, err = m.deps.Queue.SubmitMusic(ctx, chatID,
		generation.MusicPayload{Moods: []string{want.Mood}, Words: want.Words, ReplyRowID: replyRowID},
		fmt.Sprintf("auto-music-%s-%s", replyRowID, norm(want.Mood)))
	return err
}

// madeTurns are the turns the tracks made in this chat were made in, and the
// turn it is now. A main reply begins a turn.
func madeTurns(chatID string, rows []chat.Row, tracks []Track) (made []int, now int) {
	at := func(when int64) (turn int) {
		for _, row := range rows {
			if chat.IsPrimaryReplyRow(row) && row.CreatedAt <= when {
				turn++
			}
		}
		return turn
	}
	for _, track := range tracks {
		if track.MadeIn == chatID {
			made = append(made, at(track.madeAt))
		}
	}
	for _, row := range rows {
		now = max(now, at(row.CreatedAt))
	}
	return made, now
}
