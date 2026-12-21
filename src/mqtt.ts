import mqtt, { type MqttClient } from "mqtt";
import { saveLocation } from "./location.js";
import { savePhone } from "./phone.js";

/**
 * OwnTracks over MQTT: the phone publishes to owntracks/<user>/<device>; the bot listens, and can ASK the phone for a
 * fresh position by publishing {"_type":"cmd","action":"reportLocation"} to <topic>/cmd.
 */
let client: MqttClient | undefined;
let base = "owntracks/phone/main"; // learned from the phone's own messages
let lastFix = 0;
const waiters: (() => void)[] = [];

export function startMqtt() {
  const url = process.env.MQTT_URL, pass = process.env.MQTT_BOT_PASS;
  if (!url || !pass) return console.log("[mqtt] not configured, on-demand phone location disabled");
  client = mqtt.connect(url, { username: "nyx", password: pass, reconnectPeriod: 5000 });
  client.on("connect", () => { console.log("[mqtt] connected"); client!.subscribe("owntracks/phone/+"); });
  client.on("error", (e) => console.error("[mqtt]", e.message));
  client.on("message", async (topic, payload) => {
    if (!/^owntracks\/phone\/[^/]+$/.test(topic)) return;
    try {
      const d = JSON.parse(payload.toString());
      if (d?._type !== "location") return;
      base = topic;
      savePhone(d);
      if (Number.isFinite(d.lat) && Number.isFinite(d.lon) && (d.acc ?? 0) < 2000) await saveLocation("owner", d.lat, d.lon, true);
      lastFix = Date.now();
      console.log("[mqtt] location update");
      waiters.splice(0).forEach((w) => w());
    } catch {}
  });
}

/** Ask the phone for a fresh fix and wait for it. Returns true if one arrived in time. */
export function refreshPhone(timeoutMs = 8000): Promise<boolean> {
  if (!client?.connected) return Promise.resolve(false);
  if (Date.now() - lastFix < 20_000) return Promise.resolve(true); // just got one
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), timeoutMs);
    waiters.push(() => { clearTimeout(t); resolve(true); });
    client!.publish(`${base}/cmd`, JSON.stringify({ _type: "cmd", action: "reportLocation" }));
  });
}

export const mqttConnected = () => !!client?.connected;
