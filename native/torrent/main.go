package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"syscall"
	"time"
)

func emit(v any) error { return json.NewEncoder(os.Stdout).Encode(v) }

// IINA has no subprocess handle or stdin pipe. Removing this session's lease
// cancels pending reads as well as the server; parent exit also ends playback.
func watchLease(ctx context.Context, cancel context.CancelFunc, path string, parent int, displayed chan<- struct{}) {
	t := time.NewTicker(450 * time.Millisecond)
	defer t.Stop()
	for {
		st, err := os.Stat(path)
		if err != nil || os.Getppid() != parent || parent <= 1 {
			cancel()
			return
		}
		// The player marks the existing lease on its first real playback-restart.
		// Stop startup hints/telemetry then; keep watching for window close.
		if displayed != nil && st.Size() > 0 {
			close(displayed)
			displayed = nil
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func run(args []string) error {
	if len(args) == 5 && args[0] == "manage" {
		ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer cancel()
		return manage(ctx, args[1], args[2], args[3], args[4])
	}
	if len(args) == 2 && args[0] == "clear-cache" {
		return clearCache(args[1])
	}
	if len(args) == 4 && args[0] == "import" {
		return importTorrent(args[3], args[1], args[2])
	}
	if len(args) == 6 && args[0] == "serve" {
		hash, index, lease := args[3], args[4], args[5]
		if !regexp.MustCompile(`^(?:[a-f0-9]{40}|[a-f0-9]{64})$`).MatchString(hash) {
			return badMetadata
		}
		n, err := strconv.Atoi(index)
		if err != nil {
			return badMetadata
		}
		_, mi, info, c, err := readMetadata(filepath.Join(args[1], hash+".torrent"), args[2])
		if err != nil {
			return err
		}
		if c.Hash != hash {
			return badMetadata
		}
		ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer cancel()
		displayed := make(chan struct{})
		go watchLease(ctx, cancel, lease, os.Getppid(), displayed)
		return serve(ctx, mi, info, c, n, filepath.Dir(lease), displayed)
	}
	return errors.New("Неизвестная команда торрент-плеера.")
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		var sent streamFailure
		if !errors.As(err, &sent) {
			_ = emit(map[string]string{"error": err.Error()})
		}
		os.Exit(1)
	}
}
