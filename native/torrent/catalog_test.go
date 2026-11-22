package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCatalogIdentifiesTorrentAndKeepsOriginalVideoIndex(t *testing.T) {
	// Two one-byte files fit in one piece. The first entry isn't playable.
	const metadata = "d4:infod5:filesld6:lengthi1e4:pathl8:note.txteed6:lengthi1e4:pathl6:Season5:2.MKVeee" +
		"4:name4:Show12:piece lengthi16384e6:pieces20:01234567890123456789ee"
	path := filepath.Join(t.TempDir(), "show.torrent")
	if err := os.WriteFile(path, []byte(metadata), 0600); err != nil {
		t.Fatal(err)
	}

	_, _, _, c, err := readMetadata(path, "mkv mp4")

	if err != nil {
		t.Fatal(err)
	}
	const infoHash = "b4160db8348c9a1ea56650a624c0c584b0b30d0c"
	if c.Hash != infoHash {
		t.Errorf("info hash = %q; want %q", c.Hash, infoHash)
	}
	want := video{Index: 1, Title: "2", Section: "Season"}
	if len(c.Videos) != 1 || c.Videos[0] != want {
		t.Fatalf("videos = %+v; want [%+v]", c.Videos, want)
	}
}
