import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  clipTranscript,
  dedupeLines,
  detectLogin,
  igRef,
  isAllowedNav,
  json3ToTranscript,
  labelAllowed,
  parseIgOg,
  parsePlayerResponse,
  pickCaptionTrack,
  sySection,
  ytId,
} from "../lib/pure.mjs";

describe("URL & ID validators", () => {
  it("ytId parses valid ids/urls and rejects injections", () => {
    assert.equal(ytId("dQw4w9WgXcQ"), "dQw4w9WgXcQ");
    assert.equal(ytId("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10s"), "dQw4w9WgXcQ");
    assert.equal(ytId("https://youtu.be/dQw4w9WgXcQ"), "dQw4w9WgXcQ");
    assert.equal(ytId("https://youtube.com/shorts/dQw4w9WgXcQ"), "dQw4w9WgXcQ");
    assert.equal(ytId("../etc/passwd"), null);
    assert.equal(ytId("dQw4w9WgXcQ?evil=1"), null);
    assert.equal(ytId("https://evil.com/watch?v=dQw4w9WgXcQ"), null);
  });

  it("igRef parses post/reel/profile and rejects injections", () => {
    assert.deepEqual(igRef("C8xYz12345"), { kind: "post", code: "C8xYz12345" });
    assert.deepEqual(igRef("https://www.instagram.com/reel/C8xYz12345/?igsh=abc"), { kind: "reel", code: "C8xYz12345" });
    assert.equal(igRef("@some.page", "profile"), "some.page");
    assert.equal(igRef("https://instagram.com/some.page/", "profile"), "some.page");
    assert.equal(igRef("../../admin", "post"), null);
    assert.equal(igRef("accounts", "profile"), null);
    assert.equal(igRef("https://evil.com/reel/C8xYz12345"), null);
  });

  it("sySection validates sections and team ids", () => {
    assert.deepEqual(sySection("calendar"), { section: "calendar" });
    assert.deepEqual(sySection("team", "team_123"), { section: "team", team: "team_123" });
    assert.equal(sySection("team", "../bad"), null);
    assert.equal(sySection("admin"), null);
  });
});

describe("YouTube & Instagram pure parsers", () => {
  it("parsePlayerResponse + pickCaptionTrack + json3ToTranscript + clipTranscript", () => {
    const html = `<script>var ytInitialPlayerResponse = {"videoDetails":{"videoId":"dQw4w9WgXcQ","title":"Test\\nTitle","author":"Ch","viewCount":"100","lengthSeconds":"120","shortDescription":"Desc"},"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"languageCode":"es","baseUrl":"https://x"},{"languageCode":"en","kind":"asr","baseUrl":"https://a"},{"languageCode":"en","baseUrl":"https://m"}]}}};</script>`;
    const parsed = parsePlayerResponse(html);
    assert.ok(parsed);
    assert.equal(parsed.videoId, "dQw4w9WgXcQ");
    assert.equal(parsed.title, "Test\nTitle");
    const track = pickCaptionTrack(parsed.captionTracks);
    assert.equal(track.baseUrl, "https://m");

    const tr = json3ToTranscript({
      events: [
        { tStartMs: 5000, segs: [{ utf8: "hello " }, { utf8: "world" }] },
        { tStartMs: 70000, segs: [{ utf8: "later part" }] },
      ],
    });
    assert.equal(tr, "[00:05] hello world\n[01:10] later part");
    const clipped = clipTranscript(tr, { tStart: 0, tEnd: 30, maxChars: 100 });
    assert.equal(clipped.text, "[00:05] hello world");
    assert.equal(clipped.truncated, false);
  });

  it("parseIgOg extracts caption, likes, author", () => {
    const r = parseIgOg({
      title: "nasa on Instagram",
      description: '1,234 likes, 56 comments - nasa on May 1, 2026: "Rover test!"',
    });
    assert.equal(r.author, "nasa");
    assert.equal(r.likes, "1,234 likes");
    assert.equal(r.caption, "Rover test!");
  });
});

describe("Security & text helpers", () => {
  it("detectLogin classifies checkpoint, signed_out, and ok", () => {
    assert.equal(detectLogin("https://www.instagram.com/challenge/123"), "checkpoint");
    assert.equal(detectLogin("https://www.instagram.com/accounts/login/"), "signed_out");
    assert.equal(detectLogin("https://sportsyou.com/home", true), "signed_out");
    assert.equal(detectLogin("https://sportsyou.com/home", false), "ok");
  });

  it("isAllowedNav enforces https and host set", () => {
    assert.equal(isAllowedNav("https://www.youtube.com/watch?v=abc", ["youtube.com", "youtu.be"]), true);
    assert.equal(isAllowedNav("http://www.youtube.com/watch?v=abc", ["youtube.com"]), false);
    assert.equal(isAllowedNav("https://evil-youtube.com/", ["youtube.com"]), false);
  });

  it("labelAllowed refuses Load more comments and allows Load more", () => {
    assert.equal(labelAllowed("Load more"), true);
    assert.equal(labelAllowed("Show more"), true);
    assert.equal(labelAllowed("Load more comments"), false);
    assert.equal(labelAllowed("Like"), false);
    assert.equal(labelAllowed("Post comment"), false);
  });

  it("dedupeLines removes consecutive duplicates and control chars", () => {
    assert.equal(dedupeLines("a\x00\na\nb\n\n\nc"), "a\nb\n\nc");
  });
});
