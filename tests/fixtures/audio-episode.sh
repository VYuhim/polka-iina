#!/bin/sh
# Three distinguishable tones in file order; only the last track is the default.
set -eu
ffmpeg -nostdin -loglevel error -f lavfi -i color=size=64x64:rate=5 \
  -f lavfi -i sine=frequency=330:sample_rate=8000 -f lavfi -i sine=frequency=440:sample_rate=8000 \
  -f lavfi -i sine=frequency=550:sample_rate=8000 -map 0:v -map 1:a -map 2:a -map 3:a \
  -t "${4:-90}" -c:v mpeg4 -c:a pcm_s16le -metadata:s:a:0 "title=${2:-Оригинал}" \
  -metadata:s:a:1 "title=Кубик в Кубе" -metadata:s:a:2 "title=${3:-LostFilm}" \
  -disposition:a:0 "${5:-0}" -disposition:a:1 0 -disposition:a:2 default "$1"
