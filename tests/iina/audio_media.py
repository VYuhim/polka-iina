"""Small, local video fixtures; names and track order are set by the muxer."""
import subprocess


def make_episode(path, tracks):
    args = ["ffmpeg", "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", "color=size=32x32:rate=5"]
    if tracks:
        args += ["-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono"]
    args += ["-map", "0:v"]
    for index, (title, language) in enumerate(tracks):
        args += ["-map", "1:a", f"-metadata:s:a:{index}", f"title={title}",
                 f"-metadata:s:a:{index}", f"language={language}"]
    subprocess.run([*args, "-t", "0.4", "-c:v", "mpeg4", "-c:a", "pcm_s16le", str(path)], check=True)
