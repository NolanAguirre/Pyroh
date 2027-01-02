package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"golang.org/x/sys/unix"
)

func testEngine(t *testing.T, dir string) *engine {
	t.Helper()
	e, err := openEngine(filepath.Join(dir, "watches.json"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(e.close)
	return e
}

func request(t *testing.T, e *engine, method, path string, input any, status int, out any, ifMatch ...string) {
	t.Helper()
	data, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(method, path, bytes.NewReader(data))
	for _, value := range ifMatch {
		req.Header.Add("If-Match", value)
	}
	w := httptest.NewRecorder()
	e.handler().ServeHTTP(w, req)
	if w.Code != status {
		t.Fatalf("%s %s: expected %d, got %d: %s", method, path, status, w.Code, w.Body)
	}
	if status >= 400 {
		var failure struct{ Error string }
		if err := json.Unmarshal(w.Body.Bytes(), &failure); err != nil || failure.Error == "" {
			t.Fatalf("invalid error: %s", w.Body)
		}
	} else if out != nil {
		if err := json.Unmarshal(w.Body.Bytes(), out); err != nil {
			t.Fatal(err)
		}
	}
}

type body = map[string]any

func create(t *testing.T, e *engine, input body) watch {
	t.Helper()
	var w watch
	request(t, e, "POST", "/watches", input, 201, &w)
	return w
}

func write(t *testing.T, path, text string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestCRUD(t *testing.T) {
	dir := t.TempDir()
	e := testEngine(t, dir)
	path := filepath.Join(dir, "example")
	first := create(t, e, body{"name": "job 1", "path": path, "program": "true"})
	if first.ID == "" || first.Revision != 1 || !first.CwdDefault || !first.Enabled || first.DebounceMs != 500 || first.Args == nil ||
		first.Running || first.Cwd != dir || first.LastRunAt != "" {
		t.Fatalf("bad defaults: %+v", first)
	}
	second := create(t, e, body{"path": path, "program": "true", "args": []string{"job 2"}})
	create(t, e, body{"path": path, "program": "true", "enabled": false})
	var p page[watch]
	request(t, e, "GET", "/watches?grep=%5Ejob&limit=1", nil, 200, &p)
	if len(p.Items) != 1 || !reflect.DeepEqual(p.Items[0], first) || p.Next == nil || *p.Next != 1 {
		t.Fatalf("bad page: %+v", p)
	}
	request(t, e, "GET", "/watches?grep=%5Ejob&offset=1&limit=1", nil, 200, &p)
	if len(p.Items) != 1 || p.Items[0].ID != second.ID || p.Next != nil {
		t.Fatalf("bad final page: %+v", p)
	}
	target := "/watches/" + first.ID
	var w watch
	request(t, e, "GET", target, nil, 200, &w)
	if !reflect.DeepEqual(w, first) {
		t.Fatalf("bad get: %+v", w)
	}
	other := t.TempDir()
	request(t, e, "PATCH", target, body{"path": filepath.Join(other, "next"), "enabled": false, "debounceMs": 0}, 200, &w)
	if w.Revision != 2 || !w.CwdDefault || w.Enabled || w.DebounceMs != 0 || w.Cwd != other || w.Program != "true" || w.Name != first.Name {
		t.Fatalf("bad edit: %+v", w)
	}
	request(t, e, "PATCH", target, body{"cwd": dir}, 200, &w)
	if w.Revision != 3 || w.CwdDefault || w.Cwd != dir {
		t.Fatalf("bad explicit cwd: %s", w.Cwd)
	}
	request(t, e, "DELETE", target, nil, 200, nil)
	request(t, e, "GET", target, nil, 404, nil)
	request(t, e, "PATCH", target, body{"name": "new"}, 404, nil)
	request(t, e, "DELETE", target, nil, 404, nil)
	request(t, e, "GET", target+"/grep?q=x", nil, 404, nil)
	request(t, e, "PUT", "/watches", nil, 405, nil)
	request(t, e, "GET", "/unknown", nil, 404, nil)
}

func TestConditionalRequests(t *testing.T) {
	dir := t.TempDir()
	e := testEngine(t, dir)
	w := create(t, e, body{"path": filepath.Join(dir, "old"), "program": "true", "enabled": false})
	target := "/watches/" + w.ID
	newPath := filepath.Join(dir, "new")
	write(t, newPath, "new contents")
	var edited watch
	request(t, e, "PATCH", target, body{"path": newPath}, 200, &edited, `"1"`)
	if edited.Path != newPath || edited.Revision != 2 {
		t.Fatalf("unexpected edit: %+v", edited)
	}
	for _, op := range []struct {
		method, path string
		input        any
	}{
		{"PATCH", target, body{"name": "stale"}},
		{"DELETE", target, nil},
		{"GET", target + "/grep?q=.", nil},
	} {
		request(t, e, op.method, op.path, op.input, 412, nil, `"1"`)
		for _, bad := range []string{"", "*", "2", `W/"2"`, `"0"`, `"02"`, `"-1"`, `"2", "1"`, `"18446744073709551616"`} {
			request(t, e, op.method, op.path, op.input, 400, nil, bad)
		}
		request(t, e, op.method, op.path, op.input, 400, nil, `"2"`, `"2"`)
	}
	if got, ok := e.get(w.ID); !ok || !reflect.DeepEqual(got, edited) {
		t.Fatalf("failed preconditions changed watch: %+v", got)
	}
	var matches page[match]
	request(t, e, "GET", target+"/grep?q=.", nil, 200, &matches, `"2"`)
	if !reflect.DeepEqual(matches.Items, []match{{1, "new contents"}}) {
		t.Fatalf("unexpected matches: %+v", matches)
	}
	request(t, e, "DELETE", target, nil, 200, nil, `"2"`)
	request(t, e, "GET", target, nil, 404, nil)
}

func TestConcurrentConditionalEdits(t *testing.T) {
	dir := t.TempDir()
	e := testEngine(t, dir)
	w := create(t, e, body{"path": filepath.Join(dir, "file"), "program": "true"})
	start := make(chan struct{})
	results := make(chan int, 2)
	for _, input := range []string{`{"name":"a"}`, `{"name":"b"}`} {
		go func() {
			req := httptest.NewRequest("PATCH", "/watches/"+w.ID, strings.NewReader(input))
			req.Header.Set("If-Match", `"1"`)
			res := httptest.NewRecorder()
			<-start
			e.handler().ServeHTTP(res, req)
			results <- res.Code
		}()
	}
	close(start)
	a, b := <-results, <-results
	if !(a == 200 && b == 412 || a == 412 && b == 200) {
		t.Fatalf("expected one successful edit, got %d and %d", a, b)
	}
}

func TestValidationAndRollback(t *testing.T) {
	dir := t.TempDir()
	e := testEngine(t, dir)
	w := create(t, e, body{"path": filepath.Join(dir, "file"), "program": "true", "args": []string{"original"}})
	target := "/watches/" + w.ID
	for _, invalid := range []body{
		{}, {"id": "test"}, {"revision": 2}, {"cwdDefault": false}, {"path": "file"}, {"path": dir}, {"program": " "}, {"program": "./a"},
		{"program": "a\x00"}, {"enabled": nil}, {"enabled": 1}, {"args": []any{nil}},
		{"args": []any{"new", 2}}, {"args": nil}, {"args": "abc"}, {"cwd": "relative"},
		{"debounceMs": -1}, {"debounceMs": 3600001}, {"debounceMs": 1.5}, {"path": e.state},
	} {
		request(t, e, "PATCH", target, invalid, 400, nil)
	}
	request(t, e, "POST", "/watches", body{"name": strings.Repeat("x", maxConfig)}, 413, nil)
	request(t, e, "POST", "/watches", body{"program": "true"}, 400, nil)
	request(t, e, "POST", "/watches", body{"path": w.Path}, 400, nil)
	for _, bad := range []string{"?offset=-1", "?limit=0", "?limit=a", "?grep=%5B"} {
		request(t, e, "GET", "/watches"+bad, nil, 400, nil)
	}
	e.mu.Lock()
	e.state = filepath.Join(dir, "missing", "data")
	e.mu.Unlock()
	request(t, e, "PATCH", target, body{"args": []string{"changed"}}, 500, nil)
	request(t, e, "DELETE", target, nil, 500, nil)
	got, ok := e.get(w.ID)
	if !ok || !reflect.DeepEqual(w, got) {
		t.Fatalf("watch changed after failure: %+v", got)
	}
}

func TestGrep(t *testing.T) {
	dir := t.TempDir()
	e := testEngine(t, dir)
	path := filepath.Join(dir, "example")
	w := create(t, e, body{"path": path, "program": "true", "enabled": false})
	target := "/watches/" + w.ID + "/grep"
	request(t, e, http.MethodGet, target+"?q=.", nil, 404, nil)
	write(t, path, "one\na b\na c\nother\na d")
	var p page[match]
	request(t, e, "GET", target+"?q=%5Ea&limit=2", nil, 200, &p)
	if !reflect.DeepEqual(p.Items, []match{{2, "a b"}, {3, "a c"}}) || p.Next == nil || *p.Next != 2 {
		t.Fatalf("bad matches: %+v", p)
	}
	request(t, e, "GET", target+"?q=%5Ea&limit=2&offset=2", nil, 200, &p)
	if !reflect.DeepEqual(p.Items, []match{{5, "a d"}}) || p.Next != nil {
		t.Fatalf("bad final match: %+v", p)
	}
	request(t, e, "GET", target+"?q=%5B", nil, 400, nil)
	request(t, e, "GET", target, nil, 400, nil)
	write(t, path, strings.Repeat("x", maxLine+10))
	request(t, e, "GET", target+"?q=x", nil, 422, nil)
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := unix.Mkfifo(path, 0600); err != nil {
		t.Fatal(err)
	}
	request(t, e, "GET", target+"?q=x", nil, 422, nil)
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(e.state, path); err != nil {
		t.Fatal(err)
	}
	request(t, e, "GET", target+"?q=x", nil, 422, nil)
}
