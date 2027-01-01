package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"

	"golang.org/x/sys/unix"
)

type match struct {
	Line int    `json:"line"`
	Text string `json:"text"`
}

// Pin the inode without opening a device or blocking on a FIFO. Reopening
// through procfs keeps a concurrent path replacement from undoing this check.
func openRegular(path string) (*os.File, error) {
	fd, err := unix.Open(path, unix.O_PATH|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, err
	}
	defer unix.Close(fd)
	var st unix.Stat_t
	if err := unix.Fstat(fd, &st); err != nil {
		return nil, err
	}
	if st.Mode&unix.S_IFMT != unix.S_IFREG {
		return nil, errors.New("grep requires a regular file")
	}
	return os.Open(fmt.Sprintf("/proc/self/fd/%d", fd))
}

const (
	maxScan = 16 << 20
	maxLine = 256 << 10
)

func grepFile(ctx context.Context, path string, q query) (page[match], error) {
	p := page[match]{Items: []match{}}
	f, err := openRegular(path)
	if err != nil {
		return p, err
	}
	defer f.Close()
	reader := &io.LimitedReader{R: f, N: maxScan + 1}
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(nil, maxLine)
	skip := q.offset
	for line := 1; scanner.Scan(); line++ {
		if err := ctx.Err(); err != nil {
			return p, err
		}
		if !q.re.Match(scanner.Bytes()) {
			continue
		}
		if skip > 0 {
			skip--
			continue
		}
		if !p.add(q, match{line, scanner.Text()}, len(scanner.Bytes())) {
			return p, nil
		}
	}
	if reader.N == 0 {
		return p, errors.New("grep scan exceeds 16 MiB")
	}
	return p, scanner.Err()
}
