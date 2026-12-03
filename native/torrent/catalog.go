package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unicode"

	"github.com/anacrolix/torrent/metainfo"
)

type video struct {
	Index   int    `json:"index"`
	Title   string `json:"title"`
	Section string `json:"section"`
}

type catalog struct {
	Hash   string  `json:"hash"`
	Name   string  `json:"name"`
	Videos []video `json:"videos"`
}

var badMetadata = errors.New("Не получилось прочитать раздачу. Выберите исправный файл .torrent.")

const maxMetadataBytes = 32 << 20

func label(s string) string {
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || r == '\u2028' || r == '\u2029' {
			return ' '
		}
		return r
	}, s))
}

func readMetadata(path, formats string) ([]byte, *metainfo.MetaInfo, *metainfo.Info, catalog, error) {
	var c catalog
	f, err := os.Open(path)
	if err != nil {
		return nil, nil, nil, c, errors.New("Торрент-файл недоступен. Выберите его заново.")
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() || st.Size() > maxMetadataBytes {
		return nil, nil, nil, c, badMetadata
	}
	b, err := io.ReadAll(io.LimitReader(f, maxMetadataBytes+1))
	if err != nil {
		return nil, nil, nil, c, badMetadata
	}
	return parseMetadata(b, formats)
}

func parseMetadata(b []byte, formats string) ([]byte, *metainfo.MetaInfo, *metainfo.Info, catalog, error) {
	var c catalog
	if len(b) > maxMetadataBytes {
		return nil, nil, nil, c, badMetadata
	}
	mi, err := metainfo.Load(bytes.NewReader(b))
	if err != nil {
		return nil, nil, nil, c, badMetadata
	}
	info, err := mi.UnmarshalInfo()
	if err != nil || info.PieceLength <= 0 || info.PieceLength > 64<<20 || (!info.HasV1() && !info.HasV2()) {
		return nil, nil, nil, c, badMetadata
	}
	if info.HasV2() {
		if info.PieceLength < 16384 || info.PieceLength&(info.PieceLength-1) != 0 ||
			info.FileTree.Validate() != nil || metainfo.ValidatePieceLayers(mi.PieceLayers, &info.FileTree, info.PieceLength) != nil {
			return nil, nil, nil, c, badMetadata
		}
	}
	if info.HasV1() {
		total := int64(0)
		for fi := range info.UpvertedV1Files() {
			if fi.Length < 0 || fi.Length > (1<<52)-total {
				return nil, nil, nil, c, badMetadata
			}
			total += fi.Length
		}
		if int64(len(info.Pieces)) != 20*((total+info.PieceLength-1)/info.PieceLength) {
			return nil, nil, nil, c, badMetadata
		}
		c.Hash = mi.HashInfoBytes().HexString()
	} else {
		sum := sha256.Sum256(mi.InfoBytes)
		c.Hash = hex.EncodeToString(sum[:])
	}
	accepted := make(map[string]bool)
	for _, ext := range strings.Fields(formats) {
		accepted["."+ext] = true
	}
	c.Name = label(info.BestName())
	if c.Name == "" || c.Name == metainfo.NoName {
		c.Name = "Раздача " + c.Hash[:8]
	}
	index := -1
	for fi := range info.UpvertedFilesIter() {
		index++ // Keep the engine's original index, including skipped files.
		if fi.Length <= 0 || strings.ContainsAny(fi.Attr, "pl") || len(fi.SymlinkPath) != 0 {
			continue
		}
		parts := strings.Split(fi.DisplayPath(&info), "/")
		name := parts[len(parts)-1]
		ext := filepath.Ext(name)
		if !accepted[strings.ToLower(ext)] {
			continue
		}
		title := label(strings.TrimSuffix(name, ext))
		if title == "" {
			title = label(name)
		}
		c.Videos = append(c.Videos, video{index, title, label(strings.Join(parts[:len(parts)-1], "/"))})
		if len(c.Videos) > 3000 {
			return nil, nil, nil, c, errors.New("В раздаче больше 3000 видео. Выберите раздачу одного сезона.")
		}
	}
	if len(c.Videos) == 0 {
		return nil, nil, nil, c, errors.New("В раздаче нет видеофайлов, которые можно открыть в IINA.")
	}
	if !info.IsDir() {
		c.Name = c.Videos[0].Title
	}
	return b, mi, &info, c, nil
}

func writeAtomic(dir, name string, data []byte) error {
	f, err := os.CreateTemp(dir, ".import-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), filepath.Join(dir, name))
}

func importTorrent(source, dir, formats string) error {
	data, _, _, c, err := readMetadata(source, formats)
	if err != nil {
		return err
	}
	return saveTorrent(dir, data, c)
}

func saveTorrent(dir string, data []byte, c catalog) error {
	index, err := json.Marshal(c)
	if err != nil || os.MkdirAll(dir, 0700) != nil ||
		writeAtomic(dir, c.Hash+".torrent", data) != nil || writeAtomic(dir, c.Hash+".json", index) != nil {
		return errors.New("Не удалось сохранить раздачу в медиатеке.")
	}
	// Large, Unicode catalogs go through the atomic file: IINA decodes stdout
	// callbacks as individual UTF-8 strings, even across a character boundary.
	return emit(map[string]string{"hash": c.Hash})
}
