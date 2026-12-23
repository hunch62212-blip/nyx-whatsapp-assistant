#!/bin/bash
# Builds NyxDesk and starts it at login. Run it on the home Wi-Fi: that router is remembered as home.
# Usage: NYX_BOT_URL=http://<nyx server>:8788 ./install.sh   (or: ./install.sh remove)
set -euo pipefail
cd "$(dirname "$0")"
DIR="$HOME/.nyx-desk"; APP="$DIR/NyxDesk.app"; PLIST="$HOME/Library/LaunchAgents/com.nyx.desk.plist"
launchctl bootout "gui/$UID/com.nyx.desk" 2>/dev/null || true
if [ "${1:-}" = remove ]; then rm -rf "$APP" "$PLIST"; echo "NyxDesk removed"; exit; fi
: "${NYX_BOT_URL:?set NYX_BOT_URL}"
mkdir -p "$APP/Contents/MacOS"
swiftc -O main.swift face.swift -o "$APP/Contents/MacOS/NyxDesk"
cat > "$APP/Contents/Info.plist" <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>NyxDesk</string>
<key>CFBundleIdentifier</key><string>com.nyx.desk</string>
<key>CFBundleName</key><string>NyxDesk</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSUIElement</key><true/>
<key>NSCameraUsageDescription</key><string>Turns the Light bar on when you sit down and off when you leave. Pictures are never saved or sent.</string>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsArbitraryLoads</key><true/></dict>
</dict></plist>
P
codesign --force --sign - "$APP"
"$APP/Contents/MacOS/NyxDesk" --selftest
[ -d "$DIR/FaceID.mlmodelc" ] || ./make-model.sh "$APP/Contents/MacOS/NyxDesk"
HOME_ROUTER="${HOME_ROUTER:-$("$APP/Contents/MacOS/NyxDesk" --where | cut -d" " -f2)}"
case "$HOME_ROUTER" in *:*:*:*:*:*) ;; *) echo "Join the home Wi-Fi first"; exit 1;; esac
cat > "$PLIST" <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>com.nyx.desk</string>
<key>ProgramArguments</key><array><string>$APP/Contents/MacOS/NyxDesk</string></array>
<key>EnvironmentVariables</key><dict><key>NYX_BOT_URL</key><string>$NYX_BOT_URL</string><key>HOME_ROUTER</key><string>$HOME_ROUTER</string></dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>30</integer>
<key>LimitLoadToSessionType</key><string>Aqua</string>
<key>StandardOutPath</key><string>$DIR/desk.log</string>
<key>StandardErrorPath</key><string>$DIR/desk.log</string>
</dict></plist>
P
launchctl bootstrap "gui/$UID" "$PLIST"
echo "NyxDesk is running"
