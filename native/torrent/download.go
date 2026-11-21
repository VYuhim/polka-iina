package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	g "github.com/anacrolix/generics"
	"github.com/anacrolix/torrent"
	"github.com/anacrolix/torrent/metainfo"
	"github.com/anacrolix/torrent/storage"
)

const diskReserve int64 = 2 << 30

func freeBytes(dir string) (int64, error) {
	var s syscall.Statfs_t
	err := syscall.Statfs(dir, &s)
	return int64(s.Bavail) * int64(s.Bsize), err
}

// Share a small write budget across the foreground and background storage.
// Sampling only once per UI tick can overshoot the reserve on a fast swarm.
type diskBudget struct {
	mu      sync.Mutex
	dir     string
	credit  int64
	sampled time.Time
}

func (b *diskBudget) take(n int64) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.credit < n || time.Since(b.sampled) > 250*time.Millisecond {
		free, e := freeBytes(b.dir)
		if e != nil {
			return e
		}
		b.credit = min(int64(4<<20), free-diskReserve)
		b.sampled = time.Now()
	}
	if b.credit < n {
		return errSpace
	}
	b.credit -= n
	return nil
}

type reservedStorage struct {
	storage.ClientImplCloser
	budget *diskBudget
}
type reservedPiece struct {
	storage.PieceImpl
	budget *diskBudget
}

// This store is owned by Polka. An absent journal entry means the piece
// hasn't been verified, not "scan the file to discover whether it exists".
// With initial scanning disabled the scheduler skips unknown pieces forever.
func (p reservedPiece) Completion() storage.Completion {
	c := p.PieceImpl.Completion()
	if !c.Ok && c.Err == nil {
		return storage.Completion{Ok: true}
	}
	return c
}

func (p reservedPiece) WriteAt(b []byte, off int64) (int, error) {
	if e := p.budget.take(int64(len(b))); e != nil {
		return 0, e
	}
	return p.PieceImpl.WriteAt(b, off)
}
func (s reservedStorage) OpenTorrent(ctx context.Context, info *metainfo.Info, h metainfo.Hash) (storage.TorrentImpl, error) {
	t, e := s.ClientImplCloser.OpenTorrent(ctx, info, h)
	if e == nil {
		piece := t.Piece
		t.Piece = func(p metainfo.Piece) storage.PieceImpl { return reservedPiece{piece(p), s.budget} }
	}
	return t, e
}

// Each selected file owns its boundary pieces. Removing one episode never
// invalidates the last/first verified piece of a neighbouring, offline episode.
type download struct {
	Hash     string `json:"hash"`
	Index    int    `json:"index"`
	Name     string `json:"name"`
	Size     int64  `json:"size"`
	Have     int64  `json:"have"`
	State    string `json:"state"`
	Order    int64  `json:"order,omitempty"` // nonzero only for an explicit background request
	Retry    int64  `json:"retry,omitempty"`
	Attempts int    `json:"attempts,omitempty"`
	Need     int64  `json:"need,omitempty"`
	Reason   string `json:"reason,omitempty"`
	run      *transfer
}

func mediaKey(hash string, index int) string {
	return "polka-torrent://" + hash + "/" + strconv.Itoa(index)
}
func (d *download) key() string             { return mediaKey(d.Hash, d.Index) }
func (d *download) dir(root string) string  { return filepath.Join(root, d.Hash, strconv.Itoa(d.Index)) }
func (d *download) path(root string) string { return filepath.Join(d.dir(root), "video", d.Name) }
func (d *download) exists(root string) bool {
	st, err := os.Lstat(d.path(root))
	return err == nil && st.Mode().IsRegular() && st.Size() == d.Size
}

func (m *manager) inspect(hash string, index int) (*download, error) {
	if !hashRE.MatchString(hash) || index < 0 {
		return nil, badMetadata
	}
	_, _, info, c, err := readMetadata(filepath.Join(m.metadata, hash+".torrent"), m.formats)
	if err != nil || c.Hash != hash {
		return nil, badMetadata
	}
	for _, v := range c.Videos {
		if v.Index != index {
			continue
		}
		return newDownload(hash, index, info, info.UpvertedFiles()[index]), nil
	}
	return nil, badMetadata
}

func newDownload(hash string, index int, info *metainfo.Info, fi metainfo.FileInfo) *download {
	name := filepath.Base(fi.DisplayPath(info))
	if len(name) > 240 || name == "" || strings.HasPrefix(name, ".") {
		name = "Видео" + filepath.Ext(name)
	}
	if len(name) > 240 {
		name = fmt.Sprintf("Видео-%d", index)
	}
	return &download{Hash: hash, Index: index, Size: fi.Length, Name: name, State: "partial"}
}

type transfer struct {
	client      *torrent.Client
	store       storage.ClientImplCloser
	t           *torrent.Torrent
	f           *torrent.File
	ctx         context.Context
	cancel      context.CancelFunc
	writeError  atomic.Pointer[string]
	readers     sync.WaitGroup
	head        headRecovery
	release     func()
	peers       *recentPeers
	lastAdvance time.Time
	lastData    int64
	speed       speedMeter
}

// Average useful payload over the last few seconds. Verified file bytes
// advance a whole piece at a time, so they are unsuitable as a speedometer.
type speedMeter struct {
	samples [9]struct {
		at    time.Time
		bytes int64
	}
	next, count int
	rate        int64
}

func (s *speedMeter) sample(now time.Time, bytes int64) {
	s.samples[s.next].at, s.samples[s.next].bytes = now, bytes
	s.next = (s.next + 1) % len(s.samples)
	s.count = min(s.count+1, len(s.samples))
	old := s.samples[(s.next+len(s.samples)-s.count)%len(s.samples)]
	if seconds := now.Sub(old.at).Seconds(); seconds >= 1 {
		s.rate = int64(float64(bytes-old.bytes) / seconds)
	}
}

func (m *manager) activate(d *download) error {
	if d.run != nil || d.State == "complete" {
		return nil
	}
	_, mi, info, c, err := readMetadata(filepath.Join(m.metadata, d.Hash+".torrent"), m.formats)
	if err != nil || c.Hash != d.Hash {
		return badMetadata
	}
	dir := d.dir(m.root)
	if err = os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	pc, err := storage.NewDefaultPieceCompletionForDir(dir)
	if err != nil {
		return err
	}
	n := 0
	st := storage.NewFileOpts(storage.NewFileClientOpts{ClientBaseDir: dir, DisableMmap: true,
		UsePartFiles: g.Some(false), PieceCompletion: pc, FilePathMaker: func(storage.FilePathMakerOpts) string {
			i := n
			n++
			if i == d.Index {
				return filepath.Join("video", d.Name)
			}
			return filepath.Join(".edges", strconv.Itoa(i))
		}})
	cfg := torrent.NewDefaultClientConfig()
	cfg.DefaultStorage = reservedStorage{st, &m.budget}
	cfg.ListenPort = 0
	cfg.NoDefaultPortForwarding = true
	cfg.DisableWebtorrent = true
	cfg.Slogger = slog.New(slog.NewTextHandler(io.Discard, nil))
	r := &transfer{store: st, lastAdvance: time.Now()}
	r.head.attach(&cfg.Callbacks)
	private := info.Private != nil && *info.Private
	if private {
		cfg.NoDHT = true
		cfg.DisablePEX = true
	}
	cl, err := torrent.NewClient(cfg)
	if err != nil {
		st.Close()
		return err
	}
	spec, err := torrent.TorrentSpecFromMetaInfoErr(mi)
	if err != nil {
		cl.Close()
		st.Close()
		return err
	}
	spec.DisableInitialPieceCheck = true // durable verified-piece journal; missing file sizes are checked on open
	spec.DisallowDataDownload = m.Paused
	t, _, err := cl.AddTorrentSpec(spec)
	if err != nil {
		cl.Close()
		st.Close()
		return err
	}
	r.ctx, r.cancel = context.WithCancel(m.ctx)
	r.client = cl
	r.t = t
	r.f = t.Files()[d.Index]
	t.SetOnWriteChunkError(func(err error) { msg := err.Error(); r.writeError.Store(&msg) })
	if !private {
		r.peers = &recentPeers{dir: m.root, hash: d.Hash}
		r.peers.connect(t)
	}
	d.run = r
	r.f.Download()
	return nil
}

func (d *download) endHints() {
	if r := d.run; r != nil && r.release != nil {
		r.head.wanted.Store(0)
		r.release()
		r.release = nil
	}
}
func (d *download) halt() {
	r := d.run
	if r == nil {
		return
	}
	r.cancel()
	r.readers.Wait()
	d.endHints()
	if r.peers != nil {
		r.peers.remember(r.t)
	}
	r.client.Close()
	r.store.Close()
	d.run = nil
}

// Only verified pieces count towards offline availability. Byte estimates
// start at the demuxer's reported read position and stop at the first hole.
func (d *download) measure(pos int64) (ahead int64) {
	var at, have int64
	for _, p := range d.run.f.State() {
		if p.Complete {
			have += p.Bytes
			if pos >= at && pos < at+p.Bytes {
				ahead += at + p.Bytes - pos
				pos = at + p.Bytes
			}
		}
		at += p.Bytes
	}
	d.Have = have
	return
}

var errSpace = errors.New("Загрузка на паузе: оставьте не менее 2 ГиБ свободного места.")
