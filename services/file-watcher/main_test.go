package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSocketLifecycle(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "state")
	socket := filepath.Join(dir, "api.sock")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- serve(ctx, dir, socket) }()
	transport := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", socket)
		},
	}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: time.Second}
	eventually(t, func() bool {
		select {
		case err := <-done:
			t.Fatalf("unexpected exit: %v", err)
		default:
		}
		res, err := client.Get("http://watcher/health")
		if err != nil {
			return false
		}
		defer res.Body.Close()
		return res.StatusCode == 200
	})
	info, err := os.Stat(socket)
	if err != nil || info.Mode().Perm() != 0600 || info.Mode()&os.ModeSocket == 0 {
		t.Fatalf("expected private socket: %v %v", info, err)
	}
	if lock, err := lockData(dir); err == nil {
		lock.Close()
		t.Fatal("second writer acquired the lock")
	}
	if ln, err := listen(socket); err == nil {
		ln.Close()
		t.Fatal("active socket replaced")
	}
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("shutdown timed out")
	}
	if _, err := os.Stat(socket); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("socket left after shutdown")
	}
	lock, err := lockData(dir)
	if err != nil {
		t.Fatal(err)
	}
	lock.Close()
}

func TestStaleSocketAndInvalidState(t *testing.T) {
	dir := t.TempDir()
	socket := filepath.Join(dir, "api.sock")
	write(t, socket, "keep")
	if ln, err := listen(socket); err == nil {
		ln.Close()
		t.Fatal("ordinary file replaced")
	}
	if read(socket) != "keep" {
		t.Fatal("file modified")
	}
	if err := os.Remove(socket); err != nil {
		t.Fatal(err)
	}
	ln, err := listen(socket)
	if err != nil {
		t.Fatal(err)
	}
	ln.SetUnlinkOnClose(false)
	ln.Close()
	ln, err = listen(socket)
	if err != nil {
		t.Fatal(err)
	}
	ln.Close()
	path := filepath.Join(dir, "watches.json")
	write(t, path, "{")
	if e, err := openEngine(path); err == nil {
		e.close()
		t.Fatal("accepted corrupt state")
	}
	if read(path) != "{" {
		t.Fatal("corrupt state overwritten")
	}
}

func TestSettings(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("FILE_WATCHER_DATA_DIR", dir)
	t.Setenv("FILE_WATCHER_SOCKET", "")
	if data, socket, err := settings(); err != nil || data != dir || socket != filepath.Join(dir, "api.sock") {
		t.Fatalf("wrong defaults: %q %q %v", data, socket, err)
	}
	t.Setenv("FILE_WATCHER_SOCKET", "relative.sock")
	if _, _, err := settings(); err == nil {
		t.Fatal("accepted relative socket")
	}
}
