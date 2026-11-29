package presets

import (
	"io/fs"
	"syscall"
)

// identity answers a file's inode and the time its inode last changed.
func identity(info fs.FileInfo) (uint64, int64) {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return 0, 0
	}

	return stat.Ino, stat.Ctimespec.Nano()
}
