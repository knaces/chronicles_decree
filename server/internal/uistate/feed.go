package uistate

import (
	"context"
	"errors"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/notify"
	"chronicles-decree/server/internal/storage"
)

// feedNextSeqTx reads the next feed sequence (1 when no sequence row exists).
func feedNextSeqTx(ctx context.Context, tx storage.Tx) (int64, error) {
	var next int64
	err := tx.QueryRow(ctx, `SELECT next_seq FROM ui_state_feed WHERE id = 1`).Scan(&next)
	if errors.Is(err, storage.ErrNoRows) {
		return 1, nil
	}
	if err != nil {
		return 0, err
	}
	if next < 1 {
		return 1, nil
	}
	return next, nil
}

func setFeedNextSeqTx(ctx context.Context, tx storage.Tx, next int64) error {
	_, err := tx.Exec(ctx,
		`INSERT INTO ui_state_feed (id, next_seq) VALUES (1, ?)
		 ON CONFLICT(id) DO UPDATE SET next_seq = excluded.next_seq`,
		next,
	)
	return err
}

// appendEventTx allocates the next sequence, inserts the event, advances the
// feed sequence, and prunes events beyond retention.
func (m *Manager) appendEventTx(ctx context.Context, tx storage.Tx, op, ui, namespace, key, scope string, revision, createdAt int64) (int64, error) {
	nextSeq, err := feedNextSeqTx(ctx, tx)
	if err != nil {
		return 0, err
	}
	seq := nextSeq
	if _, err := tx.Exec(ctx,
		`INSERT INTO ui_state_event (seq, op, ui, namespace, key, scope, revision, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		seq, op, ui, namespace, key, scope, revision, createdAt,
	); err != nil {
		return 0, err
	}
	if err := setFeedNextSeqTx(ctx, tx, seq+1); err != nil {
		return 0, err
	}
	if m.retention > 0 {
		threshold := seq - int64(m.retention)
		if _, err := tx.Exec(ctx, `DELETE FROM ui_state_event WHERE seq <= ?`, threshold); err != nil {
			return 0, err
		}
	}
	return seq, nil
}

type feedChunk struct {
	events  []Event
	reset   bool
	lastSeq int64
}

// readFeedChunk reads the retained feed from a snapshot: it returns a synthetic
// reset verdict for stale or future cursors, otherwise every retained event
// with seq > after in order.
func (m *Manager) readFeedChunk(ctx context.Context, after int64) (feedChunk, error) {
	var out feedChunk
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		nextSeq, err := feedNextSeqTx(ctx, tx)
		if err != nil {
			return err
		}
		lastSeq := nextSeq - 1
		out.lastSeq = lastSeq
		if after > lastSeq {
			out.reset = true
			return nil
		}
		var (
			oldest    int64
			oldestSet bool
		)
		var seq int64
		err = tx.QueryRow(ctx, `SELECT seq FROM ui_state_event ORDER BY seq ASC LIMIT 1`).Scan(&seq)
		if err == nil {
			oldest = seq
			oldestSet = true
		} else if !errors.Is(err, storage.ErrNoRows) {
			return err
		}
		if oldestSet {
			if after < oldest-1 {
				out.reset = true
				return nil
			}
		} else if after < lastSeq {
			out.reset = true
			return nil
		}
		rows, err := tx.Query(ctx,
			`SELECT seq, op, ui, namespace, key, scope, revision, created_at
			 FROM ui_state_event WHERE seq > ? ORDER BY seq ASC`,
			after,
		)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var ev Event
			if err := rows.Scan(&ev.Seq, &ev.Op, &ev.UI, &ev.Namespace, &ev.Key, &ev.Scope, &ev.Revision, &ev.CreatedAt); err != nil {
				return err
			}
			out.events = append(out.events, ev)
		}
		return rows.Err()
	})
	if err != nil {
		return feedChunk{}, err
	}
	return out, nil
}

// Feed replays retained events after cursor `after` and then streams new
// events until ctx is done. A stale or future cursor receives one synthetic
// reset event carrying the current last sequence, then continues streaming.
// Emission happens outside read transactions so callbacks may call back into
// the manager.
func (m *Manager) Feed(ctx context.Context, after int64, emit func(Event) error) error {
	if after < 0 {
		return apperr.Validation("invalid ui-state feed cursor", "after must not be negative")
	}
	if emit == nil {
		return apperr.Validation("invalid ui-state feed", "emit callback is required")
	}

	var bus <-chan notify.Event
	if m.notify != nil {
		ch, unsubscribe := m.notify.Subscribe(TopicChanged)
		defer unsubscribe()
		bus = ch
	}
	var (
		ticker *time.Ticker
		tick   <-chan time.Time
	)
	if m.pollInterval > 0 {
		ticker = time.NewTicker(m.pollInterval)
		defer ticker.Stop()
		tick = ticker.C
	}

	cursor := after
	for {
		// Capture the local change signal before querying so a commit cannot
		// slip between the query and the wait.
		wait := m.changeSignal()
		chunk, err := m.readFeedChunk(ctx, cursor)
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return apperr.Internal(err)
		}
		if chunk.reset {
			resetEvent := Event{Seq: chunk.lastSeq, Op: "reset", CreatedAt: m.nowMilli()}
			if err := emit(resetEvent); err != nil {
				return err
			}
			cursor = chunk.lastSeq
		} else {
			for _, ev := range chunk.events {
				if err := emit(ev); err != nil {
					return err
				}
				cursor = ev.Seq
			}
		}
		if ctx.Err() != nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return nil
		case <-wait:
		case <-tick:
		case _, ok := <-bus:
			if !ok {
				bus = nil
			}
		}
	}
}
