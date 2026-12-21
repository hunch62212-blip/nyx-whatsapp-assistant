#!/bin/bash
# Reports this Mac's frontmost app + idle time to the bot every 30s. Never sends screen contents.
# Window titles are sent only if SEND_TITLES=true (and the bot has ACTIVITY_TITLES=true).
cd "$(dirname "$0")/.." || exit 1
TOKEN=$(grep '^LOCATION_TOKEN=' .env | cut -d= -f2)
URL=${ACTIVITY_URL:-http://100.115.47.92:8787/activity}
[ -z "$TOKEN" ] && { echo "LOCATION_TOKEN missing in .env"; exit 1; }
echo "Reporting to $URL every 30s. Ctrl-C to stop."
while true; do
  APP=$(osascript -e 'tell application "System Events" to get name of first application process whose frontmost is true' 2>/dev/null)
  IDLE=$(ioreg -c IOHIDSystem | awk '/HIDIdleTime/ {print int($NF/1000000000); exit}')
  TITLE=""
  if [ "$SEND_TITLES" = "true" ]; then
    TITLE=$(osascript -e 'tell application "System Events" to tell (first application process whose frontmost is true) to get name of front window' 2>/dev/null)
  fi
  JSON=$(APP="$APP" TITLE="$TITLE" IDLE="$IDLE" python3 -c 'import json,os;print(json.dumps({"app":os.environ["APP"],"title":os.environ["TITLE"],"idle":int(os.environ.get("IDLE") or 0)}))')
  curl -s -m 5 -o /dev/null -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d "$JSON" "$URL" || echo "send failed"
  sleep 30
done
