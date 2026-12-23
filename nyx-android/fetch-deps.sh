#!/bin/bash
# Downloads the speech library and models (about 72 MB) once, outside iCloud and git. Checksums are pinned.
set -euo pipefail
D="${NYX_ANDROID_CACHE:-$HOME/.cache/nyx-android}"; R=https://github.com/k2-fsa/sherpa-onnx/releases/download
mkdir -p "$D/libs" "$D/assets"
get() { # url, sha256, file
  [ -f "$3" ] && echo "$2  $3" | shasum -a 256 -c - >/dev/null 2>&1 && return
  curl -fsSL -o "$3.part" "$1"; echo "$2  $3.part" | shasum -a 256 -c - >/dev/null || { echo "bad checksum: $1"; exit 1; }
  mv "$3.part" "$3"
}
get $R/v2.0.4/sherpa-onnx-2.0.4.aar 1a0408dd0b315e20c2f7a340476c56e5581e923f44e0dc38e9f7750640905efc "$D/libs/sherpa-onnx.aar" &
get $R/asr-models/silero_vad.onnx 9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6 "$D/assets/silero_vad.onnx" &
get $R/kws-models/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01.tar.bz2 f170013b4716e41b62b9bfd809687c207cef798ef9bc6534d524e17af9b6561a "$D/kws.tar.bz2" &
for j in $(jobs -p); do wait "$j"; done
M=sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01; T="$(mktemp -d)"
tar xjf "$D/kws.tar.bz2" -C "$T"
for p in encoder decoder joiner; do cp "$T/$M/$p-epoch-12-avg-2-chunk-16-left-64.int8.onnx" "$D/assets/kws-$p.onnx"; done
cp "$T/$M/tokens.txt" "$D/assets/kws-tokens.txt"
# "HEY NIX" in the model's own word pieces: that is how "hey Nyx" sounds to it
echo '▁HE Y ▁ N I X @HEY_NYX' > "$D/assets/kws-keywords.txt"
rm -r "$T"; echo "ready: $D"
