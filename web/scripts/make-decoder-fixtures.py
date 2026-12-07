#!/usr/bin/env python3
"""Generate small decoder/layout/subtitle regression samples. These are synthetic, not real 4K HDR evidence.
Usage: FFMPEG=/path/to/ffmpeg python3 scripts/make-decoder-fixtures.py [output-directory]
"""
import json
import os
from pathlib import Path
import subprocess
import sys

out = Path(sys.argv[1] if len(sys.argv) > 1 else "bench-media/decoder-fixtures").resolve()
out.mkdir(parents=True, exist_ok=True)
ffmpeg = os.environ.get("FFMPEG", "ffmpeg")

def run(*args):
    subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "warning", "-y", *args], check=True)

# Distinct channel tones make center/dialogue and surround routing diagnosable.
# A 10ms pulse at each second coincides with a white video flash for loopback sync measurement.
tones = "|".join(f"if(lt(mod(t,1),0.01),0.25*sin(2*PI*{hz}*t),0)" for hz in [220,330,440,55,550,660,770,880])
audio = f"aevalsrc=exprs='{tones}':s=48000:d=12:c=7.1"
(out / "styled.ass").write_text("""[Script Info]
ScriptType: v4.00+
PlayResX: 1280
PlayResY: 720
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,52,&H0000FFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,3,1,2,20,20,35,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:04.00,Default,,0,0,0,,{\\pos(640,620)\\b1}Styled ASS center dialogue
Dialogue: 0,0:00:06.00,0:00:10.00,Default,,0,0,0,,{\\an8\\c&H00FFFF&\\k40}Karaoke {\\k40}timing {\\k40}and style
""")
subprocess.run([sys.executable, str(Path(__file__).with_name("make-pgs.py")), str(out / "bitmap.sup")], check=True)
video = "color=c=black:s=1280x720:r=24:d=12"
run("-f", "lavfi", "-i", video, "-vf", "drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='lt(mod(t,1),0.0417)'", "-an", "-c:v", "libx265", "-preset", "ultrafast", "-crf", "28", "-pix_fmt", "yuv420p10le", "-x265-params", "pools=2:frame-threads=2:log-level=error:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:hdr10=1", str(out / "hevc-pq-video.mkv"))
for codec, extension in [("dca", "dts"), ("truehd", "truehd")]:
    layout = ["-ac", "6"] if codec == "dca" else ["-ac", "2"]
    run("-f", "lavfi", "-i", audio, "-vn", *layout, "-c:a", codec, "-strict", "-2", "-f", extension, str(out / f"layout.{extension}"))
    run("-i", str(out / "hevc-pq-video.mkv"), "-i", str(out / f"layout.{extension}"), "-i", str(out / "styled.ass"), "-i", str(out / "bitmap.sup"), "-map", "0:v", "-map", "1:a", "-map", "2:s", "-map", "3:s", "-c", "copy", "-metadata:s:a:0", "language=eng", "-metadata:s:s:0", "language=eng", "-metadata:s:s:1", "language=eng", str(out / f"hevc-{extension}-ass-pgs.mkv"))
run("-f", "lavfi", "-i", "testsrc2=s=640x360:r=24:d=8", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=8", "-c:v", "libaom-av1", "-cpu-used", "8", "-row-mt", "1", "-threads", "2", "-crf", "40", "-c:a", "libopus", str(out / "av1-opus.mkv"))
manifest = [
    {"generated": True, "id": "generated-hevc-dts-ass-pgs", "file": str(out / "hevc-dts-ass-pgs.mkv"), "video": "hevc", "audio": "dts", "minWidth": 1280},
    {"generated": True, "id": "generated-hevc-truehd-ass-pgs", "file": str(out / "hevc-truehd-ass-pgs.mkv"), "video": "hevc", "audio": "truehd", "minWidth": 1280},
    {"generated": True, "id": "generated-av1-opus", "forceSoftware": True, "file": str(out / "av1-opus.mkv"), "video": "av1", "audio": "opus", "minWidth": 640},
]
(out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
print("Generated regression fixtures and manifest:", out / "manifest.json")
