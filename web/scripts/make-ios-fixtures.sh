#!/usr/bin/env bash
# Synthetic, licence-free media for the iOS validation matrix (docs/FUSION-IOS-VALIDATION.md).
# Output: web/bench-media/ios/ (git-ignored). Requires ffmpeg with x265, SVT-AV1, libvpx, libopus.
set -euo pipefail
out="$(dirname "$0")/../bench-media/ios"; mkdir -p "$out"; cd "$out"
D=${DUR:-20}
v4k="testsrc2=size=3840x2160:rate=24"
v1080="testsrc2=size=1920x1080:rate=24"
tone() { echo "sine=frequency=440:sample_rate=48000,aformat=channel_layouts=$1"; }
mk() { local name=$1; shift; [ -s "$name" ] || ffmpeg -hide_banner -loglevel error -y "$@" -t "$D" "$name"; echo "$name"; }
HDR=(-pix_fmt yuv420p10le -color_primaries bt2020 -color_trc smpte2084 -colorspace bt2020nc
     -x265-params "hdr10=1:repeat-headers=1:master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1):max-cll=1000,400:keyint=48:open-gop=1")
mk h264-aac-1080p.mp4   -f lavfi -i "$v1080" -f lavfi -i "$(tone stereo)" -c:v libx264 -preset veryfast -b:v 8M -c:a aac -movflags +faststart
mk h264-aac-4k.mp4      -f lavfi -i "$v4k"   -f lavfi -i "$(tone stereo)" -c:v libx264 -preset veryfast -b:v 40M -c:a aac
mk hevc10-hdr10-aac-4k-hvc1.mp4 -f lavfi -i "$v4k" -f lavfi -i "$(tone stereo)" -c:v libx265 -preset ultrafast -b:v 40M "${HDR[@]}" -tag:v hvc1 -c:a aac
mk hevc10-hdr10-aac-4k-hev1.mp4 -f lavfi -i "$v4k" -f lavfi -i "$(tone stereo)" -c:v libx265 -preset ultrafast -b:v 40M "${HDR[@]}" -tag:v hev1 -c:a aac
mk hevc10-hdr10-eac3-4k.mov -f lavfi -i "$v4k" -f lavfi -i "$(tone 5.1)" -c:v libx265 -preset ultrafast -b:v 40M "${HDR[@]}" -tag:v hvc1 -c:a eac3
mk hevc10-hdr10-truehd71-4k.mkv -f lavfi -i "$v4k" -f lavfi -i "$(tone 7.1)" -c:v libx265 -preset ultrafast -b:v 60M "${HDR[@]}" -c:a truehd -strict -2
mk hevc10-dts51-4k.mkv  -f lavfi -i "$v4k" -f lavfi -i "$(tone 5.1)" -c:v libx265 -preset ultrafast -b:v 40M "${HDR[@]}" -c:a dca -strict -2
mk hevc10-ac3-4k.ts     -f lavfi -i "$v4k" -f lavfi -i "$(tone 5.1)" -c:v libx265 -preset ultrafast -b:v 40M "${HDR[@]}" -c:a ac3
mk av1-opus-4k.webm     -f lavfi -i "$v4k" -f lavfi -i "$(tone stereo)" -c:v libsvtav1 -preset 12 -b:v 20M -pix_fmt yuv420p10le -c:a libopus
mk av1-flac-1080p.mkv   -f lavfi -i "$v1080" -f lavfi -i "$(tone 5.1)" -c:v libsvtav1 -preset 12 -b:v 8M -c:a flac
mk vp9-opus-4k.webm     -f lavfi -i "$v4k" -f lavfi -i "$(tone stereo)" -c:v libvpx-vp9 -deadline realtime -cpu-used 8 -row-mt 1 -b:v 20M -c:a libopus
mk mpeg2-ac3-1080p.ts   -f lavfi -i "$v1080" -f lavfi -i "$(tone 5.1)" -c:v mpeg2video -b:v 15M -c:a ac3
# Same 4K HEVC streams in Matroska (stream copy) for the native-remux lane.
[ -s hevc10-hdr10-aac-4k.mkv ] || ffmpeg -hide_banner -loglevel error -y -i hevc10-hdr10-aac-4k-hvc1.mp4 -c copy hevc10-hdr10-aac-4k.mkv
[ -s hevc10-hdr10-eac3-4k.mkv ] || ffmpeg -hide_banner -loglevel error -y -i hevc10-hdr10-eac3-4k.mov -c copy hevc10-hdr10-eac3-4k.mkv
# Subtitles: SRT/ASS external, embedded ASS + SRT in MKV.
printf '1\n00:00:01,000 --> 00:00:05,000\nSRT cue one\n\n2\n00:00:06,000 --> 00:00:10,000\nSRT cue two\n' > subs.srt
ffmpeg -hide_banner -loglevel error -y -i subs.srt subs.ass
mk h264-aac-subs-1080p.mkv -f lavfi -i "$v1080" -f lavfi -i "$(tone stereo)" -i subs.ass -i subs.srt -map 0 -map 1 -map 2 -map 3 -c:v libx264 -preset veryfast -b:v 8M -c:a aac -c:s:0 ass -c:s:1 srt
# Large/sustained: 20 s 4K HEVC Main10 HDR10 + TrueHD 7.1 at ~80 Mb/s, stream-copied to LONG minutes.
# Segment is D seconds (default 20); LONG repeats give LONG*D seconds (96 x 20 s = 32 min).
LONG=${LONG:-96}
if [ ! -s sustained-4k-hevc10-truehd.mkv ]; then
  mk seg.mkv -f lavfi -i "$v4k" -f lavfi -i "$(tone 7.1)" -c:v libx265 -preset ultrafast -b:v 80M "${HDR[@]}" -c:a truehd -strict -2
  for _ in $(seq "$LONG"); do echo "file seg.mkv"; done > list.txt
  ffmpeg -hide_banner -loglevel error -y -f concat -safe 0 -i list.txt -c copy sustained-4k-hevc10-truehd.mkv
  rm seg.mkv list.txt
fi
ls -la
