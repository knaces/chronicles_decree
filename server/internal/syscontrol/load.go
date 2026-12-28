package syscontrol

import (
	"runtime"
	"runtime/metrics"
)

// ServerLoad is what the server process uses. CPUMs only ever grows: two readings
// give the share of the CPUs used between them. The companion is a process of
// its own and not part of it.
type ServerLoad struct {
	CPUMs       int64 `json:"cpu_ms"`
	CPUs        int   `json:"cpus"`
	MemoryBytes int64 `json:"memory_bytes"`
	// DiskFreeBytes is the room left where the data folder is, 0 when unknown.
	DiskFreeBytes int64 `json:"disk_free_bytes"`
}

// memoryInUse is the memory the runtime holds and has not given back.
func memoryInUse() int64 {
	samples := []metrics.Sample{{Name: "/memory/classes/total:bytes"}, {Name: "/memory/classes/heap/released:bytes"}}
	metrics.Read(samples)
	return int64(samples[0].Value.Uint64() - samples[1].Value.Uint64())
}

// ReadLoad reads the current use; dataDir names the disk to report.
func ReadLoad(dataDir string) ServerLoad {
	return ServerLoad{CPUMs: cpuTime().Milliseconds(), CPUs: runtime.NumCPU(), MemoryBytes: memoryInUse(), DiskFreeBytes: diskFree(dataDir)}
}
