package party

import (
	"context"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/promptscope"
)

const (
	stageKindParty    = "party"
	stageKindUniverse = "universe"
)

// MemberStage returns the stage name for one party member.
func MemberStage(memberID string) string {
	return promptscope.StageParty(memberID)
}

// UniverseStage returns the stage name for one universe follow-up slot.
func UniverseStage(n int) string {
	return promptscope.StageUniverse(n)
}

// MainPosition returns the primary main stage position after a boundary.
func MainPosition(boundaryPosition int64) int64 {
	return chat.MainPositionAfter(boundaryPosition)
}

// MemberPosition returns the party slot position for a 1-based member
// sequence after the main stage.
func MemberPosition(mainPosition int64, seq int) int64 {
	return mainPosition + int64(seq)*chat.PositionGap
}

// UniverseReactionPosition returns the universe reaction slot position after
// the counted party stages. seq is 0-based. partyStageCount is the number of
// reserved party stages (len(PartyStageSlots)): individual N party stages
// place universe:1 at main+(N+1)*1000; grouped party (one party:group stage)
// places universe:1 at main+2000.
func UniverseReactionPosition(mainPosition int64, partyStageCount, seq int) int64 {
	if partyStageCount < 0 {
		partyStageCount = 0
	}
	if seq < 0 {
		seq = 0
	}
	return mainPosition + int64(partyStageCount+1+seq)*chat.PositionGap
}

// PartyStageSlots returns the party stages for the selected members. A grouped
// call uses one party:group slot; individual calls use one party:<id> slot per
// member in sequence order.
func PartyStageSlots(mainPosition int64, members []Member, grouped bool) []StageSlot {
	if len(members) == 0 {
		return []StageSlot{}
	}
	if grouped {
		return []StageSlot{{
			Stage:    StageGroup,
			Position: MemberPosition(mainPosition, 1),
			Kind:     stageKindParty,
		}}
	}
	slots := make([]StageSlot, 0, len(members))
	for i, m := range members {
		seq := i + 1
		slots = append(slots, StageSlot{
			Stage:    MemberStage(m.ID),
			Position: MemberPosition(mainPosition, seq),
			MemberID: m.ID,
			Kind:     stageKindParty,
		})
	}
	return slots
}

// UniverseStageSlots returns the universe reaction stages for grouped or
// individual universe reactions. partyStageCount must be
// len(PartyStageSlots(...)) so universe slots are contiguous after the party
// stages (no gaps or collisions). Other modes produce no stages.
func UniverseStageSlots(mainPosition int64, partyStageCount int, mode string, reacting []Member) []StageSlot {
	if len(reacting) == 0 {
		return []StageSlot{}
	}
	switch strings.TrimSpace(mode) {
	case UniverseReactionGrouped:
		return []StageSlot{{
			Stage:    UniverseStage(1),
			Position: UniverseReactionPosition(mainPosition, partyStageCount, 0),
			Kind:     stageKindUniverse,
		}}
	case UniverseReactionIndividual:
		slots := make([]StageSlot, 0, len(reacting))
		for i, m := range reacting {
			slots = append(slots, StageSlot{
				Stage:    UniverseStage(i + 1),
				Position: UniverseReactionPosition(mainPosition, partyStageCount, i),
				MemberID: m.ID,
				Kind:     stageKindUniverse,
			})
		}
		return slots
	default:
		return []StageSlot{}
	}
}

// StageReserver is the chat manager's shared stage reservation surface.
type StageReserver interface {
	ReserveStage(ctx context.Context, chatID, stage string, position int64) (chat.Stage, error)
	DropStage(ctx context.Context, chatID, stage string) error
}

// ReserveStageSlots validates stage names and reserves every slot through the
// chat manager's overlay/position allocator. It never allocates positions
// itself and creates no rows. Duplicate stage names reject with validation
// before any slot is reserved. On a reserve failure at slot i, previously
// reserved slots[0..i) are dropped in reverse order; the original reserve error
// is returned (drop errors never mask it).
func ReserveStageSlots(ctx context.Context, r StageReserver, chatID string, slots []StageSlot) ([]chat.Stage, error) {
	if len(slots) == 0 {
		return []chat.Stage{}, nil
	}
	if r == nil {
		return nil, apperr.NotConfigured("stage reserver is not configured")
	}
	seen := make(map[string]bool, len(slots))
	for _, slot := range slots {
		name := strings.TrimSpace(slot.Stage)
		if name == "" {
			return nil, apperr.Validation("invalid stage slots", "stage is required")
		}
		if seen[name] {
			return nil, apperr.Validation("invalid stage slots", "duplicate stage "+name)
		}
		seen[name] = true
	}
	out := make([]chat.Stage, 0, len(slots))
	for i, slot := range slots {
		st, err := r.ReserveStage(ctx, chatID, slot.Stage, slot.Position)
		if err != nil {
			for j := i - 1; j >= 0; j-- {
				_ = r.DropStage(ctx, chatID, slots[j].Stage)
			}
			return nil, err
		}
		out = append(out, st)
	}
	return out, nil
}
