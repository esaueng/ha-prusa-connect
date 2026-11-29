//go:build unix

package sandbox

import (
	"errors"
	"os"
	"os/exec"
	"syscall"
	"time"
)

func group(command *exec.Cmd) {
	if command.SysProcAttr == nil {
		command.SysProcAttr = &syscall.SysProcAttr{}
	}

	command.SysProcAttr.Setpgid = true
	dieWithParent(command.SysProcAttr)
}

func stop(command *exec.Cmd) error {
	if command.Process == nil {
		return nil
	}

	// The group id is the pid of its leader, which the slicer is. A child the
	// slicer is forking as the signal arrives can be born after it, outside
	// its reach, so the group is signalled again once the fork has ended.
	group := command.Process.Pid

	for round := range stopRounds {
		err := syscall.Kill(-group, syscall.SIGKILL)

		switch {
		case errors.Is(err, syscall.ESRCH):
			return os.ErrProcessDone
		case err != nil:
			return err
		case round < stopRounds-1:
			time.Sleep(stopPause)
		}
	}

	return os.ErrProcessDone
}

// stopRounds and stopPause bound the signals stop sends: a group of a leader
// not yet reaped answers every one, so stop takes at most their product.
const (
	stopRounds = 3
	stopPause  = 50 * time.Millisecond
)

// Group is the process group a started command leads.
func Group(command *exec.Cmd) int {
	if command.Process == nil {
		return 0
	}

	return command.Process.Pid
}
