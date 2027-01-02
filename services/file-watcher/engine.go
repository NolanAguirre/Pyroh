package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"math"
	"net/http"
	"os"
	"reflect"
	"slices"
	"sync"
	"time"

	"golang.org/x/sys/unix"
)

const (
	maxConcurrent = 4
	runTimeout    = 5 * time.Minute
)

type entry struct {
	record
	wd    int
	timer *time.Timer
}

// mu serializes changes to subscriptions, the run queue and persistent snapshots.
// Commands execute outside mu and refer to immutable config slices.
type engine struct {
	mu      sync.Mutex
	wg      sync.WaitGroup
	state   string
	entries []*entry
	fd      int
	events  *os.File
	dirs    map[int]map[*entry]bool
	queue   []*entry
	active  map[string]context.CancelFunc
	done    chan struct{}
	failed  chan error
	closed  bool
}

func openEngine(path string) (*engine, error) {
	records, err := load(path)
	if err != nil {
		return nil, err
	}
	fd, err := unix.InotifyInit1(unix.IN_NONBLOCK | unix.IN_CLOEXEC)
	if err != nil {
		return nil, err
	}
	e := &engine{
		state: path, fd: fd, events: os.NewFile(uintptr(fd), "inotify"),
		dirs: make(map[int]map[*entry]bool), active: make(map[string]context.CancelFunc),
		done: make(chan struct{}), failed: make(chan error, 1),
	}
	interrupted := false
	for _, r := range records {
		if r.Running {
			r.Running = false
			r.LastError = "service stopped before recording a result"
			interrupted = true
		}
		item := &entry{record: r, wd: -1}
		e.entries = append(e.entries, item)
		if err := e.attach(item); err != nil {
			log.Printf("watch %s: %v, retrying", item.ID, err)
		}
	}
	if interrupted {
		if err := e.persist(); err != nil {
			e.events.Close()
			return nil, err
		}
	}
	e.wg.Add(2)
	go e.readEvents()
	go e.retry()
	return e, nil
}

func (e *engine) close() {
	e.mu.Lock()
	e.closed = true
	close(e.done)
	for _, item := range e.entries {
		e.cancel(item)
	}
	for _, cancel := range e.active {
		cancel()
	}
	e.events.Close()
	e.mu.Unlock()
	e.wg.Wait()
}

func (e *engine) persist() error {
	records := make([]record, len(e.entries))
	for i, item := range e.entries {
		records[i] = item.record
	}
	return save(e.state, records)
}

func (e *engine) find(id string) int {
	return slices.IndexFunc(e.entries, func(item *entry) bool { return item.ID == id })
}

func (e *engine) get(id string) (watch, bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if i := e.find(id); i >= 0 {
		return e.entries[i].watch, true
	}
	return watch{}, false
}

var errMissing = errors.New("watch not found")
var errStale = errors.New("watch revision has changed")

func (e *engine) change(id string, fields patch, remove bool, expected uint64) (watch, int, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closed {
		return watch{}, http.StatusServiceUnavailable, errors.New("shutting down")
	}
	var old, next *entry
	var r record
	before := e.entries
	status := http.StatusOK
	i := e.find(id)
	if id != "" {
		if i < 0 {
			return watch{}, http.StatusNotFound, errMissing
		}
		old = before[i]
		if expected != 0 && old.Revision != expected {
			return watch{}, http.StatusPreconditionFailed, errStale
		}
		r = old.record
	} else {
		var err error
		r, err = newRecord()
		if err != nil {
			return watch{}, http.StatusInternalServerError, err
		}
		status = http.StatusCreated
	}
	if remove {
		e.entries = slices.Delete(slices.Clone(before), i, i+1)
	} else {
		if err := r.apply(fields); err != nil {
			return watch{}, http.StatusBadRequest, err
		}
		if old != nil {
			if old.CwdDefault == r.CwdDefault && reflect.DeepEqual(old.config, r.config) {
				return old.watch, status, nil
			}
			if r.Revision == math.MaxUint64 {
				return watch{}, http.StatusInternalServerError, errors.New("watch revision exhausted")
			}
			r.Revision++
		}
		if r.Path == e.state {
			return watch{}, http.StatusBadRequest, errors.New("cannot watch service state")
		}
		if r.Enabled || old == nil || old.Path != r.Path || old.Cwd != r.Cwd {
			if err := r.checkPaths(); err != nil {
				return watch{}, http.StatusBadRequest, err
			}
		}
		if r.Running {
			r.Running = false
			r.LastError = "cancelled by edit"
		}
		next = &entry{record: r, wd: -1}
		if err := e.attach(next); err != nil {
			return watch{}, http.StatusInternalServerError, err
		}
		if old == nil {
			e.entries = append(before, next)
		} else {
			e.entries = slices.Clone(before)
			e.entries[i] = next
		}
	}
	if err := e.persist(); err != nil {
		e.entries = before
		if next != nil {
			e.detach(next)
		}
		return watch{}, http.StatusInternalServerError, fmt.Errorf("save watches: %w", err)
	}
	if old != nil {
		e.detach(old)
		e.cancel(old)
	}
	return r.watch, status, nil
}

func (e *engine) cancel(item *entry) {
	if item.timer != nil {
		item.timer.Stop()
		item.timer = nil
	}
	e.dequeue(item)
	if cancel := e.active[item.ID]; cancel != nil {
		cancel()
	}
}

func (e *engine) dequeue(item *entry) {
	if i := slices.Index(e.queue, item); i >= 0 {
		e.queue = slices.Delete(e.queue, i, i+1)
	}
}

func (e *engine) changed(item *entry) {
	e.dequeue(item)
	if item.timer != nil {
		item.timer.Stop()
	}
	var timer *time.Timer
	timer = time.AfterFunc(time.Duration(item.DebounceMs)*time.Millisecond, func() {
		e.mu.Lock()
		defer e.mu.Unlock()
		// A stopped timer callback may already be waiting for the mutex.
		if e.closed || item.timer != timer {
			return
		}
		item.timer = nil
		e.queue = append(e.queue, item)
		e.dispatch()
	})
	item.timer = timer
}

func (e *engine) dispatch() {
	for !e.closed && len(e.active) < maxConcurrent {
		// A replacement rule also waits for its cancelled predecessor to exit.
		i := slices.IndexFunc(e.queue, func(item *entry) bool { return e.active[item.ID] == nil })
		if i < 0 {
			return
		}
		item := e.queue[i]
		e.queue = slices.Delete(e.queue, i, i+1)
		info, err := os.Lstat(item.Path)
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		item.Running = true
		item.LastRunAt = time.Now().UTC().Format(time.RFC3339Nano)
		item.LastExitCode, item.LastError = nil, ""
		if err := e.persist(); err != nil {
			item.Running = false
			item.LastError = "cannot save run: " + err.Error()
			log.Printf("watch %s: %s", item.ID, item.LastError)
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), runTimeout)
		e.active[item.ID] = cancel
		e.wg.Add(1)
		go e.run(ctx, item)
	}
}

func (e *engine) run(ctx context.Context, item *entry) {
	defer e.wg.Done()
	code, message := execute(ctx, item.config)
	e.mu.Lock()
	defer e.mu.Unlock()
	e.active[item.ID]()
	delete(e.active, item.ID)
	if slices.Contains(e.entries, item) {
		item.Running = false
		item.LastExitCode, item.LastError = code, message
		if err := e.persist(); err != nil {
			log.Printf("watch %s: save result: %v", item.ID, err)
		}
	}
	e.dispatch()
}
