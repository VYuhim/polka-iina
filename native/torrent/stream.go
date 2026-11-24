package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net"
	"net/http"
	"path"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/anacrolix/torrent"
	"github.com/anacrolix/torrent/metainfo"
)

type streamFailure struct{ error }

func failStream(err error) error {
	// Deliver the specific reason before closing the HTTP connection. Otherwise
	// the player can receive a generic EOF and dismiss the useful diagnostic.
	_ = emit(map[string]string{"error": err.Error()})
	return streamFailure{err}
}

// The range and file size are known from metadata. Hand them to the demuxer
// immediately, even if the first verified byte of this range is still in flight.
type streamResponse struct {
	http.ResponseWriter
	served *atomic.Int64
}

func (w streamResponse) WriteHeader(status int) {
	w.ResponseWriter.WriteHeader(status)
	if status == http.StatusOK || status == http.StatusPartialContent {
		_ = http.NewResponseController(w.ResponseWriter).Flush()
	}
}

func (w streamResponse) Write(p []byte) (int, error) {
	n, err := w.ResponseWriter.Write(p)
	w.served.Add(int64(n))
	return n, err
}

func serve(ctx context.Context, mi *metainfo.MetaInfo, info *metainfo.Info, c catalog, first int, tmp string, displayed <-chan struct{}, audio bool) error {
	allowed := make(map[int]bool, len(c.Videos))
	for _, v := range c.Videos {
		if !audio || v.Index == first {
			allowed[v.Index] = true
		}
	}
	if !allowed[first] {
		return errors.New("Видео больше нет в раздаче.")
	}
	cache, closeCache, err := openCache(tmp)
	if err != nil {
		return errors.New("Не удалось открыть буфер для просмотра.")
	}
	defer closeCache()
	cfg := torrent.NewDefaultClientConfig()
	cfg.DefaultStorage = cache
	cfg.ListenPort = 0
	cfg.NoDefaultPortForwarding = true
	cfg.DisableWebtorrent = true
	cfg.Slogger = slog.New(slog.NewTextHandler(io.Discard, nil))
	var head headRecovery
	head.attach(&cfg.Callbacks)
	if info.Private != nil && *info.Private {
		cfg.NoDHT, cfg.DisablePEX = true, true
	}
	client, err := torrent.NewClient(cfg)
	if err != nil {
		return errors.New("Не удалось запустить торрент-движок. Проверьте доступ IINA к сети.")
	}
	defer client.Close()
	spec, err := torrent.TorrentSpecFromMetaInfoErr(mi)
	if err != nil {
		return badMetadata
	}
	spec.DisableInitialPieceCheck = true // the store has a verified tag per piece hash
	t, _, err := client.AddTorrentSpec(spec)
	if err != nil {
		return badMetadata
	}
	files := t.Files()
	head.wanted.Store(int64(files[first].BeginPieceIndex()) + 1)
	releaseHints := func() {}
	if !audio {
		releaseHints = primeContainer(t, files[first])
	}
	if info.Private == nil || !*info.Private {
		hints := recentPeers{dir: cacheDir(tmp), hash: c.Hash}
		hints.connect(t)
		defer hints.remember(t)
	}
	writeFailure := make(chan struct{})
	var once sync.Once
	t.SetOnWriteChunkError(func(error) { once.Do(func() { close(writeFailure) }); t.DisallowDataDownload() })
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return errors.New("Не удалось открыть локальный поток для IINA.")
	}
	defer listener.Close()
	var nonce [16]byte
	rand.Read(nonce[:])
	prefix := "/" + hex.EncodeToString(nonce[:]) + "/"
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	var served atomic.Int64
	var connections sync.WaitGroup
	server := &http.Server{
		BaseContext:       func(net.Listener) context.Context { return ctx },
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       time.Minute,
		ConnState: func(_ net.Conn, state http.ConnState) {
			switch state {
			case http.StateNew:
				connections.Add(1)
			case http.StateClosed:
				connections.Done()
			}
		},
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			id, ok := strings.CutPrefix(r.URL.Path, prefix)
			i, err := strconv.Atoi(id)
			if !ok || err != nil || !allowed[i] || r.Host != listener.Addr().String() {
				http.NotFound(w, r)
				return
			}
			if r.Method != http.MethodGet && r.Method != http.MethodHead {
				w.Header().Set("Allow", "GET, HEAD")
				w.WriteHeader(http.StatusMethodNotAllowed)
				return
			}
			file := files[i]
			reader := file.NewReader()
			defer reader.Close()
			reader.SetContext(r.Context())
			if audio {
				reader.SetReadahead(0)
			} else {
				reader.SetReadaheadFunc(readAhead(info.PieceLength))
			}
			contentType := mime.TypeByExtension(path.Ext(file.DisplayPath()))
			if contentType == "" {
				contentType = "application/octet-stream"
			}
			w.Header().Set("Content-Type", contentType)
			w.Header().Set("Cache-Control", "no-store")
			// ServeContent implements HEAD, Content-Length, Range and 416. Each
			// HTTP request has its own cancellable, file-bounded torrent reader.
			http.ServeContent(streamResponse{w, &served}, r, file.DisplayPath(), time.Time{}, reader)
		}),
	}
	stopped := make(chan error, 1)
	go func() { stopped <- server.Serve(listener); cancel() }()
	defer func() {
		cancel()
		_ = server.Close() // unblock writes as well as torrent reads
		connections.Wait() // handlers release their readers before storage closes
	}()
	if err := emit(map[string]string{"kind": "listening", "base": "http://" + listener.Addr().String() + prefix}); err != nil {
		return err
	}
	err = monitorStartup(ctx, t, files[first], &served, &head, displayed, writeFailure)
	head.wanted.Store(0)
	releaseHints()
	if err != nil && ctx.Err() == nil {
		return failStream(err)
	}
	select {
	case <-ctx.Done():
	case <-writeFailure:
		return failStream(errors.New("Не удалось записать видео в кеш. Проверьте свободное место."))
	}
	select {
	case err := <-stopped:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			return failStream(errors.New("Локальный поток был прерван."))
		}
	default:
	}
	return nil
}
