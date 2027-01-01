package chat

// Boundary and turn derivation is pure over rows ordered by (position, id). A
// boundary row is a role=user row or a greeting row (origin=greeting). Parent
// is the preceding boundary row id (empty for boundary rows or rows before any
// boundary); TurnOrdinal is the zero-based boundary index (rows before any
// boundary use 0).

func isBoundaryRow(r Row) bool {
	return r.Role == "user" || r.Origin == "greeting"
}

// IsBoundary reports whether a row opens a turn: a role=user row or a greeting
// row (origin=greeting).
func IsBoundary(r Row) bool { return isBoundaryRow(r) }

// StoryText is the text of a row as calls may know it: none for a message that
// is hidden from them.
func StoryText(r Row) string {
	if r.Meta.Hidden {
		return ""
	}
	return r.Text
}

// DeriveRows fills Parent and TurnOrdinal in place for rows ordered by
// (position, id) ascending.
func DeriveRows(rows []Row) { deriveRows(rows) }

// CurrentTail returns the rows after the last boundary row (the current
// turn's non-boundary tail). The input rows must be ordered ascending by
// (position, id). A returned tail never contains a user boundary.
func CurrentTail(rows []Row) []Row {
	lastBoundary := -1
	for i := range rows {
		if isBoundaryRow(rows[i]) {
			lastBoundary = i
		}
	}
	tail := rows[lastBoundary+1:]
	out := make([]Row, len(tail))
	copy(out, tail)
	return out
}

type deriveState struct {
	boundaryCount  int
	lastBoundaryID string
	currentOrdinal int
}

func newDeriveState(boundaryCount int, lastBoundaryID string) deriveState {
	st := deriveState{boundaryCount: boundaryCount, lastBoundaryID: lastBoundaryID}
	if boundaryCount > 0 {
		st.currentOrdinal = boundaryCount - 1
	}
	return st
}

func (st *deriveState) apply(row *Row) {
	if isBoundaryRow(*row) {
		row.Parent = ""
		row.TurnOrdinal = st.boundaryCount
		st.boundaryCount++
		st.lastBoundaryID = row.ID
		st.currentOrdinal = row.TurnOrdinal
		return
	}
	row.Parent = st.lastBoundaryID
	row.TurnOrdinal = st.currentOrdinal
}

func deriveRows(rows []Row) {
	st := newDeriveState(0, "")
	for i := range rows {
		st.apply(&rows[i])
	}
}

func deriveRowsWithContext(rows []Row, boundaryCountBefore int, lastBoundaryBefore string) {
	st := newDeriveState(boundaryCountBefore, lastBoundaryBefore)
	for i := range rows {
		st.apply(&rows[i])
	}
}

// rowOrderLess reports whether a precedes b in (position, id) order.
func rowOrderLess(aPos int64, aID string, bPos int64, bID string) bool {
	if aPos != bPos {
		return aPos < bPos
	}
	return aID < bID
}
