package generation

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/storage"
)

const actionColumns = `id, idempotency_key, body_hash, type, payload_json, state, seq, job_id, outcome_json, created_at, updated_at, terminal_at, revision`

func isChatOwner(owner Owner) bool { return owner.Kind == OwnerChat }

func scanActionRow(sc storage.Row, owner Owner) (Action, error) {
	var (
		act         Action
		payloadJSON string
		outcomeJSON string
	)
	if err := sc.Scan(
		&act.ID, &act.IdempotencyKey, &act.BodyHash, &act.Type, &payloadJSON,
		&act.State, &act.Seq, &act.JobID, &outcomeJSON,
		&act.CreatedAt, &act.UpdatedAt, &act.TerminalAt, &act.Revision,
	); err != nil {
		return Action{}, err
	}
	act.Owner = owner
	act.PayloadJSON = append(json.RawMessage(nil), []byte(payloadJSON)...)
	payload := map[string]any{}
	if strings.TrimSpace(payloadJSON) != "" && strings.TrimSpace(payloadJSON) != "null" {
		if err := json.Unmarshal([]byte(payloadJSON), &payload); err != nil {
			return Action{}, apperr.Internal(err)
		}
		if payload == nil {
			payload = map[string]any{}
		}
	}
	act.Payload = payload
	outcome := map[string]any{}
	if strings.TrimSpace(outcomeJSON) != "" && strings.TrimSpace(outcomeJSON) != "null" {
		if err := json.Unmarshal([]byte(outcomeJSON), &outcome); err != nil {
			return Action{}, apperr.Internal(err)
		}
		if outcome == nil {
			outcome = map[string]any{}
		}
	}
	act.Outcome = outcome
	return act, nil
}

func marshalOutcomeJSON(outcome map[string]any) (string, error) {
	if outcome == nil {
		return "{}", nil
	}
	raw, err := json.Marshal(outcome)
	if err != nil {
		return "", apperr.Internal(err)
	}
	if string(raw) == "null" {
		return "{}", nil
	}
	return string(raw), nil
}

func getActionByIDTx(ctx context.Context, tx storage.Tx, owner Owner, id string) (*Action, error) {
	var (
		row storage.Row
	)
	if isChatOwner(owner) {
		row = tx.QueryRow(ctx, `SELECT `+actionColumns+` FROM chat_action WHERE id = ?`, id)
	} else {
		row = tx.QueryRow(ctx, `SELECT `+actionColumns+` FROM owner_action WHERE id = ? AND owner_kind = ? AND owner_id = ?`,
			id, string(owner.Kind), owner.ID)
	}
	act, err := scanActionRow(row, owner)
	if errors.Is(err, storage.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &act, nil
}

func getActionByIdempotencyTx(ctx context.Context, tx storage.Tx, owner Owner, key string) (*Action, error) {
	var row storage.Row
	if isChatOwner(owner) {
		row = tx.QueryRow(ctx, `SELECT `+actionColumns+` FROM chat_action WHERE idempotency_key = ?`, key)
	} else {
		row = tx.QueryRow(ctx, `SELECT `+actionColumns+` FROM owner_action WHERE owner_kind = ? AND owner_id = ? AND idempotency_key = ?`,
			string(owner.Kind), owner.ID, key)
	}
	act, err := scanActionRow(row, owner)
	if errors.Is(err, storage.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &act, nil
}

func listNonTerminalActionsTx(ctx context.Context, tx storage.Tx, owner Owner) ([]Action, error) {
	var rows storage.Rows
	var err error
	if isChatOwner(owner) {
		rows, err = tx.Query(ctx, `SELECT `+actionColumns+` FROM chat_action WHERE state IN ('queued','running') ORDER BY seq ASC, id ASC`)
	} else {
		rows, err = tx.Query(ctx, `SELECT `+actionColumns+` FROM owner_action WHERE owner_kind = ? AND owner_id = ? AND state IN ('queued','running') ORDER BY seq ASC, id ASC`,
			string(owner.Kind), owner.ID)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Action, 0)
	for rows.Next() {
		act, err := scanActionRow(rows, owner)
		if err != nil {
			return nil, err
		}
		out = append(out, act)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// headNonTerminalTx is the action a cancel without a name stops: the oldest
// live one, side lanes last because Stop means the reply.
func headNonTerminalTx(ctx context.Context, tx storage.Tx, owner Owner) (*Action, error) {
	var row storage.Row
	if isChatOwner(owner) {
		row = tx.QueryRow(ctx, `SELECT `+actionColumns+` FROM chat_action WHERE state IN ('queued','running')
			ORDER BY type IN ('speech', 'draft', 'music', 'reword', 'image', 'image.regenerate'), seq ASC, id ASC LIMIT 1`)
	} else {
		row = tx.QueryRow(ctx, `SELECT `+actionColumns+` FROM owner_action WHERE owner_kind = ? AND owner_id = ? AND state IN ('queued','running')
			ORDER BY type IN ('speech.preview', 'music.generate'), seq ASC, id ASC LIMIT 1`,
			string(owner.Kind), owner.ID)
	}
	act, err := scanActionRow(row, owner)
	if errors.Is(err, storage.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &act, nil
}

func maxSeqTx(ctx context.Context, tx storage.Tx, owner Owner) (int64, error) {
	var maxSeq int64
	var err error
	if isChatOwner(owner) {
		err = tx.QueryRow(ctx, `SELECT COALESCE(MAX(seq), 0) FROM chat_action`).Scan(&maxSeq)
	} else {
		err = tx.QueryRow(ctx, `SELECT COALESCE(MAX(seq), 0) FROM owner_action WHERE owner_kind = ? AND owner_id = ?`,
			string(owner.Kind), owner.ID).Scan(&maxSeq)
	}
	return maxSeq, err
}

func countNonTerminalActionsTx(ctx context.Context, tx storage.Tx, owner Owner) (int, error) {
	var n int
	var err error
	if isChatOwner(owner) {
		err = tx.QueryRow(ctx, `SELECT COUNT(*) FROM chat_action WHERE state IN ('queued','running')`).Scan(&n)
	} else {
		err = tx.QueryRow(ctx, `SELECT COUNT(*) FROM owner_action WHERE owner_kind = ? AND owner_id = ? AND state IN ('queued','running')`,
			string(owner.Kind), owner.ID).Scan(&n)
	}
	return n, err
}

func countAllOwnerActionsTx(ctx context.Context, tx storage.Tx) (int, error) {
	var n int
	err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM owner_action WHERE state IN ('queued','running')`).Scan(&n)
	return n, err
}

func pruneExpiredActionsTx(ctx context.Context, tx storage.Tx, owner Owner, now int64, retention time.Duration) error {
	cutoff := now - retention.Milliseconds()
	if isChatOwner(owner) {
		_, err := tx.Exec(ctx, `DELETE FROM chat_action WHERE state IN ('done','cancelled','error') AND terminal_at > 0 AND terminal_at < ?`, cutoff)
		return err
	}
	_, err := tx.Exec(ctx, `DELETE FROM owner_action WHERE owner_kind = ? AND owner_id = ? AND state IN ('done','cancelled','error') AND terminal_at > 0 AND terminal_at < ?`,
		string(owner.Kind), owner.ID, cutoff)
	return err
}

func insertActionTx(ctx context.Context, tx storage.Tx, owner Owner, act Action) error {
	payloadJSON := string(act.PayloadJSON)
	if strings.TrimSpace(payloadJSON) == "" {
		payloadJSON = "{}"
	}
	outcomeJSON, err := marshalOutcomeJSON(act.Outcome)
	if err != nil {
		return err
	}
	if isChatOwner(owner) {
		_, err = tx.Exec(ctx, `INSERT INTO chat_action (`+actionColumns+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			act.ID, act.IdempotencyKey, act.BodyHash, act.Type, payloadJSON,
			act.State, act.Seq, act.JobID, outcomeJSON,
			act.CreatedAt, act.UpdatedAt, act.TerminalAt, act.Revision)
		return err
	}
	_, err = tx.Exec(ctx, `INSERT INTO owner_action (id, owner_kind, owner_id, idempotency_key, body_hash, type, payload_json, state, seq, job_id, outcome_json, created_at, updated_at, terminal_at, revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		act.ID, string(owner.Kind), owner.ID, act.IdempotencyKey, act.BodyHash, act.Type, payloadJSON,
		act.State, act.Seq, act.JobID, outcomeJSON,
		act.CreatedAt, act.UpdatedAt, act.TerminalAt, act.Revision)
	return err
}

func markActionRunningTx(ctx context.Context, tx storage.Tx, owner Owner, id string, expectedRevision int64, jobID string, now int64) (bool, error) {
	if isChatOwner(owner) {
		return storage.ExecCAS(ctx, tx,
			`UPDATE chat_action SET state='running', job_id=?, updated_at=?, revision=revision+1 WHERE id=? AND state='queued' AND revision=?`,
			jobID, now, id, expectedRevision)
	}
	return storage.ExecCAS(ctx, tx,
		`UPDATE owner_action SET state='running', job_id=?, updated_at=?, revision=revision+1 WHERE id=? AND owner_kind=? AND owner_id=? AND state='queued' AND revision=?`,
		jobID, now, id, string(owner.Kind), owner.ID, expectedRevision)
}

func markActionTerminalTx(ctx context.Context, tx storage.Tx, owner Owner, id string, expectedRevision int64, state, outcomeJSON string, now int64) (bool, error) {
	if isChatOwner(owner) {
		return storage.ExecCAS(ctx, tx,
			`UPDATE chat_action SET state=?, outcome_json=?, terminal_at=?, updated_at=?, revision=revision+1 WHERE id=? AND state IN ('queued','running') AND revision=?`,
			state, outcomeJSON, now, now, id, expectedRevision)
	}
	return storage.ExecCAS(ctx, tx,
		`UPDATE owner_action SET state=?, outcome_json=?, terminal_at=?, updated_at=?, revision=revision+1 WHERE id=? AND owner_kind=? AND owner_id=? AND state IN ('queued','running') AND revision=?`,
		state, outcomeJSON, now, now, id, string(owner.Kind), owner.ID, expectedRevision)
}

// ownerWrite runs fn in a write transaction for owner. Chat owners acquire an
// existing chat session and release it before returning; profile owners use
// the profile database handle.
func (m *Manager) ownerWrite(ctx context.Context, owner Owner, fn func(tx storage.Tx) error) error {
	if isChatOwner(owner) {
		if m.chats == nil {
			return apperr.NotConfigured("chat store is not configured")
		}
		sess, err := m.chats.AcquireExisting(ctx, owner.ID)
		if err != nil {
			return err
		}
		defer sess.Release()
		return sess.DB.Write(ctx, fn)
	}
	if m.db == nil {
		return apperr.NotConfigured("profile database is not configured")
	}
	return m.db.Write(ctx, fn)
}

// ownerRead runs fn in a read transaction for owner, mirroring ownerWrite.
func (m *Manager) ownerRead(ctx context.Context, owner Owner, fn func(tx storage.Tx) error) error {
	if isChatOwner(owner) {
		if m.chats == nil {
			return apperr.NotConfigured("chat store is not configured")
		}
		sess, err := m.chats.AcquireExisting(ctx, owner.ID)
		if err != nil {
			return err
		}
		defer sess.Release()
		return sess.DB.Read(ctx, fn)
	}
	if m.db == nil {
		return apperr.NotConfigured("profile database is not configured")
	}
	return m.db.Read(ctx, fn)
}

// findIdempotentAction resolves a non-expired action matching key for replay
// before admission validation runs. It applies the same body-hash conflict
// and retention-window rules as the Submit write path without mutating state.
func (m *Manager) findIdempotentAction(ctx context.Context, owner Owner, key, hash string) (*Action, error) {
	cutoff := m.nowMs() - m.actionRetention.Milliseconds()
	var existing *Action
	err := m.ownerRead(ctx, owner, func(tx storage.Tx) error {
		act, err := getActionByIdempotencyTx(ctx, tx, owner, key)
		if err != nil {
			return err
		}
		if act == nil {
			return nil
		}
		if isTerminalActionState(act.State) && act.TerminalAt > 0 && act.TerminalAt < cutoff {
			return nil
		}
		existing = act
		return nil
	})
	if err != nil {
		return nil, err
	}
	if existing == nil {
		return nil, nil
	}
	if existing.BodyHash != hash {
		return nil, idempotencyConflictError(existing.ID)
	}
	return existing, nil
}

func (m *Manager) actionLive(id string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.actions[id]
	return ok && (rec.State == "queued" || rec.State == "running")
}

// chatReconcileLockWait bounds how long open-time chat action reconciliation
// waits for a locked chat database before skipping that chat.
const chatReconcileLockWait = 250 * time.Millisecond

// reconcileChatActionsOnOpen marks non-terminal chat_action rows from a prior
// process as terminal error job_lost for every registered chat with an
// existing chat database file. A chat that is missing, locked or cannot be
// opened is skipped; no single chat keeps the profile from opening. New runs this before serving.
func (m *Manager) reconcileChatActionsOnOpen(ctx context.Context) error {
	if m.chat == nil || m.chats == nil {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	chats, err := m.chat.List(ctx)
	if err != nil {
		return err
	}
	for _, c := range chats {
		if err := ctx.Err(); err != nil {
			return err
		}
		chatCtx, cancel := context.WithTimeout(ctx, chatReconcileLockWait)
		sess, aerr := m.chats.AcquireExisting(chatCtx, c.ID)
		if aerr != nil {
			cancel()
			if chat.Skip(c.ID, aerr) || errors.Is(aerr, context.DeadlineExceeded) ||
				errors.Is(chatCtx.Err(), context.DeadlineExceeded) {
				continue
			}
			if ctx.Err() != nil {
				return ctx.Err()
			}
			// One chat must not keep the whole profile from opening; its next use
			// clears its actions, or says what is wrong.
			slog.Error("generation: chat not opened at start", "chat", c.ID, "error", aerr)
			continue
		}
		now := m.nowMs()
		werr := sess.DB.Write(chatCtx, func(tx storage.Tx) error {
			_, err := tx.Exec(chatCtx,
				`UPDATE chat_action SET state='error', outcome_json='{"code":"job_lost"}', terminal_at=?, updated_at=?, revision=revision+1 WHERE state IN ('queued','running')`,
				now, now)
			return err
		})
		sess.Release()
		cancel()
		if werr != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			slog.Error("generation: unfinished actions of a chat not cleared at start", "chat", c.ID, "error", werr)
			continue
		}
		key := ownerKey(Owner{Kind: OwnerChat, ID: c.ID})
		m.mu.Lock()
		m.ownersReconciled[key] = true
		m.mu.Unlock()
	}
	return nil
}

// DeleteOwnerActionsTx deletes every durable profile-tier owner_action row for
// one character, universe, or guided owner inside tx. Generation remains the
// sole writer of owner_action; profile reset and entity delete hooks call this
// with their profile-tier transaction.
func (m *Manager) DeleteOwnerActionsTx(ctx context.Context, tx storage.Tx, ownerKind OwnerKind, ownerID string) error {
	if tx == nil {
		return apperr.Internal(errors.New("generation: profile transaction is required"))
	}
	if ctx == nil {
		ctx = context.Background()
	}
	switch ownerKind {
	case OwnerCharacter, OwnerUniverse, OwnerGuided:
	default:
		return apperr.Validation("invalid owner", "owner_action cleanup requires character, universe, or guided owner")
	}
	_, err := tx.Exec(ctx, `DELETE FROM owner_action WHERE owner_kind = ? AND owner_id = ?`, string(ownerKind), ownerID)
	return err
}

// DeleteAllOwnerActionsTx deletes every durable owner_action row inside tx
// (profile reset). Chat actions live in chat-tier databases and are removed
// with their chat file.
func (m *Manager) DeleteAllOwnerActionsTx(ctx context.Context, tx storage.Tx) error {
	if tx == nil {
		return apperr.Internal(errors.New("generation: profile transaction is required"))
	}
	if ctx == nil {
		ctx = context.Background()
	}
	_, err := tx.Exec(ctx, `DELETE FROM owner_action`)
	return err
}

// ensureOwnerReconciledLocked marks durable non-terminal actions from a prior
// process as terminal error job_lost. Caller must hold m.opMu.
func (m *Manager) ensureOwnerReconciledLocked(ctx context.Context, owner Owner) error {
	key := ownerKey(owner)
	m.mu.Lock()
	done := m.ownersReconciled[key]
	m.mu.Unlock()
	if done {
		return nil
	}
	remaining := 0
	err := m.ownerWrite(ctx, owner, func(tx storage.Tx) error {
		now := m.nowMs()
		rows, err := listNonTerminalActionsTx(ctx, tx, owner)
		if err != nil {
			return err
		}
		for _, row := range rows {
			if m.actionLive(row.ID) {
				remaining++
				continue
			}
			if _, err := markActionTerminalTx(ctx, tx, owner, row.ID, row.Revision, "error", `{"code":"job_lost"}`, now); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	m.mu.Lock()
	m.ownersReconciled[key] = true
	if isChatOwner(owner) {
		m.chatActive[key] = remaining
	}
	m.mu.Unlock()
	return nil
}

func (m *Manager) profileActiveCount(ctx context.Context) (int, error) {
	var n int
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT COUNT(*) FROM owner_action WHERE state IN ('queued','running')`).Scan(&n)
	})
	return n, err
}

func (m *Manager) chatActiveTotalExcluding(owner Owner) int {
	exclude := ownerKey(owner)
	m.mu.Lock()
	defer m.mu.Unlock()
	total := 0
	for k, v := range m.chatActive {
		if k == exclude {
			continue
		}
		total += v
	}
	return total
}

func (m *Manager) chatActiveTotal() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	total := 0
	for _, v := range m.chatActive {
		total += v
	}
	return total
}
