#!/bin/bash
# A real Chrome on a virtual screen. You sign in once through the web viewer (port 6080); Nyx then reads pages through it.
export DISPLAY=:99
rm -f /tmp/.X99-lock
Xvfb :99 -screen 0 1366x800x24 &
sleep 1
x11vnc -storepasswd "${VNC_PASSWORD:?VNC_PASSWORD missing}" /tmp/vncpass >/dev/null 2>&1
x11vnc -display :99 -forever -shared -rfbauth /tmp/vncpass -rfbport 5900 -localhost -quiet &
websockify --web /usr/share/novnc 6080 localhost:5900 &

(
  while true; do
    rm -f /profile/Singleton*
    google-chrome-stable --no-sandbox --disable-dev-shm-usage --user-data-dir=/profile --remote-debugging-port=9222 \
      --no-first-run --no-default-browser-check --window-position=0,0 --window-size=1366,800 \
      --disable-background-timer-throttling --disable-backgrounding-occluded-windows --disable-renderer-backgrounding \
      --autoplay-policy=no-user-gesture-required --mute-audio \
      https://www.google.com/android/find
    sleep 2
  done
) &

exec node /app/server.mjs
