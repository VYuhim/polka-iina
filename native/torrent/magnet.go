package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"os/exec"
	"strings"
	"time"

	"github.com/anacrolix/torrent"
	"github.com/anacrolix/torrent/metainfo"
	"github.com/anacrolix/torrent/storage"
	"github.com/anacrolix/torrent/storage/disabled"
)

// The library's disabled store predates the context argument to OpenTorrent.
type metadataOnlyStorage struct{}

func (metadataOnlyStorage) OpenTorrent(_ context.Context, info *metainfo.Info, hash metainfo.Hash) (storage.TorrentImpl, error) {
	return disabled.Client{}.OpenTorrent(info, hash)
}

func clipboardMagnet() (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/usr/bin/pbpaste", "-Prefer", "txt")
	cmd.Env = append(cmd.Environ(), "LC_ALL=en_US.UTF-8")
	unavailable := errors.New("Не удалось прочитать буфер обмена. Вставьте magnet-ссылку с помощью ⌘V.")
	out, err := cmd.StdoutPipe()
	if err != nil || cmd.Start() != nil {
		return "", unavailable
	}
	// The clipboard can contain a whole document rather than a URL.
	const maxLinkSize = 128 << 10
	data, err := io.ReadAll(io.LimitReader(out, maxLinkSize+1))
	out.Close()
	waitErr := cmd.Wait()
	if len(data) > maxLinkSize {
		return "", errors.New("Скопируйте только magnet-ссылку.")
	}
	if err != nil || waitErr != nil {
		return "", unavailable
	}
	uri := strings.TrimSpace(string(data))
	if !strings.HasPrefix(strings.ToLower(uri), "magnet:?") {
		return "", errors.New("В буфере обмена нет magnet-ссылки.")
	}
	return uri, nil
}

func importMagnet(uri, dir, formats string) error {
	spec, err := torrent.TorrentSpecFromMagnetUri(uri)
	if err != nil || (spec.InfoHash.IsZero() && !spec.InfoHashV2.Ok) {
		return errors.New("Некорректная magnet-ссылка. Скопируйте полную ссылку на раздачу.")
	}
	cfg := torrent.NewDefaultClientConfig()
	cfg.DefaultStorage = metadataOnlyStorage{}
	cfg.ListenPort = 0
	cfg.NoDefaultPortForwarding = true
	cfg.DisableWebtorrent = true
	cfg.NoUpload = true
	cfg.Slogger = slog.New(slog.NewTextHandler(io.Discard, nil))
	client, err := torrent.NewClient(cfg)
	if err != nil {
		return errors.New("Не удалось запустить торрент-движок. Проверьте доступ IINA к сети.")
	}
	defer client.Close()
	spec.DisallowDataDownload = true
	spec.DisableInitialPieceCheck = true
	t, _, err := client.AddTorrentSpec(spec)
	if err != nil {
		return errors.New("Не удалось открыть magnet-ссылку.")
	}

	timeout := time.NewTimer(90 * time.Second)
	defer timeout.Stop()
	timedOut := errors.New("За 90 секунд не удалось получить метаданные раздачи. Попробуйте позже или добавьте файл .torrent.")
	select {
	case <-timeout.C:
		return timedOut
	case <-t.GotInfo():
	}
	info := t.Info()
	mi := t.Metainfo()
	// BEP 52 peers send piece layers separately, after the file list.
	for info.HasV2() && !hasPieceLayers(info, mi) {
		select {
		case <-timeout.C:
			return timedOut
		case <-time.After(time.Second):
			mi = t.Metainfo()
		}
	}
	var b bytes.Buffer
	if err := mi.Write(&b); err != nil {
		return badMetadata
	}
	data, _, _, c, err := parseMetadata(b.Bytes(), formats)
	if err != nil {
		return err
	}
	return saveTorrent(dir, data, c)
}

func hasPieceLayers(info *metainfo.Info, mi metainfo.MetaInfo) bool {
	for f := range info.UpvertedFilesIter() {
		if f.Length > info.PieceLength && f.PiecesRoot.Ok {
			if _, ok := mi.PieceLayers[string(f.PiecesRoot.Value[:])]; !ok {
				return false
			}
		}
	}
	return true
}
