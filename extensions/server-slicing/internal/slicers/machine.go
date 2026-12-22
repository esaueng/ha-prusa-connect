package slicers

import (
	"os"
	"slices"
)

// MachineBinaries are where a package manager or the PrusaSlicer installer
// puts the executable on each operating system. A Debian or Arch package
// writes /usr/bin/prusa-slicer. Each path is one only an administrator of the
// machine can write. /usr/local/bin is left out, because Debian gives a group
// the right to write there.
func MachineBinaries(goos string) []string {
	switch goos {
	case "linux":
		return []string{"/usr/bin/prusa-slicer"}
	case "darwin":
		return []string{
			"/Applications/Original Prusa Drivers/PrusaSlicer.app/Contents/MacOS/PrusaSlicer",
			"/Applications/PrusaSlicer.app/Contents/MacOS/PrusaSlicer",
		}
	case "windows":
		return []string{`C:\Program Files\Prusa3D\PrusaSlicer\prusa-slicer-console.exe`}
	default:
		return nil
	}
}

// machineBinaries are the files of MachineBinaries this machine has, without
// the ones the operator already named.
func (s *Service) machineBinaries() []string {
	var found []string

	for _, binary := range s.cfg.MachineBinaries {
		if slices.Contains(s.cfg.LocalBinaries, binary) {
			continue
		}

		if info, err := os.Stat(binary); err == nil && info.Mode().IsRegular() {
			found = append(found, binary)
		}
	}

	return found
}
