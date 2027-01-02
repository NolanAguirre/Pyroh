package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

func respond(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(value)
}

func fail(w http.ResponseWriter, status int, err error) {
	respond(w, status, map[string]string{"error": err.Error()})
}

func (e *engine) handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/health":
			if r.Method == http.MethodGet {
				respond(w, http.StatusOK, map[string]bool{"ok": true})
				return
			}
		case "/watches":
			switch r.Method {
			case http.MethodGet:
				e.search(w, r, "")
				return
			case http.MethodPost:
				e.mutate(w, r, "")
				return
			}
		default:
			tail, ok := strings.CutPrefix(r.URL.Path, "/watches/")
			id, rest, more := strings.Cut(tail, "/")
			if !ok || id == "" || (more && rest != "grep") {
				fail(w, http.StatusNotFound, errMissing)
				return
			}
			if more {
				if r.Method == http.MethodGet {
					e.search(w, r, id)
					return
				}
			} else {
				switch r.Method {
				case http.MethodGet:
					item, found := e.get(id)
					if !found {
						fail(w, http.StatusNotFound, errMissing)
						return
					}
					respond(w, http.StatusOK, item)
					return
				case http.MethodPatch, http.MethodDelete:
					e.mutate(w, r, id)
					return
				}
			}
		}
		fail(w, http.StatusMethodNotAllowed, errors.New("method not allowed"))
	})
}

// Zero denotes an unconditional request. Accept exactly one strong, quoted revision.
func parseIfMatch(h http.Header) (uint64, error) {
	values := h.Values("If-Match")
	if len(values) == 0 {
		return 0, nil
	}
	v := values[0]
	if len(values) == 1 && len(v) >= 3 && v[0] == '"' && v[len(v)-1] == '"' && v[1] != '0' {
		if n, err := strconv.ParseUint(v[1:len(v)-1], 10, 64); err == nil {
			return n, nil
		}
	}
	return 0, errors.New("If-Match must be a quoted positive watch revision")
}

func (e *engine) mutate(w http.ResponseWriter, r *http.Request, id string) {
	var expected uint64
	if id != "" {
		var err error
		expected, err = parseIfMatch(r.Header)
		if err != nil {
			fail(w, http.StatusBadRequest, err)
			return
		}
	}
	remove := r.Method == http.MethodDelete
	var fields patch
	if !remove {
		data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxConfig))
		if err != nil {
			fail(w, http.StatusRequestEntityTooLarge, err)
			return
		}
		if !utf8.Valid(data) || json.Unmarshal(data, &fields) != nil {
			fail(w, http.StatusBadRequest, errors.New("expected a JSON object"))
			return
		}
	}
	item, status, err := e.change(id, fields, remove, expected)
	if err != nil {
		fail(w, status, err)
	} else if remove {
		respond(w, status, map[string]bool{"ok": true})
	} else {
		respond(w, status, item)
	}
}

type query struct {
	re     *regexp.Regexp
	offset int
	limit  int
}

func parseQuery(r *http.Request, grep bool) (query, error) {
	params := r.URL.Query()
	q := query{limit: 100}
	var err error
	if params.Has("offset") {
		q.offset, err = strconv.Atoi(params.Get("offset"))
		if err != nil || q.offset < 0 {
			return q, errors.New("offset must be a nonnegative integer")
		}
	}
	if params.Has("limit") {
		q.limit, err = strconv.Atoi(params.Get("limit"))
		if err != nil || q.limit < 1 || q.limit > 500 {
			return q, errors.New("limit must be between 1 and 500")
		}
	}
	pattern := params.Get("grep")
	if grep {
		if !params.Has("q") {
			return q, errors.New("q is required")
		}
		pattern = params.Get("q")
	}
	if len(pattern) > 2048 {
		return q, errors.New("regular expression too long")
	}
	q.re, err = regexp.Compile(pattern)
	return q, err
}

type page[T any] struct {
	Items []T  `json:"items"`
	Next  *int `json:"next"`
	size  int
}

// Offset counts matching rows. Read one extra match to distinguish the last page.
func (p *page[T]) add(q query, item T, size int) bool {
	if len(p.Items) >= q.limit || p.size+size > 1<<20 {
		next := q.offset + len(p.Items)
		p.Next = &next
		return false
	}
	p.Items = append(p.Items, item)
	p.size += size
	return true
}

func (e *engine) search(w http.ResponseWriter, r *http.Request, id string) {
	q, err := parseQuery(r, id != "")
	if err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	if id == "" {
		e.mu.Lock()
		all := make([]watch, len(e.entries))
		for i, item := range e.entries {
			all[i] = item.watch
		}
		e.mu.Unlock()
		p := page[watch]{Items: []watch{}}
		skip := q.offset
		for _, item := range all {
			if ctx.Err() != nil {
				fail(w, http.StatusRequestTimeout, ctx.Err())
				return
			}
			if !item.matches(q.re) {
				continue
			}
			if skip > 0 {
				skip--
				continue
			}
			data, _ := json.Marshal(item)
			if !p.add(q, item, len(data)) {
				break
			}
		}
		respond(w, http.StatusOK, p)
		return
	}
	expected, err := parseIfMatch(r.Header)
	if err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	// Check and use the same immutable watch snapshot, even if an edit races the scan.
	item, ok := e.get(id)
	if !ok {
		fail(w, http.StatusNotFound, errMissing)
		return
	}
	if expected != 0 && item.Revision != expected {
		fail(w, http.StatusPreconditionFailed, errStale)
		return
	}
	p, err := grepFile(ctx, item.Path, q)
	if err != nil {
		status := http.StatusUnprocessableEntity
		if errors.Is(err, os.ErrNotExist) {
			status = http.StatusNotFound
		} else if errors.Is(err, context.DeadlineExceeded) {
			status = http.StatusRequestTimeout
		}
		fail(w, status, err)
		return
	}
	respond(w, http.StatusOK, p)
}

func (c config) matches(re *regexp.Regexp) bool {
	for _, field := range c.fields() {
		if re.MatchString(field) {
			return true
		}
	}
	return false
}
