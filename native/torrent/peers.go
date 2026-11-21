package main

import (
	"encoding/json"
	"io"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"sort"
	"time"

	"github.com/anacrolix/torrent"
)

// A short-lived dial list for the last public swarm. A new episode can call
// working seeders while the tracker/DHT are still answering. Never use this
// for private torrents or for addresses advertised by an uncontacted peer.
type recentPeers struct{ dir, hash string }

type peerList struct {
	Hash  string   `json:"hash"`
	Saved int64    `json:"saved"`
	Addrs []string `json:"addrs"`
}

const maxPeerHints = 12

func publicDialAddr(s string) (netip.AddrPort, bool) {
	a, err := netip.ParseAddrPort(s)
	ip := a.Addr().Unmap()
	return a, err == nil && a.Port() != 0 && ip.Zone() == "" && ip.IsGlobalUnicast() && !ip.IsPrivate()
}

func (p recentPeers) connect(t *torrent.Torrent) {
	f, err := os.Open(filepath.Join(p.dir, "peers.json"))
	if err != nil {
		return
	}
	defer f.Close()
	var list peerList
	if json.NewDecoder(io.LimitReader(f, 2048)).Decode(&list) != nil || list.Hash != p.hash || len(list.Addrs) > maxPeerHints {
		return
	}
	if age := time.Since(time.Unix(list.Saved, 0)); age < 0 || age > 20*time.Minute {
		return
	}
	var hints []torrent.PeerInfo
	for _, s := range list.Addrs {
		if a, ok := publicDialAddr(s); ok {
			hints = append(hints, torrent.PeerInfo{Addr: net.TCPAddrFromAddrPort(a), Source: torrent.PeerSourceDirect})
		}
	}
	t.AddPeers(hints)
}

func (p recentPeers) remember(t *torrent.Torrent) {
	type source struct {
		addr  string
		bytes int64
	}
	var useful []source
	for _, conn := range t.PeerConns() {
		if conn.Discovery == torrent.PeerSourceIncoming {
			continue
		} // normally a transient source port
		addr := conn.RemoteAddr.String()
		if _, ok := publicDialAddr(addr); !ok {
			continue
		}
		stats := conn.Stats()
		if n := stats.BytesReadUsefulData.Int64(); n > 0 {
			useful = append(useful, source{addr, n})
		}
	}
	if len(useful) == 0 {
		return
	}
	sort.Slice(useful, func(i, j int) bool { return useful[i].bytes > useful[j].bytes })
	list := peerList{Hash: p.hash, Saved: time.Now().Unix()}
	seen := make(map[string]bool)
	for _, s := range useful {
		if seen[s.addr] {
			continue
		}
		seen[s.addr] = true
		list.Addrs = append(list.Addrs, s.addr)
		if len(list.Addrs) == maxPeerHints {
			break
		}
	}
	b, err := json.Marshal(list)
	if err == nil {
		_ = writeAtomic(p.dir, "peers.json", b)
	}
}
