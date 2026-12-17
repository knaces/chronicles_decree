//go:build !windows

package companion

// processJob is a no-op outside Windows. The companion still stops through the
// graceful POST /shutdown path and the supervisor's kill fallback.
type processJob struct{}

func newProcessJob() (*processJob, error) { return &processJob{}, nil }

func (j *processJob) Assign(int) error { return nil }

func (j *processJob) Close() {}
