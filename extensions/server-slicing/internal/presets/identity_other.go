//go:build !linux && !darwin

package presets

import "io/fs"

// identity answers nothing more than the size and time tell on a system
// whose file information this module does not read.
func identity(fs.FileInfo) (uint64, int64) { return 0, 0 }
