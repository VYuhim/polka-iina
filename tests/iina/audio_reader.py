"""Black-box tests for the packaged reader, using the installed IINA's libmpv."""
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from audio_media import make_episode


READER = Path(os.environ.get("POLKA_AUDIO_READER",
                             Path(__file__).resolve().parents[2] / "Polka.iinaplugin/ShelfWindow.app/Contents/MacOS/AudioTracks"))


def read_tracks(path):
    arch = os.environ.get("POLKA_AUDIO_ARCH")
    command = (["arch", "-" + arch] if arch else []) + [str(READER), str(path)]
    return subprocess.run(command, capture_output=True, text=True, timeout=20)


class AudioReaderTests(unittest.TestCase):
    def test_embedded_tracks_in_file_order(self):
        with tempfile.TemporaryDirectory() as directory:
            episode = Path(directory) / "На север.mkv"
            make_episode(episode, [("LostFilm", "rus"), ("Кубик в Кубе", "rus"), ("Оригинал", "eng")])
            result = read_tracks(episode)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["tracks"], [
            {"title": "LostFilm", "lang": "rus"}, {"title": "Кубик в Кубе", "lang": "rus"},
            {"title": "Оригинал", "lang": "eng"},
        ])

    def test_silent_episode_is_a_successful_empty_list_not_a_read_error(self):
        with tempfile.TemporaryDirectory() as directory:
            episode = Path(directory) / "Без звука.mkv"
            make_episode(episode, [])
            silent = read_tracks(episode)
            self.assertEqual(silent.returncode, 0, silent.stderr)
            self.assertEqual(json.loads(silent.stdout), {"tracks": []})
            episode.unlink()
            missing = read_tracks(episode)
            self.assertNotEqual(missing.returncode, 0)
            self.assertIn("error", json.loads(missing.stdout))

    def test_track_names_survive_iina_decoding_each_stdout_chunk_separately(self):
        with tempfile.TemporaryDirectory() as directory:
            episode = Path(directory) / "1.mkv"
            make_episode(episode, [('Студия «Маяк» 🎙', "rus")])
            result = read_tracks(episode)
        self.assertEqual(result.returncode, 0, result.stderr)
        # IINA does not carry an unfinished UTF-8 sequence to the next callback.
        chunks = (bytes([b]).decode("utf-8", errors="replace") for b in result.stdout.encode("utf-8"))
        self.assertEqual(json.loads("".join(chunks))["tracks"][0]["title"], "Студия «Маяк» 🎙")


if __name__ == "__main__":
    unittest.main()
