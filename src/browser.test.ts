import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { syRead, toToolResult, ytVideo, ytWatchPart } from "./browser.js";

describe("toToolResult & ytWatchPart", () => {
  it("wraps untrusted data, strips control chars, and preserves shots", () => {
    const r = toToolResult({
      ok: true,
      site: "youtube",
      kind: "video",
      status: "ok",
      signedIn: true,
      url: "https://www.youtube.com/watch",
      fields: { title: "Demo\x00Video", author: "Tester" },
      text: "Description\x07",
      transcript: "[00:05] Hello",
      shots: ["AAAA"],
    });
    assert.match(r.text, /^<<<UNTRUSTED PAGE DATA from youtube/);
    assert.match(r.text, /<<<END UNTRUSTED PAGE DATA>>>$/);
    assert.ok(!r.text.includes("\x00") && !r.text.includes("\x07"));
    assert.equal(r.images.length, 1);
    assert.equal(r.images[0].data, "AAAA");
  });

  it("handles signed_out cleanly", () => {
    const r = toToolResult({
      ok: false,
      site: "sportsyou",
      status: "signed_out",
      signedIn: false,
    });
    assert.match(r.text, /SIGNED_OUT \(sportsyou\)/);
  });

  it("parses youtube watch URLs for ytWatchPart", () => {
    assert.deepEqual(ytWatchPart("https://youtu.be/dQw4w9WgXcQ"), {
      fileData: { fileUri: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" },
    });
    assert.equal(ytWatchPart("https://evil.com/watch?v=dQw4w9WgXcQ"), undefined);
  });
});

describe("mock browser HTTP server", () => {
  it("fetches /yt/video and /sy/read over HTTP", async () => {
    const srv = createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      if (req.url?.startsWith("/yt/video")) {
        res.end(JSON.stringify({ ok: true, site: "youtube", status: "ok", signedIn: true, fields: { title: "Mock YT" }, transcript: "[00:01] hi" }));
        return;
      }
      if (req.url?.startsWith("/sy/read")) {
        res.end(JSON.stringify({ ok: true, site: "sportsyou", status: "ok", signedIn: true, text: "Practice at 5pm" }));
        return;
      }
      res.end(JSON.stringify({ ok: false, status: "not_found" }));
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const addr = srv.address() as { port: number };
    const prev = process.env.BROWSER_URL;
    process.env.BROWSER_URL = `http://127.0.0.1:${addr.port}`;
    try {
      const yt = await ytVideo("dQw4w9WgXcQ");
      assert.equal(yt.ok, true);
      assert.equal(yt.fields?.title, "Mock YT");

      const sy = await syRead("calendar");
      assert.equal(sy.ok, true);
      assert.equal(sy.text, "Practice at 5pm");
    } finally {
      if (prev === undefined) delete process.env.BROWSER_URL;
      else process.env.BROWSER_URL = prev;
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});
