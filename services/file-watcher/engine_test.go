package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

func eventually(t *testing.T, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(4 * time.Second)
	for time.Now().Before(deadline) {
		if condition() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("condition not met within four seconds")
}

func read(path string) string {
	data, _ := os.ReadFile(path)
	return string(data)
}

func completed(e *engine, id string) bool {
	w, ok := e.get(id)
	return ok && !w.Running && w.LastExitCode != nil && *w.LastExitCode == 0 && w.LastError == ""
}

func TestLateFileDebounceAndAtomicSave(t *testing.T) {
	dir := t.TempDir()
	e := testEngine(t, dir)
	path := filepath.Join(dir, "input ; echo literal")
	out := filepath.Join(dir, "observed")
	w := create(t, e, body{
		"path": path, "program": "sh", "debounceMs": 75,
		"args": []string{"-c", `printf '%s %s %s %s\n' "$PWD" "$FILE_WATCHER_PATH" "$1" "$(cat "$1")" >> observed`, "command", "{file}"},
	})
	write(t, path+".bak", "wrong")
	write(t, filepath.Join(dir, "input"), "wrong")
	time.Sleep(175 * time.Millisecond)
	if got, _ := e.get(w.ID); got.LastRunAt != "" {
		t.Fatalf("unrelated file triggered run: %+v", got)
	}
	for i := 0; i < 8; i++ {
		write(t, path, "partial")
	}
	write(t, path, "first")
	prefix := dir + " " + path + " " + path + " "
	want := prefix + "first\n"
	eventually(t, func() bool { return completed(e, w.ID) && read(out) == want })
	for _, s := range []string{"second", "third"} {
		write(t, path+".tmp", s)
		if err := os.Rename(path+".tmp", path); err != nil {
			t.Fatal(err)
		}
		want += prefix + s + "\n"
		eventually(t, func() bool { return completed(e, w.ID) && read(out) == want })
	}
	time.Sleep(150 * time.Millisecond)
	if got := read(out); got != want {
		t.Fatalf("unexpected runs: %q", got)
	}
}

func TestCoalesceWhileRunning(t *testing.T) {
	dir := t.TempDir()
	e := testEngine(t, dir)
	path := filepath.Join(dir, "input")
	out := filepath.Join(dir, "starts")
	w := create(t, e, body{
		"path": path, "program": "/bin/sh", "debounceMs": 10,
		"args": []string{"-c", `echo start >> starts; while [ ! -e release ]; do sleep 0.02; done`},
	})
	write(t, path, "1")
	eventually(t, func() bool { return read(out) == "start\n" })
	var unchanged watch
	request(t, e, "PATCH", "/watches/"+w.ID, body{"args": w.Args, "cwd": ""}, 200, &unchanged, `"1"`)
	if !unchanged.Running || unchanged.Revision != 1 {
		t.Fatalf("no-op edit interrupted run: %+v", unchanged)
	}
	for i := 0; i < 6; i++ {
		write(t, path, "changed")
		time.Sleep(35 * time.Millisecond)
	}
	if got := read(out); got != "start\n" {
		t.Fatalf("overlapping commands: %q", got)
	}
	write(t, filepath.Join(dir, "release"), "")
	eventually(t, func() bool { return completed(e, w.ID) && read(out) == "start\nstart\n" })
	time.Sleep(100 * time.Millisecond)
	if got := read(out); got != "start\nstart\n" {
		t.Fatalf("too many runs: %q", got)
	}
	if got, _ := e.get(w.ID); got.Revision != 1 {
		t.Fatalf("run changed revision: %+v", got)
	}
}

func TestSubscriptionCleanup(t *testing.T) {
	dir := t.TempDir()
	e := testEngine(t, dir)
	path := filepath.Join(dir, "input")
	a := create(t, e, body{"path": path, "program": "true", "debounceMs": 200})
	b := create(t, e, body{"path": path, "program": "true", "debounceMs": 0})
	checkDirs := func(want int) {
		t.Helper()
		e.mu.Lock()
		defer e.mu.Unlock()
		if len(e.dirs) != want {
			t.Fatalf("got %d subscriptions, want %d", len(e.dirs), want)
		}
	}
	checkDirs(1)
	write(t, path, "initial")
	eventually(t, func() bool { return completed(e, b.ID) })
	moved := filepath.Join(t.TempDir(), "new")
	request(t, e, "PATCH", "/watches/"+a.ID, body{"path": moved, "debounceMs": 0}, 200, nil)
	checkDirs(2)
	request(t, e, "DELETE", "/watches/"+b.ID, nil, 200, nil)
	checkDirs(1)
	write(t, path, "ignore")
	time.Sleep(275 * time.Millisecond)
	if got, _ := e.get(a.ID); got.LastRunAt != "" {
		t.Fatal("old path or stale timer executed after edit")
	}
	write(t, moved, "new")
	eventually(t, func() bool { return completed(e, a.ID) })
	request(t, e, "PATCH", "/watches/"+a.ID, body{"enabled": false}, 200, nil)
	checkDirs(0)
	request(t, e, "PATCH", "/watches/"+a.ID, body{"enabled": true}, 200, nil)
	checkDirs(1)
	request(t, e, "DELETE", "/watches/"+a.ID, nil, 200, nil)
	checkDirs(0)
}

func TestBoundedExecutionAndCancellation(t *testing.T) {
	dir := t.TempDir()
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	c := config{Program: "sh", Cwd: dir, Args: []string{"-c", "sleep 30 & wait"}}
	if code, msg := execute(ctx, c); code != nil || msg != context.DeadlineExceeded.Error() {
		t.Fatalf("unexpected timeout: %v %q", code, msg)
	}
	c.Args = []string{"-c", "head -c 100000 /dev/zero >&2; exit 9"}
	if code, msg := execute(context.Background(), c); code == nil || *code != 9 || len(msg) != maxStderr {
		t.Fatalf("unexpected failure result: %v, %d bytes", code, len(msg))
	}
	c.Program = "missing-executable-harness-watcher-test"
	if code, msg := execute(context.Background(), c); code != nil || msg == "" {
		t.Fatalf("expected start error: %v, %s", code, msg)
	}
}

func TestCommandGroupCleanup(t *testing.T) {
	for _, tc := range []struct {
		name, script string
		timeout      bool
	}{
		{"inherited stderr", "sleep 30 & echo $$ $! > pids", false},
		{"closed stderr", "sleep 30 2>/dev/null & echo $$ $! > pids", false},
		{"timeout", "sleep 30 & echo $$ $! > pids; wait", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			limit := 3 * time.Second
			if tc.timeout {
				limit = 250 * time.Millisecond
			}
			ctx, cancel := context.WithTimeout(context.Background(), limit)
			defer cancel()
			code, msg := execute(ctx, config{Program: "sh", Cwd: dir, Args: []string{"-c", tc.script}})
			var leader, child int
			if _, err := fmt.Sscan(read(filepath.Join(dir, "pids")), &leader, &child); err != nil || leader <= 1 || child <= 1 {
				t.Fatalf("missing process IDs: %v (%s)", err, msg)
			}
			t.Cleanup(func() {
				if group, err := unix.Getpgid(child); err == nil && group == leader {
					unix.Kill(-leader, unix.SIGKILL)
				}
			})
			if tc.timeout {
				if code != nil || msg != context.DeadlineExceeded.Error() {
					t.Fatalf("unexpected timeout result: %v %q", code, msg)
				}
			} else if code == nil || *code != 0 || msg != "" {
				t.Fatalf("unexpected foreground result: %v %q", code, msg)
			}
			eventually(t, func() bool { return unix.Kill(-leader, 0) == unix.ESRCH })
		})
	}
}

func TestRunLimitAndDelete(t *testing.T) {
	dir := t.TempDir()
	e := testEngine(t, dir)
	path := filepath.Join(dir, "input")
	starts := filepath.Join(dir, "starts")
	for i := 0; i < maxConcurrent+1; i++ {
		create(t, e, body{"path": path, "program": "sh", "args": []string{"-c", "echo start >> starts; sleep 30"}, "debounceMs": 0})
	}
	write(t, path, "go")
	eventually(t, func() bool { return strings.Count(read(starts), "start") == maxConcurrent })
	e.mu.Lock()
	var id string
	for active := range e.active {
		id = active
		break
	}
	e.mu.Unlock()
	request(t, e, "DELETE", "/watches/"+id, nil, 200, nil)
	eventually(t, func() bool { return strings.Count(read(starts), "start") == maxConcurrent+1 })
}

func TestRestart(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "input")
	var id string
	t.Run("initial", func(t *testing.T) {
		e := testEngine(t, dir)
		w := create(t, e, body{"path": path, "program": "sh", "args": []string{"-c", "cat {file} >> result"}, "debounceMs": 20})
		id = w.ID
		write(t, path, "one")
		eventually(t, func() bool { return completed(e, id) })
	})
	e := testEngine(t, dir)
	if !completed(e, id) {
		t.Fatal("lost run status across restart")
	}
	result := filepath.Join(dir, "result")
	write(t, path, "two")
	eventually(t, func() bool { return read(result) == "onetwo" && completed(e, id) })
	stat, err := os.Stat(e.state)
	if err != nil || stat.Mode().Perm() != 0600 {
		t.Fatalf("expected private snapshot: %v, %v", stat, err)
	}
}

func TestLegacyRevisionAndCwdMode(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "file")
	write(t, filepath.Join(dir, "watches.json"), fmt.Sprintf(`{"watches":[
		{"id":"auto","path":%q,"program":"true","args":[],"cwd":%q,"defaultCwd":true},
		{"id":"fixed","path":%q,"program":"true","args":[],"cwd":%q,"defaultCwd":false}
	]}`, path, dir, path, dir))
	t.Run("legacy", func(t *testing.T) {
		e := testEngine(t, dir)
		for _, id := range []string{"auto", "fixed"} {
			var fields body
			request(t, e, "GET", "/watches/"+id, nil, 200, &fields)
			if fields["revision"] != float64(1) || fields["cwdDefault"] != (id == "auto") {
				t.Fatalf("bad legacy response: %+v", fields)
			}
		}
		var w watch
		request(t, e, "PATCH", "/watches/auto", body{"cwd": dir}, 200, &w, `"1"`)
		if w.CwdDefault || w.Cwd != dir || w.Revision != 2 {
			t.Fatalf("explicit cwd at same path: %+v", w)
		}
		request(t, e, "PATCH", "/watches/auto", body{"cwd": ""}, 200, &w, `"2"`)
		if !w.CwdDefault || w.Cwd != dir || w.Revision != 3 {
			t.Fatalf("reset cwd: %+v", w)
		}
	})
	e := testEngine(t, dir)
	other := t.TempDir()
	move := body{"path": filepath.Join(other, "new")}
	request(t, e, "PATCH", "/watches/auto", move, 412, nil, `"1"`)
	var w watch
	request(t, e, "PATCH", "/watches/auto", move, 200, &w, `"3"`)
	if w.Cwd != other || !w.CwdDefault || w.Revision != 4 {
		t.Fatalf("lost automatic cwd on restart: %+v", w)
	}
	request(t, e, "PATCH", "/watches/fixed", move, 200, &w, `"1"`)
	if w.Cwd != dir || w.CwdDefault || w.Revision != 2 {
		t.Fatalf("lost explicit cwd on restart: %+v", w)
	}
}
