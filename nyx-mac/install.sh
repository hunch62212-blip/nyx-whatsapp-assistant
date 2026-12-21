#!/bin/bash
# Build and (re)install nyx-mac on this Mac. Safe to run again: it keeps the existing token.
#   ./install.sh            control service + voice listener (voice only if ~/.nyx/voice.env exists)
# Runtime lives in ~/.nyx (not iCloud); this folder is only the source.
set -euo pipefail
SRC="$(cd "$(dirname "$0")" && pwd)"
NYX="$HOME/.nyx"; RUN="$NYX/mac"; UID_=$(id -u)
NODE="$(command -v node)"; [ -x "$NODE" ] || { echo "node not found"; exit 1; }
mkdir -p "$RUN" "$NYX/logs"; chmod 700 "$NYX"

echo "building..."
swiftc -O "$SRC/nyxctl.swift" -o "$RUN/nyxctl"
codesign --force -s - --identifier com.nyx.ctl "$RUN/nyxctl" >/dev/null 2>&1 || true
cp "$SRC/server.mjs" "$RUN/server.mjs"

# token for the control service (kept if it already exists)
if ! grep -q '^NYX_MAC_TOKEN=' "$NYX/mac.env" 2>/dev/null; then
  umask 077; echo "NYX_MAC_TOKEN=$(openssl rand -hex 32)" > "$NYX/mac.env"
fi
chmod 600 "$NYX/mac.env"

plist() { # label, program args..., env (key=val ...) via PLIST_ENV
  local label="$1"; shift
  local f="$HOME/Library/LaunchAgents/$label.plist"
  {
    echo '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>'
    echo "<key>Label</key><string>$label</string><key>ProgramArguments</key><array>"
    for a in "$@"; do echo "<string>$a</string>"; done
    echo '</array><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>10</integer>'
    echo "<key>StandardOutPath</key><string>$NYX/logs/$label.log</string><key>StandardErrorPath</key><string>$NYX/logs/$label.log</string>"
    if [ -n "${PLIST_ENV:-}" ]; then
      echo '<key>EnvironmentVariables</key><dict>'
      while IFS='=' read -r k v; do [ -n "$k" ] && echo "<key>$k</key><string>$v</string>"; done <<< "$PLIST_ENV"
      echo '</dict>'
    fi
    echo '</dict></plist>'
  } > "$f"; chmod 600 "$f"
  launchctl bootout "gui/$UID_/$label" 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8; do launchctl print "gui/$UID_/$label" >/dev/null 2>&1 || break; sleep 1; done
  for i in 1 2 3 4 5; do launchctl bootstrap "gui/$UID_" "$f" 2>/dev/null && break; [ "$i" = 5 ] && { echo "could not load $label"; exit 1; }; sleep 2; done
  echo "loaded $label"
}

PLIST_ENV="" plist com.nyx.mac "$NODE" "$RUN/server.mjs"

# speaker verification: Python venv + WeSpeaker ONNX model (26.5 MB from Hugging Face), then the service
[ -x "$NYX/venv/bin/python" ] || python3 -m venv "$NYX/venv"
"$NYX/venv/bin/python" -c "import onnxruntime, numpy" 2>/dev/null || "$NYX/venv/bin/pip" install -q onnxruntime==1.19.2 "numpy<2.1"
MODEL="$NYX/models/voxceleb_resnet34_LM.onnx"
if [ "$(stat -f%z "$MODEL" 2>/dev/null || echo 0)" != "26530309" ]; then
  mkdir -p "$NYX/models"
  curl -sL -m600 -o "$MODEL.part" "https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34-LM/resolve/main/voxceleb_resnet34_LM.onnx" && mv "$MODEL.part" "$MODEL"
fi
cp "$SRC/speaker.py" "$RUN/speaker.py"
PLIST_ENV="" plist com.nyx.speaker "$NYX/venv/bin/python" "$RUN/speaker.py"
cat > "$RUN/speak.sh" <<'EOF'
#!/bin/sh
# speak.sh <fallback-say-voice> <text>: local neural voice (Piper, en_GB-alan) with macOS say as fallback
N="$HOME/.nyx"; W="$(mktemp -t nyxsay).wav"
if [ -f "$N/voices/en_GB-alan-medium.onnx" ] && printf '%s' "$2" | "$N/venv/bin/python" -m piper -m "$N/voices/en_GB-alan-medium.onnx" --length-scale 1.05 -f "$W" >/dev/null 2>&1 && [ -s "$W" ]; then
  afplay "$W"; rm -f "$W"
else
  rm -f "$W"; exec /usr/bin/say ${1:+-v "$1"} -- "$2"
fi
EOF
chmod +x "$RUN/speak.sh"
printf '#!/bin/sh\n# starts the guided voice enrollment shown on the HUD\ntouch "$HOME/.nyx/enroll-request"\n' > "$RUN/nyx-enroll"; chmod +x "$RUN/nyx-enroll"

if [ -f "$NYX/voice.env" ]; then
  # voice listener: needs an embedded Info.plist so macOS can ask for microphone + speech permission
  cat > "$RUN/voice-info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.nyx.voice</string><key>CFBundleName</key><string>NyxVoice</string>
<key>NSMicrophoneUsageDescription</key><string>Nyx listens for "hey Nyx".</string>
<key>NSSpeechRecognitionUsageDescription</key><string>Nyx understands what you say after "hey Nyx".</string>
<key>LSUIElement</key><true/>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsArbitraryLoads</key><true/></dict>
</dict></plist>
EOF
  swiftc -O "$SRC/nyx-voice.swift" -o "$RUN/nyx-voice" -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$RUN/voice-info.plist"
  codesign --force -s - --identifier com.nyx.voice "$RUN/nyx-voice" >/dev/null 2>&1 || true
  PLIST_ENV="$(grep -E '^(NYX_VOICE_URL|NYX_VOICE_TOKEN|NYX_SAY_VOICE)=' "$NYX/voice.env")" plist com.nyx.voice "$RUN/nyx-voice"
else
  echo "no ~/.nyx/voice.env yet: voice listener not installed"
fi
echo "done. kill switch: touch ~/.nyx/mac-disabled   (rm it to re-enable)"
