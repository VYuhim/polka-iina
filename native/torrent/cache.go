package main

import (
	"errors"
	"os"
	"path/filepath"
	"syscall"

	"github.com/anacrolix/torrent/storage"
	sqlcache "github.com/anacrolix/torrent/storage/sqlite"
)

const cacheLimit = 192 << 20

func cacheDir(tmp string) string { return filepath.Join(tmp, "torrent-cache") }

// One bounded, content-addressed cache across all collections. Never let a
// second process clear or initialize a database another player is using.
func lockCache(tmp string) (string, *os.File, error) {
	dir := cacheDir(tmp)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", nil, err
	}
	lock, err := os.OpenFile(filepath.Join(dir, "lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return "", nil, err
	}
	if err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		lock.Close()
		return "", nil, err
	}
	return dir, lock, nil
}

func openCache(tmp string) (storage.ClientImplCloser, func(), error) {
	dir, lock, err := lockCache(tmp)
	var release func()
	if errors.Is(err, syscall.EWOULDBLOCK) {
		// A second collection can open while the previous one is still playing.
		dir, err = os.MkdirTemp(tmp, "torrent-pieces-")
		release = func() { os.RemoveAll(dir) }
	} else if err == nil {
		release = func() { lock.Close() }
	}
	if err != nil {
		return nil, nil, err
	}
	var opts sqlcache.NewDirectStorageOpts
	opts.Path = filepath.Join(dir, "pieces.db")
	opts.SetJournalMode = "wal"
	opts.Capacity = cacheLimit
	db, err := sqlcache.NewDirectStorage(opts)
	if err != nil {
		release()
		return nil, nil, err
	}
	return db, func() { db.Close(); release() }, nil
}

func clearCache(tmp string) error {
	dir, lock, err := lockCache(tmp)
	if errors.Is(err, syscall.EWOULDBLOCK) {
		return errors.New("Кеш используется. Закройте торрент-видео и попробуйте снова.")
	}
	if err != nil {
		return errors.New("Не удалось открыть кеш торрентов.")
	}
	defer lock.Close()
	for _, name := range []string{"pieces.db-wal", "pieces.db-shm", "pieces.db", "peers.json"} {
		if err := os.Remove(filepath.Join(dir, name)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return errors.New("Не удалось очистить кеш торрентов.")
		}
	}
	return emit(map[string]bool{"cleared": true})
}
