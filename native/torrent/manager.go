package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

var hashRE = regexp.MustCompile(`^(?:[a-f0-9]{40}|[a-f0-9]{64})$`)

type catalogState struct {
	Jobs   map[string]*download `json:"jobs"`
	Paused bool                 `json:"paused"`
	Next   int64                `json:"next"`
}
type manager struct {
	catalogState
	mu                                 sync.Mutex
	budget                             diskBudget
	ctx                                context.Context
	metadata, formats, root, box, host string
	view, bg                           *download
	token, session                     string
	pos                                int64
	healthy, shown                     bool
	start, lastStartup                 time.Time
	lastUseful, lastServed             int64
	served                             atomic.Int64
	ahead                              int64
	startup                            *startupStatus
	issue                              string
	dirty                              bool
	lastSave                           time.Time
	lastSnapshot                       string
}
type command struct {
	Op, Hash, Session string
	Index             int
	Indices           []int
	Pos               int64
	Healthy           bool
}
type reply struct {
	Base  string `json:"base,omitempty"`
	Error string `json:"error,omitempty"`
	Added int    `json:"added,omitempty"`
}

func (m *manager) get(hash string, i int) (*download, error) {
	k := mediaKey(hash, i)
	d := m.Jobs[k]
	if d == nil {
		var err error
		d, err = m.inspect(hash, i)
		if err != nil {
			return nil, err
		}
		m.Jobs[k] = d
		m.dirty = true
	}
	if d.State == "complete" && !d.exists(m.root) {
		d.halt()
		d.State = "missing"
		d.Have = 0
		m.dirty = true
	}
	return d, nil
}
func (m *manager) stopView() {
	if d := m.view; d != nil {
		if d.run != nil {
			d.measure(0)
			d.halt()
		}
		if d.State == "playing" {
			d.State = "partial"
		}
		m.dirty = true
	}
	m.view = nil
	m.session = ""
	m.token = ""
	m.issue = ""
	m.startup = nil
	m.ahead = 0
}
func (m *manager) stopBG() {
	if d := m.bg; d != nil {
		if d != m.view {
			if d.run != nil {
				d.measure(0)
			}
			d.halt()
		}
		if d.State == "loading" {
			d.State = "queued"
		}
		m.bg = nil
		m.dirty = true
	}
}
func (m *manager) selectVideo(d *download) error {
	if m.bg == d {
		m.bg = nil
	} else {
		m.stopBG()
	}
	if d.State == "missing" {
		return errors.New("Файл перемещён или удалён. Выберите «Загрузить» в меню видео.")
	}
	if err := m.activate(d); err != nil {
		return err
	}
	m.view = d
	m.pos = -1
	m.ahead = 0
	m.shown = false
	m.healthy = false
	m.issue = ""
	m.startup = nil
	m.start = time.Now()
	m.lastStartup = m.start
	m.lastUseful = 0
	m.served.Store(0)
	m.lastServed = 0
	if r := d.run; r != nil {
		d.State = "playing"
		r.head.wanted.Store(int64(r.f.BeginPieceIndex()) + 1)
		r.release = primeContainer(r.t, r.f)
	}
	m.dirty = true
	return nil
}

func (m *manager) apply(c command) (reply, error) {
	switch c.Op {
	case "enqueue-batch":
		if !hashRE.MatchString(c.Hash) || len(c.Indices) == 0 || len(c.Indices) > 3000 {
			return reply{}, badMetadata
		}
		_, _, info, cat, err := readMetadata(filepath.Join(m.metadata, c.Hash+".torrent"), m.formats)
		if err != nil || cat.Hash != c.Hash {
			return reply{}, badMetadata
		}
		valid := make(map[int]bool, len(cat.Videos))
		for _, v := range cat.Videos {
			valid[v.Index] = true
		}
		for _, i := range c.Indices {
			if !valid[i] {
				return reply{}, badMetadata
			}
		}
		files := info.UpvertedFiles()
		added := 0
		for _, i := range c.Indices {
			key := mediaKey(c.Hash, i)
			if m.Jobs[key] == nil {
				m.Jobs[key] = newDownload(c.Hash, i, info, files[i])
			}
			d, _ := m.get(c.Hash, i) // already validated and present; also detects files moved in Finder
			if m.enqueue(d) {
				added++
			}
		}
		return reply{Added: added}, nil
	case "refresh":
		for _, d := range m.Jobs {
			if d.Hash == c.Hash && d.State == "complete" && !d.exists(m.root) {
				_, _ = m.get(d.Hash, d.Index)
			}
		}
		return reply{}, nil
	case "close":
		if c.Session == m.session {
			m.stopView()
		}
		return reply{}, nil
	case "displayed", "buffer":
		if c.Session == m.session && m.view != nil && c.Index == m.view.Index {
			if c.Op == "displayed" {
				m.shown = true
				m.startup = nil
				m.view.endHints()
			} else {
				m.pos = c.Pos
				m.healthy = c.Healthy
			}
		}
		return reply{}, nil
	case "resume":
		if n, e := freeBytes(m.root); e != nil || n < diskReserve+8<<20 {
			return reply{}, errSpace
		}
		m.Paused = false
		m.dirty = true
		if m.view != nil && m.view.run != nil {
			m.view.Reason = ""
			m.view.run.writeError.Store(nil)
			m.view.run.t.AllowDataDownload()
			m.lastStartup = time.Now()
		}
		return reply{}, nil
	case "purge", "delete":
		if !hashRE.MatchString(c.Hash) || c.Index < 0 {
			return reply{}, badMetadata
		}
		for k, d := range m.Jobs {
			if d.Hash != c.Hash || (c.Op == "delete" && d.Index != c.Index) {
				continue
			}
			if d == m.view {
				m.stopView()
			}
			if d == m.bg {
				m.stopBG()
			}
			d.halt()
			if err := os.RemoveAll(d.dir(m.root)); err != nil {
				return reply{}, err
			}
			delete(m.Jobs, k)
			m.dirty = true
		}
		if c.Op == "purge" {
			return reply{}, os.RemoveAll(filepath.Join(m.root, c.Hash))
		}
		return reply{}, nil
	}
	d, err := m.get(c.Hash, c.Index)
	if err != nil {
		return reply{}, err
	}
	switch c.Op {
	case "open", "select":
		if c.Op == "select" && (m.session != c.Session || m.view == nil || m.view.Hash != c.Hash) {
			return reply{}, errors.New("Сеанс уже закрыт.")
		}
		if c.Op == "select" && m.view == d {
			return reply{}, nil
		}
		token := m.token
		m.stopView()
		if err = m.selectVideo(d); err != nil {
			return reply{}, err
		}
		if c.Op == "open" {
			var b [16]byte
			rand.Read(b[:])
			token = hex.EncodeToString(b[:])
		}
		m.token = token
		m.session = c.Session
		return reply{Base: "http://" + m.host + "/" + token + "/"}, nil
	case "enqueue":
		m.enqueue(d)
	case "dequeue":
		if m.bg == d {
			m.stopBG()
		}
		d.Order = 0
		d.Retry = 0
		d.Attempts = 0
		if d != m.view && d.State != "complete" {
			d.State = "partial"
		}
		m.dirty = true
	default:
		return reply{}, errors.New("Неизвестная команда загрузки.")
	}
	return reply{}, nil
}

func (m *manager) enqueue(d *download) bool {
	if d.State == "complete" || d.Order != 0 {
		return false
	}
	if d.State == "missing" || d.State == "error" {
		d.State = "partial"
		d.Reason = ""
	}
	m.Next++
	d.Order = m.Next
	m.dirty = true
	return true
}

func (m *manager) schedule(now time.Time) {
	if m.Paused || (m.view != nil && m.view.State != "complete" && !m.healthy) {
		m.stopBG()
		return
	}
	if m.bg != nil {
		return
	}
	var pick *download
	for _, d := range m.Jobs {
		if d.Order == 0 || d == m.view || d.Retry > now.Unix() || d.State == "complete" || d.State == "error" {
			continue
		}
		if pick == nil || d.Order < pick.Order {
			pick = d
		}
	}
	if pick == nil {
		return
	}
	if err := m.activate(pick); err != nil {
		pick.State = "error"
		pick.Reason = err.Error()
		pick.Order = 0
		m.dirty = true
		return
	}
	m.bg = pick
	pick.State = "loading"
	pick.Retry = 0
	m.dirty = true
}
func (m *manager) sample(now time.Time) {
	space, err := freeBytes(m.root)
	if (m.view != nil && m.view.State != "complete" || m.bg != nil) && (err != nil || space <= diskReserve+8<<20) {
		if !m.Paused {
			m.Paused = true
			m.dirty = true
		}
	}
	for _, d := range []*download{m.view, m.bg} {
		if d == nil || d.run == nil {
			continue
		}
		r := d.run
		if e := r.writeError.Swap(nil); e != nil {
			m.Paused = true
			d.Reason = *e
			m.dirty = true
		}
		if m.Paused {
			r.t.DisallowDataDownload()
		}
		pos := int64(-1)
		if d == m.view {
			pos = m.pos
		}
		ahead := d.measure(pos)
		if d == m.view {
			m.ahead = ahead
		}
		d.Need = max(int64(0), d.Size-d.Have+diskReserve-space)
		if d.Have == d.Size && d.exists(m.root) {
			if d.State != "complete" {
				m.dirty = true
			}
			d.State = "complete"
			d.Order = 0
			d.Retry = 0
			d.Need = 0
			if d == m.bg {
				m.stopBG()
			}
			continue
		}
		stats := r.t.Stats()
		bytes := stats.BytesReadUsefulData.Int64()
		if m.Paused {
			r.speed = speedMeter{}
		} else {
			r.speed.sample(now, bytes)
		}
		if bytes > r.lastData {
			r.lastAdvance = now
			d.Attempts = 0
		}
		r.lastData = bytes
		if d == m.bg && !m.Paused && now.Sub(r.lastAdvance) >= 90*time.Second {
			m.stopBG()
			d.Attempts++
			delay := 2 * time.Minute
			if d.Attempts > 1 {
				delay = 3 * time.Minute
			}
			d.Retry = now.Add(delay).Unix()
			d.State = "waiting"
			continue
		}
		if d != m.view || m.shown {
			continue
		}
		i := r.f.BeginPieceIndex()
		goal := r.t.Info().Piece(i).Length()
		have := goal - r.t.PieceBytesMissing(i)
		if stats.ActivePeers > 1 {
			r.head.retry(r.t, goal-have, goal, now)
		}
		phase := "discovery"
		switch {
		case r.t.PieceState(i).Complete:
			phase = "open"
		case have >= goal:
			phase = "verify"
		case stats.ActivePeers > 0 || have > 0:
			phase = "buffer"
		case stats.TotalPeers > 0:
			phase = "connect"
		}
		served := m.served.Load()
		if bytes != m.lastUseful || served != m.lastServed || m.Paused {
			m.lastStartup = now
		}
		m.startup = &startupStatus{"status", phase, stats.ActivePeers, stats.TotalPeers, have, goal, max(int64(0), bytes-m.lastUseful), int(now.Sub(m.start).Seconds())}
		m.lastUseful = bytes
		m.lastServed = served
		if now.Sub(m.lastStartup) >= 90*time.Second {
			m.issue = "Нет новых данных для открытия видео уже 90 секунд. Попробуйте позже или выберите другую раздачу."
		}
	}
	m.schedule(now)
}
func (m *manager) publish() error {
	// Live telemetry belongs to this transfer, never to the persisted queue.
	type liveJob struct {
		*download
		Rate  int64 `json:"rate,omitempty"`
		Timed bool  `json:"timed,omitempty"`
	}
	jobs := make(map[string]liveJob, len(m.Jobs))
	for k, d := range m.Jobs {
		j := liveJob{download: d}
		if r := d.run; r != nil && !m.Paused && (d.State == "playing" || d.State == "loading") {
			j.Rate = r.speed.rate
			j.Timed = r.speed.count >= 4
		}
		jobs[k] = j
	}
	s := map[string]any{"jobs": jobs, "paused": m.Paused, "session": m.session, "ahead": m.ahead, "pos": m.pos, "startup": m.startup, "issue": m.issue}
	if m.view != nil {
		s["key"] = m.view.key()
	}
	b, err := json.Marshal(s)
	if err != nil {
		return err
	}
	if string(b) == m.lastSnapshot {
		return nil
	}
	if err := writeAtomic(m.box, "state", b); err != nil {
		return err
	}
	m.lastSnapshot = string(b)
	return nil
}
func (m *manager) save() error {
	b, e := json.Marshal(m.catalogState)
	if e != nil {
		return e
	}
	e = writeAtomic(m.root, "library.json", b)
	if e == nil {
		m.dirty = false
		m.lastSave = time.Now()
	}
	return e
}

func (m *manager) handleHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Host != m.host || (r.Method != "GET" && r.Method != "HEAD") {
		http.NotFound(w, r)
		return
	}
	parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/"), "/")
	if len(parts) != 2 {
		http.NotFound(w, r)
		return
	}
	i, err := strconv.Atoi(parts[1])
	if err != nil {
		http.NotFound(w, r)
		return
	}
	// Playlist on_load selects the new episode over IPC. A new range can arrive first.
	for until := time.Now().Add(8 * time.Second); ; {
		m.mu.Lock()
		d := m.view
		if d == nil || m.token != parts[0] {
			m.mu.Unlock()
			http.NotFound(w, r)
			return
		}
		if d.Index == i {
			if d.State == "complete" && d.exists(m.root) {
				f, e := os.Open(d.path(m.root))
				m.mu.Unlock()
				if e != nil {
					http.NotFound(w, r)
					return
				}
				defer f.Close()
				http.ServeContent(w, r, d.Name, time.Time{}, f)
				return
			}
			tr := d.run
			if tr == nil {
				m.mu.Unlock()
				http.NotFound(w, r)
				return
			}
			reader := tr.f.NewReader()
			ctx, cancel := context.WithCancel(r.Context())
			stop := context.AfterFunc(tr.ctx, func() { cancel(); _ = http.NewResponseController(w).SetWriteDeadline(time.Now()) })
			reader.SetContext(ctx)
			reader.SetReadaheadFunc(readAhead(tr.t.Info().PieceLength))
			tr.readers.Add(1)
			m.mu.Unlock()
			defer func() { stop(); cancel(); reader.Close(); tr.readers.Done() }()
			http.ServeContent(streamResponse{w, &m.served}, r, d.Name, time.Time{}, reader)
			return
		}
		m.mu.Unlock()
		if time.Now().After(until) {
			http.NotFound(w, r)
			return
		}
		select {
		case <-r.Context().Done():
			return
		case <-time.After(50 * time.Millisecond):
		}
	}
}

func manage(ctx context.Context, metadata, formats, root, box string) error {
	for _, p := range []string{root, box} {
		if err := os.MkdirAll(p, 0700); err != nil {
			return err
		}
	}
	lock, err := os.OpenFile(filepath.Join(root, "lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return errors.New("Загрузки уже открыты другой копией IINA.")
	}
	m := manager{metadata: metadata, formats: formats, root: root, box: box, ctx: ctx}
	m.budget.dir = root
	m.Jobs = make(map[string]*download)
	if b, e := os.ReadFile(filepath.Join(root, "library.json")); e == nil {
		if json.Unmarshal(b, &m.catalogState) != nil || m.Jobs == nil {
			return errors.New("Повреждён каталог загрузок. Загруженные файлы сохранены.")
		}
		for k, d := range m.Jobs {
			if d == nil || !hashRE.MatchString(d.Hash) || d.Index < 0 || k != d.key() || d.Name == "" || filepath.Base(d.Name) != d.Name || d.Name == "." || d.Name == ".." {
				return badMetadata
			}
			if d.State == "complete" && !d.exists(root) {
				d.State = "missing"
				d.Have = 0
			}
			if d.State == "playing" || d.State == "loading" {
				d.State = "partial"
			}
		}
	} else if !os.IsNotExist(e) {
		return e
	}
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	m.host = l.Addr().String()
	server := http.Server{Handler: http.HandlerFunc(m.handleHTTP), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: time.Minute}
	go server.Serve(l)
	defer func() {
		server.Close()
		m.mu.Lock()
		defer m.mu.Unlock()
		m.stopView()
		m.stopBG()
		_ = m.save()
	}()
	tick := time.NewTicker(125 * time.Millisecond)
	defer tick.Stop()
	next := 1
	last := time.Time{}
	parent := os.Getppid()
	for {
		m.mu.Lock()
		changed := false
		for {
			name := fmt.Sprintf("in-%d", next)
			p := filepath.Join(box, name)
			b, e := os.ReadFile(p)
			if os.IsNotExist(e) {
				break
			}
			if e != nil {
				m.mu.Unlock()
				return e
			}
			var c command
			if json.Unmarshal(b, &c) != nil {
				break
			}
			r, e := m.apply(c)
			if e != nil {
				r.Error = e.Error()
			}
			if m.dirty {
				if e = m.save(); e != nil {
					m.mu.Unlock()
					return e
				}
			}
			out, _ := json.Marshal(r)
			if e = writeAtomic(box, fmt.Sprintf("out-%d", next), out); e != nil {
				m.mu.Unlock()
				return e
			}
			os.Remove(p)
			next++
			changed = true
		}
		now := time.Now()
		if now.Sub(last) >= time.Second {
			m.sample(now)
			last = now
			changed = true
			if m.dirty || ((m.view != nil || m.bg != nil) && now.Sub(m.lastSave) >= 10*time.Second) {
				err = m.save()
			}
		}
		if changed && err == nil {
			err = m.publish()
		}
		m.mu.Unlock()
		if err != nil {
			return err
		}
		if os.Getppid() != parent || parent <= 1 {
			return nil
		}
		select {
		case <-ctx.Done():
			return nil
		case <-tick.C:
		}
	}
}
