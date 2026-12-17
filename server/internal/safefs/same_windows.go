//go:build windows

package safefs

import "os"

// SameOpenedFile reports whether the opened handle matches the Lstat metadata.
// Windows reuses file creation timestamps (tunneling) after delete/recreate,
// so the comparison also requires unchanged modification time and size.
func SameOpenedFile(lstat, opened os.FileInfo) bool {
	if lstat == nil || opened == nil {
		return false
	}
	return os.SameFile(lstat, opened) &&
		lstat.ModTime().Equal(opened.ModTime()) &&
		lstat.Size() == opened.Size()
}
