// Audited compatibility patches for the pinned full-player bundle. Preserve upstream notices.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
const root = new URL('../node_modules/movi-player/', import.meta.url);
const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
if (pkg.version !== '0.4.1') throw new Error('Review Marquee compatibility patches for this Movi version');
const file = new URL('dist/player.js', root);
let code = readFileSync(file, 'utf8');
let changed = false;
function patch(name, from, to) {
  if (code.split(to).length === 2) return;
  if (code.split(from).length !== 2) throw new Error(`Movi ${name} patch no longer matches`);
  code = code.replace(from, to); changed = true;
}
const gain = 'this.volume = Math.max(0, Math.min(2, A2)), this.gainNode && !this._muted && !this._fadingOut';
patch('audio gain', gain, gain.replace('Math.min(2,', 'Math.min(4,'));
const subtitle = `this.subtitleDecoder.decode(j4.data, j4.timestamp, j4.keyframe, A7).catch((A8) => {
                v.error(ts, "Subtitle decode error", A8);
              });`;
// FFmpeg subtitle output belongs to a single decoder context. Consume each bitmap before another
// packet can overwrite it. Resume the existing demux loop only if the source/seek generation survives.
patch('subtitle serialization', subtitle, `await ${subtitle}
              if (t2 !== this.seekSessionId || n2 !== this._demuxerGeneration) return;`);
// The C bridge treats an exactly-zero double PTS as missing. A positive epsilon survives
// that sentinel check and still rounds to the correct integer timestamp of zero in WASM.
patch('zero subtitle PTS',
  'this.bindings.decodeSubtitle(this.currentTrack.id, A2, t2, b2)',
  'this.bindings.decodeSubtitle(this.currentTrack.id, A2, t2 === 0 ? Number.EPSILON : t2, b2)');
if (changed) {
  writeFileSync(file, code);
  try { renameSync(new URL('../.vite', root), new URL(`../.vite-pre-fusion-${Date.now()}`, root)); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
