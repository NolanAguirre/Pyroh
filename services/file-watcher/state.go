package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"golang.org/x/sys/unix"
)

func lockData(dir string) (*os.File, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	fd, err := unix.Open(dir, unix.O_DIRECTORY|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0)
	if err != nil {
		return nil, err
	}
	f := os.NewFile(uintptr(fd), dir)
	var stat unix.Stat_t
	if err = unix.Fstat(fd, &stat); err == nil && (stat.Uid != uint32(os.Geteuid()) || stat.Mode&0022 != 0) {
		err = errors.New("state directory must be owned by the service user and not writable by others")
	}
	if err == nil {
		err = unix.Flock(fd, unix.LOCK_EX|unix.LOCK_NB)
	}
	if err != nil {
		f.Close()
		return nil, fmt.Errorf("lock %s: %w", dir, err)
	}
	return f, nil
}

type snapshot struct {
	Watches []record `json:"watches"`
}

// Legacy snapshots stored the cwd mode privately and had no revision.
func (r *record) UnmarshalJSON(data []byte) error {
	var stored struct {
		watch
		DefaultCwd *bool `json:"defaultCwd"`
	}
	stored.Revision = 1
	if err := json.Unmarshal(data, &stored); err != nil {
		return err
	}
	if stored.Revision == 0 {
		return errors.New("watch revision must be positive")
	}
	if stored.DefaultCwd != nil {
		stored.CwdDefault = *stored.DefaultCwd
	}
	r.watch = stored.watch
	return nil
}

func load(path string) ([]record, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var state snapshot
	if err := json.Unmarshal(data, &state); err != nil {
		return nil, err
	}
	if state.Watches == nil {
		return nil, errors.New("missing watches in state")
	}
	seen := make(map[string]bool)
	for _, r := range state.Watches {
		if r.ID == "" || seen[r.ID] {
			return nil, errors.New("missing or duplicate watch id")
		}
		if err := r.validate(); err != nil {
			return nil, fmt.Errorf("invalid watch %s: %w", r.ID, err)
		}
		seen[r.ID] = true
	}
	return state.Watches, nil
}

func save(path string, watches []record) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".watches-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	err = json.NewEncoder(tmp).Encode(snapshot{watches})
	if err == nil {
		err = tmp.Sync()
	}
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}
