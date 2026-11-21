package main

import (
	"context"
	"errors"
	"path"
	"strings"
	"sync/atomic"
	"time"

	"github.com/anacrolix/torrent"
)

type startupStatus struct {
	Kind     string `json:"kind"`
	Phase    string `json:"phase"`
	Peers    int    `json:"peers"`
	Known    int    `json:"known"`
	Received int64  `json:"received"` // bytes in this piece, not the whole season
	Goal     int64  `json:"goal"`
	Rate     int64  `json:"rate"` // useful payload bytes per second
	Elapsed  int    `json:"elapsed"`
}

// File boundaries need not coincide with torrent pieces. The first piece of
// an episode can contain only a few bytes of its header, and Matroska can put
// multi-MiB cover art before its first cluster. Queue the bootstrap regions
// together; do not wait for them all or request the rest of the episode.
func primeContainer(t *torrent.Torrent, f *torrent.File) func() {
	const head, tail = int64(12 << 20), int64(1 << 20)
	piece := t.Info().PieceLength
	first, end := f.BeginPieceIndex(), f.EndPieceIndex()
	var hinted []torrent.Piece
	headEnd := min(end, int((f.Offset()+min(f.Length(), head)+piece-1)/piece))
	for i := first; i < headEnd; i++ {
		p := t.Piece(i)
		priority := torrent.PiecePriorityReadahead
		if i == first {
			// Start the critical piece even before IINA makes its first read.
			priority = torrent.PiecePriorityNow
		}
		p.SetPriority(priority)
		hinted = append(hinted, p)
	}
	switch strings.ToLower(path.Ext(f.DisplayPath())) {
	case ".mkv", ".webm", ".mp4", ".mov", ".m4v":
		tailStart := int((f.Offset() + max(int64(0), f.Length()-tail)) / piece)
		for i := max(tailStart, headEnd); i < end; i++ {
			p := t.Piece(i)
			p.SetPriority(torrent.PiecePriorityNormal)
			hinted = append(hinted, p)
		}
	}
	return func() {
		for _, p := range hinted {
			p.SetPriority(torrent.PiecePriorityNone)
		}
	}
}

// Observe the fetch, never gate HTTP on it. The only readers are the player's
// actual range requests; they return verified bytes as soon as they exist.
func monitorStartup(ctx context.Context, t *torrent.Torrent, f *torrent.File, served *atomic.Int64, head *headRecovery, displayed, writeFailure <-chan struct{}) error {
	index := f.BeginPieceIndex()
	goal := t.Info().Piece(index).Length()
	start := time.Now()
	lastAdvance, lastSample := start, start
	var lastBytes, lastServed int64
	discovered, connected := false, false
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		stats := t.Stats()
		now := time.Now()
		have := max(int64(0), goal-t.PieceBytesMissing(index))
		known := max(stats.TotalPeers, stats.ActivePeers)
		if stats.ActivePeers > 1 {
			head.retry(t, goal-have, goal, now)
		}
		discovered = discovered || known > 0
		connected = connected || stats.ActivePeers > 0
		bytes, delivered := stats.BytesReadUsefulData.Int64(), served.Load()
		if bytes > lastBytes || delivered > lastServed {
			lastAdvance = now
		}
		phase := "discovery"
		switch {
		case t.PieceState(index).Complete:
			phase = "open"
		case have == goal:
			phase = "verify"
		case have > 0 || stats.ActivePeers > 0:
			phase = "buffer"
		case known > 0:
			phase = "connect"
		}
		rate := int64(float64(bytes-lastBytes) / max(now.Sub(lastSample).Seconds(), 1))
		lastBytes, lastServed, lastSample = bytes, delivered, now
		if err := emit(startupStatus{"status", phase, stats.ActivePeers, known, have, goal, rate, int(now.Sub(start).Seconds())}); err != nil {
			return err
		}
		// Measure lack of progress, not total startup time. A slow but advancing
		// 4–64 MiB piece must not lose the connection at the one-minute mark.
		if now.Sub(lastAdvance) >= 90*time.Second {
			switch {
			case phase == "open":
				return errors.New("Начало видео готово, но 90 секунд не поступали новые данные для открытия или перемотки. Попробуйте ещё раз.")
			case !discovered:
				return errors.New("За 90 секунд трекеры и поиск пиров не нашли доступных источников. Попробуйте позднее или выберите другую раздачу.")
			case !connected:
				return errors.New("Адреса пиров найдены, но соединение ни с одним не установилось. Проверьте доступ сети к BitTorrent.")
			default:
				return errors.New("Пиры найдены, но загрузка начала видео не продвигалась 90 секунд. Попробуйте ещё раз или выберите другую раздачу.")
			}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-writeFailure:
			return errors.New("Не удалось записать фрагмент видео. Проверьте свободное место или очистите кеш торрентов.")
		case <-displayed:
			return nil
		case <-tick.C:
		}
	}
}

// Probes and seeks get a small window. A sustained read grows the window so
// several pieces can download in parallel on high-bitrate video.
func readAhead(pieceSize int64) torrent.ReadaheadFunc {
	return func(r torrent.ReadaheadContext) int64 {
		read := r.CurrentPos - r.ContiguousReadStartPos
		return min(int64(32<<20), max(1<<20, pieceSize, 2*read))
	}
}
