package main

import (
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/anacrolix/torrent"
	"github.com/anacrolix/torrent/metainfo"
)

func TestLocalMagnetMetadataUsesVerifiedCatalogHash(t *testing.T) {
	const fileTree = "9:file treed8:clip.mkvd0:d6:lengthi1e11:pieces root32:01234567890123456789012345678901eee"
	const common = "12:meta versioni2e4:name8:clip.mkv12:piece lengthi16384e"
	const v2Torrent = "d4:infod" + fileTree + common + "ee"
	const hybridTorrent = "d4:infod" + fileTree + "6:lengthi1e" + common + "6:pieces20:01234567890123456789ee"
	const v2Hash = "ee1138f8732eb84cb3ce133c8f514c419ab85abe38194c946d89e0c6ea980459"
	const hybridV1 = "cb5543abdaa9c1e63284834938cfe6f97e89734e"
	const hybridV2 = "bb7c3ff168bd5097422e733da1312e9202e01d9a54d1c1cb69b40aea3a63f0f5"
	const hybridV1Magnet = "magnet:?xt=urn:btih:" + hybridV1
	const hybridV2Topic = "xt=urn:btmh:1220" + hybridV2

	for _, tt := range []struct {
		name, magnet, filenameHash, contents, wantHash string
	}{
		{"v2", "magnet:?xt=urn:btmh:1220" + v2Hash, v2Hash, v2Torrent, v2Hash},
		{"hybrid by v1", hybridV1Magnet, hybridV1, hybridTorrent, hybridV1},
		{"hybrid by v2", "magnet:?" + hybridV2Topic, hybridV1, hybridTorrent, hybridV1},
		{"hybrid by both hashes", hybridV1Magnet + "&" + hybridV2Topic, hybridV1, hybridTorrent, hybridV1},
		{"conflicting v2 hash", hybridV1Magnet + "&xt=urn:btmh:1220" + v2Hash, hybridV1, hybridTorrent, ""},
		{"unrelated file", hybridV1Magnet, hybridV1, v2Torrent, ""},
		{"corrupt file", hybridV1Magnet, hybridV1, "damaged", ""},
		{"renamed hybrid", "magnet:?" + hybridV2Topic, strings.Repeat("a", 40), hybridTorrent, ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			dir := t.TempDir()
			if err := os.WriteFile(filepath.Join(dir, tt.filenameHash+".torrent"), []byte(tt.contents), 0600); err != nil {
				t.Fatal(err)
			}
			spec, err := torrent.TorrentSpecFromMagnetUri(tt.magnet)
			if err != nil {
				t.Fatal(err)
			}

			data, _, got := localMagnetMetadata(spec, dir, "mkv")

			if tt.wantHash == "" {
				if data != nil {
					t.Fatalf("unexpected local metadata with hash %q", got.Hash)
				}
				return
			}
			if got.Hash != tt.wantHash || string(data) != tt.contents {
				t.Fatalf("matched hash %q, want %q with its original metadata", got.Hash, tt.wantHash)
			}
		})
	}
}

func TestOfflineMagnetImportPreservesInfoAndMergesTrackers(t *testing.T) {
	const hash = "b4160db8348c9a1ea56650a624c0c584b0b30d0c"
	const info = "d5:filesld6:lengthi1e4:pathl8:note.txteed6:lengthi1e4:pathl6:Season5:2.MKVeee" +
		"4:name4:Show12:piece lengthi16384e6:pieces20:01234567890123456789e"
	const primary = "https://primary.test/announce"
	const existing = "https://existing.test/announce"
	const added = "https://new.test/announce"
	dir := t.TempDir()
	path := filepath.Join(dir, hash+".torrent")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	mi := metainfo.MetaInfo{
		Announce: primary, AnnounceList: metainfo.AnnounceList{{existing}}, InfoBytes: []byte(info),
		UrlList: metainfo.UrlList{"https://seed.test/video"},
	}
	err = mi.Write(f)
	closeErr := f.Close()
	if err != nil || closeErr != nil {
		t.Fatalf("write fixture: %v; close: %v", err, closeErr)
	}

	params := url.Values{"xt": {"urn:btih:" + hash}, "tr": {added, existing, added}}
	if err := importMagnet("magnet:?"+params.Encode(), dir, "mkv"); err != nil {
		t.Fatal(err)
	}
	_, saved, _, catalog, err := readMetadata(path, "mkv")
	if err != nil {
		t.Fatal(err)
	}
	if catalog.Hash != hash || string(saved.InfoBytes) != info {
		t.Fatalf("info changed; hash = %q, want %q", catalog.Hash, hash)
	}
	if got, want := saved.UpvertedAnnounceList(), (metainfo.AnnounceList{{existing}, {primary}, {added}}); !slices.EqualFunc(got, want, slices.Equal[[]string]) {
		t.Fatalf("tracker tiers = %q, want %q", got, want)
	}
	if saved.Announce != primary || !slices.Equal(saved.UrlList, mi.UrlList) {
		t.Fatalf("original primary tracker or web seed was lost: %+v", saved)
	}
}
