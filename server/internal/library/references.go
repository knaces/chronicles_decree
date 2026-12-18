package library

import (
	"context"

	"chronicles-decree/server/internal/storage"
)

// ReferenceCheck runs inside an entity delete transaction after the owning
// manager has verified the row/revision and before rows are removed. A
// non-nil error aborts the delete.
type ReferenceCheck func(ctx context.Context, tx storage.Tx) error

// DeleteReferencePreparer builds the inbound reference check for one entity
// id before the owning delete transaction starts (for example to acquire
// cross-tier chat sessions in lock order). The returned release function, when
// non-nil, must be called after the delete transaction completes or aborts.
type DeleteReferencePreparer func(ctx context.Context, id string) (check ReferenceCheck, release func(), err error)

// PrepareDeleteReferenceCheck invokes preparer when present and guarantees any
// release function is called if preparation fails.
func PrepareDeleteReferenceCheck(ctx context.Context, preparer DeleteReferencePreparer, id string) (ReferenceCheck, func(), error) {
	if preparer == nil {
		return nil, nil, nil
	}
	check, release, err := preparer(ctx, id)
	if err != nil {
		if release != nil {
			release()
		}
		return nil, nil, err
	}
	return check, release, nil
}
