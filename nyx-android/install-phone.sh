#!/bin/bash
# Installs Nyx on the phone that is plugged in (USB debugging on) and sets everything up, no typing on the phone.
#   NYX_URL=... ./install-phone.sh          waits for the phone, installs, fills in server + token, makes Nyx the assistant
#   NYX_URL is required: NYX_URL=http://server:8788 ./install-phone.sh
set -euo pipefail
cd "$(dirname "$0")"
P=com.nyx.assistant; URL="${NYX_URL:?set NYX_URL to your server, e.g. http://my-server.my-tailnet.ts.net:8788}"
SECRET="$HOME/.claude/secrets/nyx-location.env"
APK="${NYX_ANDROID_CACHE:-$HOME/.cache/nyx-android}/build/outputs/apk/debug/app-debug.apk"
if [ ! -f "$APK" ]; then
  ./fetch-deps.sh
  JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@17}" "$(ls ~/.gradle/wrapper/dists/gradle-8.9-bin/*/gradle-8.9/bin/gradle | head -1)" assembleDebug -q --project-cache-dir ~/.cache/nyx-android/gradle
fi
echo "Plug in the phone and tap Allow if it asks..."
adb wait-for-device
adb install -r "$APK"
adb shell pm grant $P android.permission.RECORD_AUDIO
adb shell pm grant $P android.permission.POST_NOTIFICATIONS 2>/dev/null || true
for h in READ_NUTRITION READ_HEALTH_DATA_IN_BACKGROUND READ_STEPS READ_DISTANCE READ_ACTIVE_CALORIES_BURNED READ_HEART_RATE READ_SLEEP READ_OXYGEN_SATURATION; do adb shell pm grant $P android.permission.health.$h 2>/dev/null || true; done
adb shell dumpsys deviceidle whitelist +$P >/dev/null   # so battery saving doesn't switch the ear off
# The token goes over stdin into the app's private folder: never on a command line or in a log.
TOKEN="$(sed -nE "s/^LOCATION_TOKEN=[\"']?([^\"' ]+).*/\1/p" "$SECRET" | head -1)"
[ -n "$TOKEN" ] || { echo "no LOCATION_TOKEN in $SECRET"; exit 1; }
adb shell am force-stop $P
printf '<?xml version="1.0" encoding="utf-8" standalone="yes" ?>\n<map>\n<string name="server_url">%s</string>\n<string name="token">%s</string>\n</map>\n' "$URL" "$TOKEN" \
  | adb shell "run-as $P sh -c 'mkdir -p shared_prefs && cat > shared_prefs/nyx_prefs.xml && chmod 660 shared_prefs/nyx_prefs.xml'"
adb shell cmd role add-role-holder --user 0 android.app.role.ASSISTANT $P
adb shell am start -n $P/.MainActivity >/dev/null
sleep 4
echo "assistant: $(adb shell settings get secure voice_interaction_service | tr -d '\r')"
adb shell dumpsys activity services $P | grep -q "isForeground=true" && echo 'Done. Say "hey Nyx". Tailscale must be on.' || echo "Installed, but the ear is not running. Open the Nyx app once."
