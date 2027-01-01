package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

func settings() (string, string, error) {
	dir := os.Getenv("FILE_WATCHER_DATA_DIR")
	if dir == "" {
		var err error
		dir, err = filepath.Abs("../../.harness-data/file-watcher")
		if err != nil {
			return "", "", err
		}
	}
	socket := os.Getenv("FILE_WATCHER_SOCKET")
	if socket == "" {
		socket = filepath.Join(dir, "api.sock")
	}
	if !filepath.IsAbs(dir) || !filepath.IsAbs(socket) || filepath.Clean(dir) != dir || filepath.Clean(socket) != socket {
		return "", "", errors.New("FILE_WATCHER_DATA_DIR and FILE_WATCHER_SOCKET must be clean absolute paths")
	}
	return dir, socket, nil
}

func listen(path string) (*net.UnixListener, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	info, err := os.Lstat(path)
	if err == nil {
		if info.Mode()&os.ModeSocket == 0 || info.Sys().(*syscall.Stat_t).Uid != uint32(os.Geteuid()) {
			return nil, fmt.Errorf("refusing to replace %s", path)
		}
		conn, dialErr := net.DialTimeout("unix", path, time.Second)
		if dialErr == nil {
			conn.Close()
			return nil, fmt.Errorf("socket in use: %s", path)
		}
		if !errors.Is(dialErr, unix.ECONNREFUSED) {
			return nil, dialErr
		}
		if err := os.Remove(path); err != nil {
			return nil, err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	// Bind privately from the start. Restore the original umask before any
	// watched program is launched.
	old := unix.Umask(0077)
	ln, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	unix.Umask(old)
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(path, 0600); err != nil {
		ln.Close()
		return nil, err
	}
	return ln, nil
}

func serve(ctx context.Context, dir, socket string) error {
	lock, err := lockData(dir)
	if err != nil {
		return err
	}
	defer lock.Close()
	ln, err := listen(socket)
	if err != nil {
		return err
	}
	defer ln.Close()
	e, err := openEngine(filepath.Join(dir, "watches.json"))
	if err != nil {
		return err
	}
	defer e.close()
	server := http.Server{
		Handler: e.handler(), ReadTimeout: 10 * time.Second,
		WriteTimeout: 30 * time.Second, IdleTimeout: time.Minute, MaxHeaderBytes: 32 << 10,
	}
	stopped := make(chan error, 1)
	go func() { stopped <- server.Serve(ln) }()
	select {
	case <-ctx.Done():
	case err = <-e.failed:
	case err = <-stopped:
	}
	shutdown, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if shutdownErr := server.Shutdown(shutdown); shutdownErr != nil {
		server.Close()
		return errors.Join(err, shutdownErr)
	}
	return err
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, unix.SIGTERM)
	defer stop()
	dir, socket, err := settings()
	if err == nil {
		err = serve(ctx, dir, socket)
	}
	if err != nil {
		log.Fatal(err)
	}
}
