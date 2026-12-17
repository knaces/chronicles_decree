//go:build windows

package companion

import (
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"
)

// processJob binds the companion to this process with KILL_ON_JOB_CLOSE so the
// child cannot outlive the server even when the server is terminated without
// running shutdown code.
type processJob struct {
	once   sync.Once
	handle windows.Handle
}

func newProcessJob() (*processJob, error) {
	handle, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return nil, err
	}
	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(
		handle,
		windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)),
		uint32(unsafe.Sizeof(info)),
	); err != nil {
		_ = windows.CloseHandle(handle)
		return nil, err
	}
	return &processJob{handle: handle}, nil
}

// Assign adds the launched process (and any process it spawns) to the job.
func (j *processJob) Assign(pid int) error {
	if j == nil {
		return nil
	}
	process, err := windows.OpenProcess(
		windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE,
		false,
		uint32(pid),
	)
	if err != nil {
		return err
	}
	defer func() { _ = windows.CloseHandle(process) }()
	return windows.AssignProcessToJobObject(j.handle, process)
}

func (j *processJob) Close() {
	if j == nil {
		return
	}
	j.once.Do(func() { _ = windows.CloseHandle(j.handle) })
}
