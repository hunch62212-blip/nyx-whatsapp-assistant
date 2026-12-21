import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildNtfyRequest } from "./notify.js";

describe("buildNtfyRequest", () => {
  it("sets urgent priority 5, rotating_light tag, and unescaped body", () => {
    const body = "Practice moved to 5:30 PM & bring <gear> 'now'";
    const { url, init } = buildNtfyRequest("nyx-alerts", "PAGE from Coach", body, {
      baseUrl: "https://ntfy.sh/",
      click: "https://sportsyou.com/team/1",
      token: "tk_123",
    });
    assert.equal(url, "https://ntfy.sh/nyx-alerts");
    assert.equal(init.method, "POST");
    assert.equal(init.body, body);
    const h = init.headers as Record<string, string>;
    assert.equal(h.Title, "PAGE from Coach");
    assert.equal(h.Priority, "5");
    assert.equal(h.Tags, "rotating_light");
    assert.equal(h.Click, "https://sportsyou.com/team/1");
    assert.equal(h.Authorization, "Bearer tk_123");
  });

  it("encodes topics with spaces and strips header newlines", () => {
    const { url, init } = buildNtfyRequest("my alerts", "Line1\nLine2", "hello", {
      baseUrl: "https://ntfy.example.com",
    });
    assert.equal(url, "https://ntfy.example.com/my%20alerts");
    const h = init.headers as Record<string, string>;
    assert.equal(h.Title, "Line1 Line2");
    assert.equal(h.Authorization, undefined);
  });
});
