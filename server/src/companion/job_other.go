//go:build !windows

package companion

// processJob is a no-op outside Windows. The companion still stops on a
// graceful server shutdown through POST /shutdown, and the supervisor keeps a
// kill fallback for crashes.
type processJob struct{}

func newProcessJob() (*processJob, error) { return &processJob{}, nil }

func (j *processJob) Assign(int) error { return nil }

func (j *processJob) Close() {}
