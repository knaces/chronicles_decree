//go:build !windows

package safefs

import "os"

// SameOpenedFile reports whether the opened handle refers to the same file as
// the Lstat metadata (device/inode identity on Unix).
func SameOpenedFile(lstat, opened os.FileInfo) bool {
	return os.SameFile(lstat, opened)
}
