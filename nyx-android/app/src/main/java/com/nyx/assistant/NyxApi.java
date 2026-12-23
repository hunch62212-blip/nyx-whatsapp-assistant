package com.nyx.assistant;

import android.net.Uri;
import android.util.Base64;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;

public final class NyxApi {
    private NyxApi() {}

    public static final class Result {
        public final boolean ok;
        public final String text, heard;
        Result(boolean ok, String text, String heard) { this.ok = ok; this.text = text; this.heard = heard; }
    }

    /** Plain http is only allowed inside the tailnet, where Tailscale already encrypts it. */
    static boolean safeUrl(String url) {
        Uri u = Uri.parse(url);
        String host = u.getHost() == null ? "" : u.getHost();
        if ("https".equals(u.getScheme())) return !host.isEmpty();
        return "http".equals(u.getScheme()) && (host.endsWith(".ts.net")
                || host.matches("100\\.(6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])\\.\\d{1,3}\\.\\d{1,3}"));
    }

    static byte[] wav(byte[] pcm, int rate) {
        ByteBuffer b = ByteBuffer.allocate(44 + pcm.length).order(ByteOrder.LITTLE_ENDIAN);
        b.put("RIFF".getBytes(StandardCharsets.US_ASCII)).putInt(36 + pcm.length).put("WAVEfmt ".getBytes(StandardCharsets.US_ASCII));
        b.putInt(16).putShort((short) 1).putShort((short) 1).putInt(rate).putInt(rate * 2).putShort((short) 2).putShort((short) 16);
        b.put("data".getBytes(StandardCharsets.US_ASCII)).putInt(pcm.length).put(pcm);
        return b.array();
    }

    /** True when this phone should answer. If the server can't be asked, the phone answers. */
    static boolean claim(String url, String token, float clarity, boolean active) {
        if (!safeUrl(url)) return true;
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url + "/wake").openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(1500);
            c.setReadTimeout(2500);
            c.setDoOutput(true);
            c.setRequestProperty("Authorization", "Bearer " + token);
            c.setRequestProperty("Content-Type", "application/json");
            JSONObject o = new JSONObject().put("device", "phone").put("clarity", clarity).put("active", active);
            try (OutputStream os = c.getOutputStream()) { os.write(o.toString().getBytes(StandardCharsets.UTF_8)); }
            return c.getResponseCode() != 200 || new JSONObject(read(c.getInputStream())).optBoolean("win", true);
        } catch (Exception e) {
            return true;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /** Report the logged meals and the watch; the answer says which meals are still missing. Null if the server can't be reached. */
    static JSONObject food(String url, String token, JSONObject o) {
        if (!safeUrl(url)) return null;
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url + "/food").openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(8000);
            c.setReadTimeout(8000);
            c.setDoOutput(true);
            c.setRequestProperty("Authorization", "Bearer " + token);
            c.setRequestProperty("Content-Type", "application/json");
            try (OutputStream os = c.getOutputStream()) { os.write(o.toString().getBytes(StandardCharsets.UTF_8)); }
            return c.getResponseCode() == 200 ? new JSONObject(read(c.getInputStream())) : null;
        } catch (Exception e) {
            return null;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /** One request that can be hung up; the server then stops working on it. */
    public static final class Call {
        private final String url, token;
        private volatile HttpURLConnection conn;
        private volatile boolean aborted;

        public Call(String url, String token) { this.url = url; this.token = token; }

        public void abort() {
            aborted = true;
            HttpURLConnection c = conn;
            if (c != null) new Thread(c::disconnect).start();
        }

        public Result health() { return send("/health", null, 8000); }

        public Result ask(String text, byte[] wav) {
            try {
                JSONObject o = new JSONObject();
                if (wav == null) o.put("text", text).put("typed", true);
                else o.put("audio", Base64.encodeToString(wav, Base64.NO_WRAP));
                return send("/voice", o, 180_000);
            } catch (Exception e) { return fail(e.getMessage()); }
        }

        public Result teach(byte[] wav) {
            try {
                return send("/voice/teach", new JSONObject().put("audio", Base64.encodeToString(wav, Base64.NO_WRAP)), 40_000);
            } catch (Exception e) { return fail(e.getMessage()); }
        }

        private Result send(String path, JSONObject body, int timeout) {
            if (url.isEmpty() || token.isEmpty()) return fail("Nyx isn't set up yet. Open settings.");
            if (!safeUrl(url)) return fail("The server address must be https or a Tailscale address (100.x.y.z).");
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(url + path).openConnection();
                conn = c;
                if (aborted) return fail("");
                c.setInstanceFollowRedirects(false);
                c.setConnectTimeout(10_000);
                c.setReadTimeout(timeout);
                c.setRequestProperty("Authorization", "Bearer " + token);
                if (body != null) {
                    c.setDoOutput(true);
                    c.setRequestProperty("Content-Type", "application/json");
                    try (OutputStream os = c.getOutputStream()) { os.write(body.toString().getBytes(StandardCharsets.UTF_8)); }
                }
                int code = c.getResponseCode();
                if (code == 401) return fail("The server didn't accept the token.");
                if (code == 403) return fail("That didn't sound like Boss.");
                if (code == 503) return fail("The voice check is down, so Nyx isn't taking orders.");
                if (code == 404) return fail("This Nyx server is too old for the phone app.");
                if (code != 200) return fail("Server error " + code + ".");
                JSONObject o = new JSONObject(read(c.getInputStream()));
                if (path.equals("/health")) return new Result(true, "Connected to Nyx.", "");
                if (path.equals("/voice/teach")) return new Result(o.optBoolean("ok"), o.optString("message"), "");
                return new Result(true, o.optString("reply").trim(), o.optString("heard").trim());
            } catch (SocketTimeoutException e) {
                return fail("Nyx didn't answer in time. Is Tailscale on?");
            } catch (Exception e) {
                return fail("Can't reach Nyx. Is Tailscale on?");
            } finally {
                if (conn != null) conn.disconnect();
            }
        }
    }

    private static Result fail(String why) { return new Result(false, why == null ? "Error" : why, ""); }

    private static String read(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] b = new byte[8192];
        for (int n; (n = in.read(b)) > 0; ) out.write(b, 0, n);
        return out.toString("UTF-8");
    }
}
