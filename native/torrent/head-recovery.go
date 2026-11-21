package main

import (
	"sync"
	"sync/atomic"
	"time"

	"github.com/anacrolix/torrent"
)

// The scheduler assigns each 16 KiB block to one peer. In a real swarm a
// single unanswered request can hold a 99%-complete head for tens of seconds.
// Only intervene at the very end of that piece, with a proven alternative.
type headRecovery struct {
	wanted  atomic.Int64 // piece index + 1; zero disables all hot-path bookkeeping
	mu      sync.Mutex
	blocks  map[torrent.Request]headRequest
	useful  map[string]time.Time
	last    time.Time
	retries int
}

type headRequest struct {
	peer string
	sent time.Time
}

func (h *headRecovery) attach(c *torrent.Callbacks) {
	h.blocks = make(map[torrent.Request]headRequest)
	h.useful = make(map[string]time.Time)
	c.SentRequest = append(c.SentRequest, func(e torrent.PeerRequestEvent) {
		if int64(e.Index)+1 != h.wanted.Load() {
			return
		}
		h.mu.Lock()
		h.blocks[e.Request] = headRequest{e.Peer.RemoteAddr.String(), time.Now()}
		h.mu.Unlock()
	})
	c.DeletedRequest = append(c.DeletedRequest, func(e torrent.PeerRequestEvent) {
		if int64(e.Index)+1 != h.wanted.Load() {
			return
		}
		h.mu.Lock()
		delete(h.blocks, e.Request)
		h.mu.Unlock()
	})
	c.ReceivedUsefulData = append(c.ReceivedUsefulData, func(e torrent.ReceivedUsefulDataEvent) {
		if int64(e.Message.Index)+1 != h.wanted.Load() {
			return
		}
		h.mu.Lock()
		h.last = time.Now()
		h.useful[e.Peer.RemoteAddr.String()] = h.last
		h.mu.Unlock()
	})
}

func (h *headRecovery) retry(t *torrent.Torrent, missing, size int64, now time.Time) {
	if missing <= 0 {
		h.wanted.Store(0)
		return
	}
	if h.retries >= 2 || missing > min(int64(64<<10), size/8) {
		return
	}
	const stall = 5 * time.Second
	// Never take the torrent client's lock while a callback map is locked.
	h.mu.Lock()
	var stale headRequest
	var block torrent.Request
	if !h.last.IsZero() && now.Sub(h.last) >= stall {
		for key, r := range h.blocks {
			if now.Sub(r.sent) >= stall && (stale.sent.IsZero() || r.sent.Before(stale.sent)) {
				stale, block = r, key
			}
		}
	}
	h.mu.Unlock()
	if stale.sent.IsZero() {
		return
	}
	var holder *torrent.PeerConn
	alternative := false
	for _, p := range t.PeerConns() {
		addr := p.RemoteAddr.String()
		if addr == stale.peer {
			holder = p
		} else {
			h.mu.Lock()
			recent := now.Sub(h.useful[addr]) < 20*time.Second
			h.mu.Unlock()
			alternative = alternative || recent
		}
	}
	if holder == nil || !alternative {
		return
	}
	h.mu.Lock()
	stillStalled := now.Sub(h.last) >= stall && h.blocks[block] == stale
	if stillStalled {
		h.last = now
	}
	h.mu.Unlock()
	if stillStalled {
		h.retries++
		_ = holder.Close() // frees its outstanding requests; no ban, pieces stay in cache
	}
}
