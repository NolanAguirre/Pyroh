package main

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf8"
)

type config struct {
	Name       string   `json:"name,omitempty"`
	Path       string   `json:"path"`
	Program    string   `json:"program"`
	Args       []string `json:"args"`
	Cwd        string   `json:"cwd"`
	DebounceMs int      `json:"debounceMs"`
	Enabled    bool     `json:"enabled"`
}

type watch struct {
	config
	ID           string `json:"id"`
	Revision     uint64 `json:"revision"`
	CwdDefault   bool   `json:"cwdDefault"`
	Running      bool   `json:"running"`
	LastRunAt    string `json:"lastRunAt,omitempty"`
	LastExitCode *int   `json:"lastExitCode"`
	LastError    string `json:"lastError,omitempty"`
}

type record struct {
	watch
}

func newRecord() (record, error) {
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return record{}, err
	}
	return record{
		watch: watch{ID: hex.EncodeToString(id[:]), Revision: 1, CwdDefault: true, config: config{
			Args: []string{}, Enabled: true, DebounceMs: 500,
		}},
	}, nil
}

type patch map[string]json.RawMessage

func (r *record) apply(fields patch) error {
	if len(fields) == 0 {
		return errors.New("expected a nonempty JSON object")
	}
	for field, raw := range fields {
		var dest any
		switch field {
		case "name":
			dest = &r.Name
		case "path":
			dest = &r.Path
		case "program":
			dest = &r.Program
		case "args":
			// Decode into a new slice so a failed edit cannot mutate the original.
			var args []any
			if err := json.Unmarshal(raw, &args); err != nil || args == nil {
				return errors.New("args must be an array of strings")
			}
			r.Args = make([]string, len(args))
			for i, v := range args {
				s, ok := v.(string)
				if !ok {
					return errors.New("args must be an array of strings")
				}
				r.Args[i] = s
			}
			continue
		case "cwd":
			dest = &r.Cwd
		case "debounceMs":
			dest = &r.DebounceMs
		case "enabled":
			dest = &r.Enabled
		default:
			return fmt.Errorf("unknown field %q", field)
		}
		if bytes.Equal(raw, []byte("null")) || json.Unmarshal(raw, dest) != nil {
			return fmt.Errorf("invalid value for %s", field)
		}
		if field == "cwd" {
			r.CwdDefault = r.Cwd == ""
		}
	}
	if r.CwdDefault {
		r.Cwd = filepath.Dir(r.Path)
	}
	return r.validate()
}

func (r record) validate() error {
	if !filepath.IsAbs(r.Path) || r.Path == "/" || filepath.Clean(r.Path) != r.Path {
		return errors.New("path must be an absolute file path without redundant segments")
	}
	if strings.TrimSpace(r.Program) == "" || r.Program == "." || r.Program == ".." ||
		(strings.Contains(r.Program, "/") && !filepath.IsAbs(r.Program)) {
		return errors.New("program must be an executable name or absolute path")
	}
	if !filepath.IsAbs(r.Cwd) {
		return errors.New("cwd must be an absolute directory")
	}
	if r.DebounceMs < 0 || r.DebounceMs > 3600000 {
		return errors.New("debounceMs must be between 0 and 3600000")
	}
	if r.Args == nil || len(r.Args) > 1024 {
		return errors.New("args must contain at most 1024 strings")
	}
	for _, s := range r.fields() {
		if strings.ContainsRune(s, 0) || !utf8.ValidString(s) {
			return errors.New("strings must be valid UTF-8 without NUL")
		}
	}
	if data, err := json.Marshal(r.config); err != nil || len(data) > maxConfig {
		return errors.New("configuration too large")
	}
	return nil
}

const maxConfig = 64 << 10

func (c config) fields() []string {
	return append([]string{c.Name, c.Path, c.Program, c.Cwd, strconv.Itoa(c.DebounceMs), strconv.FormatBool(c.Enabled)}, c.Args...)
}

func (c config) checkPaths() error {
	for _, dir := range []string{filepath.Dir(c.Path), c.Cwd} {
		info, err := os.Stat(dir)
		if err != nil {
			return err
		}
		if !info.IsDir() {
			return fmt.Errorf("%q is not a directory", dir)
		}
	}
	info, err := os.Lstat(c.Path)
	if errors.Is(err, os.ErrNotExist) {
		return nil // The parent can be watched before the file exists.
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return errors.New("path must refer to a regular file")
	}
	return nil
}
