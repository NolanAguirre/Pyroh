package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/unix"
)

const maxStderr = 4096

type errorOutput struct {
	buf bytes.Buffer
}

// Drain stderr even when the retained prefix is full.
func (b *errorOutput) Write(p []byte) (int, error) {
	b.buf.Write(p[:min(len(p), maxStderr-b.buf.Len())])
	return len(p), nil
}

func runGroup(cmd *exec.Cmd) error {
	cmd.SysProcAttr = &unix.SysProcAttr{Setpgid: true}
	cmd.Cancel = sync.OnceValue(func() error {
		err := unix.Kill(-cmd.Process.Pid, unix.SIGKILL)
		if errors.Is(err, unix.ESRCH) {
			return os.ErrProcessDone
		}
		return err
	})
	cmd.WaitDelay = time.Second
	if err := cmd.Start(); err != nil {
		return err
	}

	// Observe exit before Wait drains stderr, which a child may still hold.
	// WNOWAIT reserves the leader PID until the group has been signalled.
	var info unix.Siginfo
	var err error
	for {
		err = unix.Waitid(unix.P_PID, cmd.Process.Pid, &info, unix.WEXITED|unix.WNOWAIT, nil)
		if err != unix.EINTR {
			break
		}
	}
	if err != unix.ECHILD {
		if killErr := cmd.Cancel(); killErr != nil && killErr != os.ErrProcessDone {
			err = errors.Join(err, killErr)
		}
	}
	return errors.Join(cmd.Wait(), err)
}

func execute(ctx context.Context, c config) (*int, string) {
	args := make([]string, len(c.Args))
	for i, arg := range c.Args {
		args[i] = strings.ReplaceAll(arg, "{file}", c.Path)
	}
	cmd := exec.CommandContext(ctx, c.Program, args...)
	cmd.Dir = c.Cwd
	cmd.Env = append(cmd.Environ(), "FILE_WATCHER_PATH="+c.Path)
	var stderr errorOutput
	cmd.Stderr = &stderr
	err := runGroup(cmd)
	var code *int
	if cmd.ProcessState != nil && cmd.ProcessState.Exited() {
		status := cmd.ProcessState.ExitCode()
		code = &status
	}
	if ctx.Err() != nil {
		return code, ctx.Err().Error()
	}
	if err != nil {
		message := err.Error()
		if details := strings.TrimSpace(stderr.buf.String()); details != "" {
			message += ": " + details
		}
		return code, strings.ToValidUTF8(message[:min(len(message), maxStderr)], "?")
	}
	return code, ""
}
