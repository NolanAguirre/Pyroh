package main

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"time"

	"golang.org/x/sys/unix"
)

// Wait for writers to close, or for a completed replacement to land by rename.
const fileEvents = unix.IN_CLOSE_WRITE | unix.IN_MOVED_TO
const dirEvents = unix.IN_MOVE_SELF | unix.IN_DELETE_SELF | unix.IN_UNMOUNT | unix.IN_IGNORED

func (e *engine) attach(item *entry) error {
	if !item.Enabled {
		return nil
	}
	parent := filepath.Dir(item.Path)
	// inotify returns the same descriptor for all references to one directory,
	// even when the parent paths are aliases.
	wd, err := unix.InotifyAddWatch(e.fd, parent, fileEvents|unix.IN_MOVE_SELF|unix.IN_DELETE_SELF|unix.IN_ONLYDIR)
	if err != nil {
		return fmt.Errorf("watch directory %q: %w", parent, err)
	}
	if e.dirs[wd] == nil {
		e.dirs[wd] = make(map[*entry]bool)
	}
	e.dirs[wd][item] = true
	item.wd = wd
	return nil
}

func (e *engine) detach(item *entry) {
	if item.wd < 0 {
		return
	}
	group := e.dirs[item.wd]
	delete(group, item)
	if len(group) == 0 {
		e.removeDir(item.wd)
	}
	item.wd = -1
}

func (e *engine) removeDir(wd int) {
	for item := range e.dirs[wd] {
		item.wd = -1
	}
	delete(e.dirs, wd)
	if _, err := unix.InotifyRmWatch(e.fd, uint32(wd)); err != nil && !errors.Is(err, unix.EINVAL) {
		log.Printf("remove directory watch: %v", err)
	}
}

func (e *engine) retry() {
	defer e.wg.Done()
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-e.done:
			return
		case <-ticker.C:
			e.mu.Lock()
			if !e.closed {
				for _, item := range e.entries {
					if item.Enabled && item.wd < 0 {
						if err := e.attach(item); err == nil {
							log.Printf("watch %s: directory available", item.ID)
						}
					}
				}
			}
			e.mu.Unlock()
		}
	}
}

func (e *engine) readEvents() {
	defer e.wg.Done()
	buf := make([]byte, 64<<10)
	for {
		n, err := e.events.Read(buf)
		if err != nil {
			if !errors.Is(err, os.ErrClosed) {
				e.failed <- fmt.Errorf("read inotify: %w", err)
			}
			return
		}
		for data := buf[:n]; len(data) >= unix.SizeofInotifyEvent; {
			wd := int(int32(binary.NativeEndian.Uint32(data)))
			mask := binary.NativeEndian.Uint32(data[4:])
			size := unix.SizeofInotifyEvent + int(binary.NativeEndian.Uint32(data[12:]))
			if size < unix.SizeofInotifyEvent || size > len(data) {
				e.failed <- errors.New("invalid inotify event")
				return
			}
			name := bytes.TrimRight(data[unix.SizeofInotifyEvent:size], "\x00")
			e.event(wd, mask, string(name))
			data = data[size:]
		}
	}
}

func (e *engine) event(wd int, mask uint32, name string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closed {
		return
	}
	if mask&unix.IN_Q_OVERFLOW != 0 {
		// Lost events cannot be safely inferred. Reestablish subscriptions
		// without launching arbitrary commands for unrelated paths.
		log.Print("inotify overflow, changes may have been missed")
		for dir := range e.dirs {
			e.removeDir(dir)
		}
		return
	}
	group := e.dirs[wd]
	if group == nil {
		return
	}
	if mask&dirEvents != 0 {
		e.removeDir(wd)
		return
	}
	if mask&unix.IN_ISDIR == 0 && mask&fileEvents != 0 {
		for item := range group {
			if filepath.Base(item.Path) == name {
				e.changed(item)
			}
		}
	}
}
